import {
  CliExecutionError,
  activeExecution,
  openExecutionSession,
  waitForExecution,
} from '../execution.js'
import type {NodeMeshBatchResult} from '../nodeMeshBatch.js'
import {runReporter} from '../progressReport.js'
import type {CanvasExecution, Job} from '@assethub/api-client'
import {dirname, join} from 'node:path'
import {env, stderr} from 'node:process'
import {getFlag, hasFlag, parsePositiveIntegerFlag, print, requireFlag} from './args.js'
import {getConfigPath} from './auth.js'
import {maybeDownloadUrls} from './downloads.js'
import {
  getPartExtractorFlag,
  harpyAssemblyV2WaitMs,
  isV4CharacterAssembly,
  normalizePartExtractorName,
  partExtractorByInput,
  sanitizeProductionOutput,
} from './partExtractor.js'
import {sourceInputCount} from './sourceJson.js'
import type {CommandContext, Flags, ProductionRunMode} from './types.js'

export const productionAnalyzeTerminalStatuses = new Set([
  'ready',
  'completed',
  'failed',
])

export const productionExecuteTerminalStatuses = new Set(['completed', 'failed'])

export const parseRunModeFlag = (flags: Flags): ProductionRunMode => {
  const raw = getFlag(flags, 'run-mode') ?? 'full_auto'
  if (raw === 'approval' || raw === 'full_auto') {
    return raw
  }
  throw new Error('--run-mode must be "approval" or "full_auto"')
}

/**
 * Derive a human-facing run phase from a production status payload. Beyond the
 * raw order status, this surfaces `waiting_approval` — the state an approval
 * run parks in once parts are generated but not yet reviewed.
 */
const deriveRunPhase = (status: unknown): string => {
  const order =
    status != null && typeof status === 'object' && 'order' in status
      ? (status as {order?: {status?: unknown}}).order
      : undefined
  const orderStatus =
    order != null && typeof order.status === 'string' ? order.status : 'unknown'

  if (orderStatus !== 'in_progress') {
    return orderStatus
  }

  const summary =
    status != null && typeof status === 'object' && 'summary' in status
      ? (
          status as {
            summary?: {completedTasks?: unknown; pendingTasks?: unknown}
          }
        ).summary
      : undefined
  const pending =
    summary != null && typeof summary.pendingTasks === 'number'
      ? summary.pendingTasks
      : undefined
  const completed =
    summary != null && typeof summary.completedTasks === 'number'
      ? summary.completedTasks
      : undefined

  if (pending === 0 && completed != null && completed > 0) {
    return 'waiting_approval'
  }
  return 'in_progress'
}

const productionWatchTerminalPhases = new Set([
  'completed',
  'failed',
  'waiting_approval',
])

export const watchProductionRun = async ({
  ctx,
  orderId,
}: {
  ctx: CommandContext
  orderId: string
}): Promise<unknown> => {
  const intervalMs = parsePositiveIntegerFlag(ctx.flags, 'interval-ms', 5000)
  const timeoutMs = parsePositiveIntegerFlag(ctx.flags, 'timeout-ms', 1800000)
  const startedAt = Date.now()
  let lastPhase: string | undefined

  while (Date.now() - startedAt <= timeoutMs) {
    const status = await ctx.client.v1.getProductionStatus(orderId)
    const phase = deriveRunPhase(status)
    if (phase !== lastPhase) {
      stderr.write(`[watch] order=${orderId} phase=${phase}\n`)
      lastPhase = phase
    }
    if (productionWatchTerminalPhases.has(phase)) {
      return status
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }

  throw new Error(
    `Watch timeout: order=${orderId} did not reach a terminal phase within ${timeoutMs}ms`,
  )
}

export const pollProductionStatus = async ({
  ctx,
  orderId,
  terminalStatuses,
}: {
  ctx: CommandContext
  orderId: string
  terminalStatuses: Set<string>
}): Promise<unknown> => {
  const intervalMs = parsePositiveIntegerFlag(ctx.flags, 'interval-ms', 5000)
  const timeoutMs = parsePositiveIntegerFlag(ctx.flags, 'timeout-ms', 900000)
  const deadline = Date.now() + timeoutMs
  const timeout = () =>
    new CliExecutionError(
      `Wait timed out for order ${orderId}; server execution continues.`,
      3,
      activeExecution.operationId,
      activeExecution.execution,
      activeExecution.runId,
    )
  while (Date.now() < deadline) {
    const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()))
    let status
    try {
      status = await ctx.client.v1.getProductionStatus(orderId, {signal})
    } catch (error) {
      if (signal.aborted) throw timeout()
      throw error
    }
    const orderStatus = status.order.status
    stderr.write(`[poll] order=${orderId} status=${orderStatus}\n`)
    if (terminalStatuses.has(orderStatus)) return status
    await new Promise(resolve =>
      setTimeout(
        resolve,
        Math.min(intervalMs, Math.max(0, deadline - Date.now())),
      ),
    )
  }
  throw timeout()
}

export const pollIfRequested = async ({
  ctx,
  jobId,
  apiVersion = 'v2',
}: {
  ctx: CommandContext
  jobId: string
  apiVersion?: 'v1' | 'v2'
}): Promise<Job | undefined> => {
  if (!hasFlag(ctx.flags, 'wait')) {
    return undefined
  }
  const intervalMs = parsePositiveIntegerFlag(ctx.flags, 'interval-ms', 5000)
  const timeoutMs = parsePositiveIntegerFlag(ctx.flags, 'timeout-ms', 900000)
  const pollJob =
    apiVersion === 'v1' ? ctx.client.v1.pollJob : ctx.client.v2.pollJob
  return pollJob(jobId, {
    intervalMs,
    timeoutMs,
    onPoll: job => {
      stderr.write(`[poll] job=${job.id} status=${job.status}\n`)
    },
  })
}

export const stateOptions = (ctx: CommandContext) => ({
  client: ctx.client,
  cwd: process.cwd(),
  stateDir:
    env.ASSETHUB_CLI_STATE_DIR ??
    join(dirname(getConfigPath(ctx.flags)), 'state'),
})

export const selectedCanvasId = (flags: Flags): number | undefined =>
  getFlag(flags, 'canvas') == null
    ? undefined
    : parsePositiveIntegerFlag(flags, 'canvas', 1)

export const executionOptions = (flags: Flags) => ({
  operationId: getFlag(flags, 'operation-id'),
  parentRunId:
    getFlag(flags, 'derived-from-run') ?? getFlag(flags, 'parent-run'),
  agent: getFlag(flags, 'agent')
    ? {
        name: getFlag(flags, 'agent')!,
        sessionId: getFlag(flags, 'agent-session'),
      }
    : undefined,
})

/** How long `--wait` waits by default: the selected agent's run length. */
export const defaultWaitMs = (flags: Flags): number => {
  const extractor = getPartExtractorFlag(flags)
  const option =
    extractor == null
      ? undefined
      : partExtractorByInput.get(normalizePartExtractorName(extractor))
  return option !== undefined && isV4CharacterAssembly(option.apiValue)
    ? harpyAssemblyV2WaitMs
    : 900000
}

export const watchOptions = (flags: Flags) => ({
  intervalMs: parsePositiveIntegerFlag(flags, 'interval-ms', 5000),
  timeoutMs: parsePositiveIntegerFlag(
    flags,
    'timeout-ms',
    defaultWaitMs(flags),
  ),
  onProgress: runReporter({write: text => stderr.write(text)}),
})

export const executionExitCode = (execution: CanvasExecution): number =>
  ['failed', 'partial', 'cancelled'].includes(execution.status)
    ? 1
    : execution.status === 'needs_review' ||
        execution.history.status !== 'recorded'
      ? 3
      : 0

export const printRecorded = async (
  ctx: CommandContext,
  queued: {execution: CanvasExecution},
) => {
  const execution = hasFlag(ctx.flags, 'wait')
    ? await waitForExecution(
        ctx.client,
        queued.execution.runId,
        watchOptions(ctx.flags),
      )
    : queued.execution
  const job =
    hasFlag(ctx.flags, 'wait') && execution.jobIds[0]
      ? await ctx.client.v2.getJob(execution.jobIds[0])
      : undefined
  const downloads = await maybeDownloadUrls(ctx.flags, execution.outputs)
  print({
    queued: execution.operation.startsWith('production.')
      ? sanitizeProductionOutput(queued)
      : queued,
    job,
    execution,
    apiVersion: execution.operation.startsWith('production.') ? 'v1' : 'v2',
    ...(downloads ? {downloads} : {}),
  })
  process.exitCode = executionExitCode(execution)
}

export const canvasNodeFlag = (flags: Flags): string | undefined => {
  if (!hasFlag(flags, 'node')) return undefined
  const nodeId = requireFlag(flags, 'node')
  if (!nodeId.startsWith('shape:') || nodeId.length <= 6)
    throw new Error('--node must be a native shape:<id> from canvas nodes')
  if (
    sourceInputCount(flags) ||
    [
      'input-json',
      'upload-id',
      'from-node',
      'graph-revision',
      'from-run',
      'part',
      'reference',
      'transforms-json',
    ].some(name => hasFlag(flags, name))
  )
    throw new Error(
      '--node cannot be combined with explicit sources, parts, reference, input JSON, or another node/run selector',
    )
  return nodeId
}

export const printNodeMeshBatch = async (
  ctx: CommandContext,
  batch: NodeMeshBatchResult,
) => {
  const executions = [...batch.executions]
  if (hasFlag(ctx.flags, 'wait')) {
    try {
      for (let i = 0; i < executions.length; i++)
        executions[i] = await waitForExecution(
          ctx.client,
          executions[i].runId,
          watchOptions(ctx.flags),
        )
    } catch (error) {
      if (!(error instanceof CliExecutionError)) throw error
      throw new CliExecutionError(
        error.message,
        error.exitCode,
        batch.operationId,
        error.execution,
        error.runId,
      )
    }
  }
  const downloads = await maybeDownloadUrls(
    ctx.flags,
    executions.flatMap(execution => execution.outputs),
  )
  print({...batch, executions, ...(downloads ? {downloads} : {})})
  process.exitCode = Math.max(0, ...executions.map(executionExitCode))
}

export const productionSession = (
  ctx: CommandContext,
  operation:
    | 'production.analyze'
    | 'production.execute'
    | 'production.automation',
  canvasId = selectedCanvasId(ctx.flags),
) =>
  openExecutionSession({
    ...stateOptions(ctx),
    canvasId,
    operation,
  })

export const canvasForRead = (ctx: CommandContext) =>
  openExecutionSession({
    ...stateOptions(ctx),
    canvasId: selectedCanvasId(ctx.flags),
    create: false,
  })
