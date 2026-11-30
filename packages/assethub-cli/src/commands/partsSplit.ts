import {
  CliExecutionError,
  executeRecorded,
  hasRecordedOperation,
  resumeRecorded,
  waitForExecution,
} from '../execution.js'
import {type CanvasExecution, childOperationId} from '@assethub/api-client'
import {randomUUID} from 'node:crypto'
import {stderr} from 'node:process'
import {
  assertFlagHasValue,
  getFlag,
  getFlagValues,
  hasFlag,
  parseBooleanFlag,
} from '../cli/args.js'
import {
  artifactGraphPartExtractorApiValues,
  getPartExtractorFlag,
  publicPartExtractorName,
  resolvePartExtractorApiValue,
  resolvePartExtractorForAnalyze,
  resolvePartExtractorFromMission,
  resolveProductionBaseBody,
  resolveProductionSkillSelection,
  resolveSkillPlannerModel,
  sanitizeProductionOutput,
} from '../cli/partExtractor.js'
import {
  executionExitCode,
  executionOptions,
  pollProductionStatus,
  productionAnalyzeTerminalStatuses,
  productionExecuteTerminalStatuses,
  productionSession,
  stateOptions,
  watchOptions,
} from '../cli/productionWatch.js'
import {resolveProductionAnalyzeSource} from '../cli/source.js'
import {
  type CommandContext,
  type ProductionAnalyzeSourceInput,
  defaultPartExtractorName,
} from '../cli/types.js'
import {resolveProductionAssemblyExperiment} from './productionOptions.js'

const readyTaskIdsFromStatus = (status: unknown): string[] => {
  const missions =
    status != null && typeof status === 'object' && 'missions' in status
      ? (status as {missions?: unknown}).missions
      : undefined
  if (!Array.isArray(missions)) {
    return []
  }

  return missions.flatMap(mission => {
    if (
      mission == null ||
      typeof mission !== 'object' ||
      !('tasks' in mission)
    ) {
      return []
    }
    const tasks = (mission as {tasks?: unknown}).tasks
    if (!Array.isArray(tasks)) {
      return []
    }
    return tasks.flatMap(task => {
      if (task == null || typeof task !== 'object') {
        return []
      }
      const id = (task as {id?: unknown}).id
      const taskStatus = (task as {status?: unknown}).status
      return typeof id === 'string' &&
        typeof taskStatus === 'string' &&
        ['ready', 'pending', 'pending_review'].includes(taskStatus)
        ? [id]
        : []
    })
  })
}

const singleMissionIdFromStatus = (status: unknown): string => {
  const missions =
    status != null && typeof status === 'object' && 'missions' in status
      ? (status as {missions?: unknown}).missions
      : undefined
  if (!Array.isArray(missions) || missions.length !== 1) {
    throw new Error(
      'Pass --mission-id when the production order does not have exactly one mission.',
    )
  }
  const missionId = (missions[0] as {id?: unknown}).id
  if (typeof missionId !== 'string' || missionId.trim() === '') {
    throw new Error('Could not infer mission id. Pass --mission-id.')
  }
  return missionId
}

// Multi-phase commands may contain several receipts; only their durable outputs
// are downloadable, never canvas links, source URLs or evaluation evidence URLs.
export const recordedOutputs = (value: unknown): CanvasExecution['outputs'] => {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(recordedOutputs)
  return Object.entries(value).flatMap(([key, item]) => {
    if (
      key === 'execution' &&
      item &&
      typeof item === 'object' &&
      'outputs' in item &&
      Array.isArray(item.outputs)
    )
      return item.outputs as CanvasExecution['outputs']
    return recordedOutputs(item)
  })
}

const isArtifactGraphPartSplit = (
  value: unknown,
  execution: CanvasExecution,
): boolean =>
  (value != null &&
    typeof value === 'object' &&
    'engine' in value &&
    value.engine === 'artifact-graph') ||
  artifactGraphPartExtractorApiValues.has(
    String(execution.resolvedInput?.agentVersion),
  )

export const runPartSplit = async (
  ctx: CommandContext,
  source?: ProductionAnalyzeSourceInput,
  operationId = getFlag(ctx.flags, 'operation-id') ?? randomUUID(),
): Promise<Record<string, unknown>> => {
  const autoRepair = parseBooleanFlag(ctx.flags, 'auto-repair')
  const baseBodyAssetId = resolveProductionBaseBody(ctx.flags)
  const skillPlannerModel = resolveSkillPlannerModel(ctx.flags)
  let orderId = source == null ? getFlag(ctx.flags, 'order-id') : undefined
  if (orderId != null) {
    if (autoRepair !== undefined)
      throw new Error(
        '--auto-repair can only be set when starting a new production run',
      )
    if (baseBodyAssetId !== undefined)
      throw new Error(
        '--base-body can only be set when starting a new production run',
      )
    if (skillPlannerModel !== undefined)
      throw new Error(
        '--skill-planner-model can only be set when starting a new production run',
      )
    orderId = assertFlagHasValue(orderId, '--order-id <id>')
    if (hasFlag(ctx.flags, 'skill-mode') || hasFlag(ctx.flags, 'skill-id'))
      throw new Error(
        '--skill-mode and --skill-id cannot be changed with --order-id; use runs resume to preserve the saved selection',
      )
  }
  const partExtractorFlag = getPartExtractorFlag(ctx.flags)
  const requestedAgentVersion =
    orderId == null || partExtractorFlag != null
      ? resolvePartExtractorApiValue(
          partExtractorFlag ?? defaultPartExtractorName,
        )
      : undefined
  const skillSelection =
    orderId == null && requestedAgentVersion != null
      ? resolveProductionSkillSelection(ctx.flags, requestedAgentVersion)
      : undefined
  if (
    skillPlannerModel !== undefined &&
    !['auto', 'manual'].includes(skillSelection?.mode ?? '')
  )
    throw new Error(
      '--skill-planner-model requires --skill-mode auto or manual',
    )
  if (
    requestedAgentVersion != null &&
    artifactGraphPartExtractorApiValues.has(requestedAgentVersion)
  ) {
    const publicName = publicPartExtractorName(requestedAgentVersion)
    for (const flag of ['task-id', 'mission-id', 'part-extraction-mode']) {
      if (hasFlag(ctx.flags, flag))
        throw new Error(`--${flag} is not supported with ${publicName}`)
    }
    if (orderId != null)
      throw new Error(
        `--order-id is not supported with ${publicName}; use runs resume <operation-id> to resume a graph split`,
      )
  }
  if (
    orderId != null &&
    ['part-count', 'assembly-experiment', 'garment-fit', 'whole-guide', 'whole-guide-mesh'].some(flag => hasFlag(ctx.flags, flag))
  )
    throw new Error('--assembly-experiment, --garment-fit, --part-count and --whole-guide can only be set when starting a new production run')
  const assemblyExperiment = orderId == null
    ? await resolveProductionAssemblyExperiment(ctx, requestedAgentVersion!)
    : undefined
  const session = await productionSession(
    ctx,
    orderId == null ? 'production.analyze' : 'production.execute',
  )
  let execution: CanvasExecution | undefined
  let analyzed: unknown
  let status: unknown
  if (orderId == null) {
    const result = await executeRecorded(
      session,
      'production.analyze',
      {
        ...(source ?? (await resolveProductionAnalyzeSource(ctx))),
        agentVersion: resolvePartExtractorForAnalyze(ctx.flags),
        name: getFlag(ctx.flags, 'name'),
        ...(assemblyExperiment === undefined ? {} : {assemblyExperiment}),
        ...(baseBodyAssetId === undefined ? {} : {baseBodyAssetId}),
        ...(skillPlannerModel === undefined ? {} : {skillPlannerModel}),
        ...(autoRepair === undefined ? {} : {autoRepair}),
        ...(skillSelection == null ? {} : {skillSelection}),
      },
      {...executionOptions(ctx.flags), operationId},
    )
    analyzed = result
    execution = result.execution
    if (isArtifactGraphPartSplit(result, execution)) {
      stderr.write(
        `[run] ${execution.runId} graph=${execution.orderIds[0] ?? execution.runId}\n`,
      )
      if (hasFlag(ctx.flags, 'wait') || hasFlag(ctx.flags, 'all-ready'))
        execution = await waitForExecution(
          ctx.client,
          execution.runId,
          watchOptions(ctx.flags),
        )
      process.exitCode = executionExitCode(execution)
      return sanitizeProductionOutput({execution, analyzed}) as Record<
        string,
        unknown
      >
    }
    orderId = execution.orderIds[0]
    if (!orderId)
      throw new CliExecutionError(
        'Analysis receipt omitted its order',
        3,
        operationId,
        execution,
      )
    stderr.write(`[run] ${execution.runId} order=${orderId}\n`)
    const executeOperationId = await childOperationId(operationId, 'execute')
    if (
      (hasFlag(ctx.flags, 'all-ready') ||
        getFlagValues(ctx.flags, 'task-id').length > 0) &&
      (await hasRecordedOperation(session.stateDir, executeOperationId))
    ) {
      const resumed = await resumeRecorded({
        ...stateOptions(ctx),
        operationId: executeOperationId,
        expectedCanvasId: session.canvas.id,
        expectedBodySubset: {
          partExtractionMode: getFlag(ctx.flags, 'part-extraction-mode'),
          ...(getFlagValues(ctx.flags, 'task-id').length
            ? {confirmedTaskIds: getFlagValues(ctx.flags, 'task-id')}
            : {}),
          ...(getFlag(ctx.flags, 'mission-id')
            ? {missionId: getFlag(ctx.flags, 'mission-id')}
            : {}),
        },
      })
      const execution =
        hasFlag(ctx.flags, 'wait') || hasFlag(ctx.flags, 'all-ready')
          ? await waitForExecution(
              ctx.client,
              resumed.execution.runId,
              watchOptions(ctx.flags),
            )
          : resumed.execution
      process.exitCode = executionExitCode(execution)
      return {execution, executed: sanitizeProductionOutput(resumed)}
    }
    if (hasFlag(ctx.flags, 'wait') || hasFlag(ctx.flags, 'all-ready')) {
      status = await pollProductionStatus({
        ctx,
        orderId,
        terminalStatuses: productionAnalyzeTerminalStatuses,
      })
    }
  } else if (hasFlag(ctx.flags, 'wait') || hasFlag(ctx.flags, 'all-ready')) {
    status = await pollProductionStatus({
      ctx,
      orderId,
      terminalStatuses: productionAnalyzeTerminalStatuses,
    })
  }

  let taskIds = getFlagValues(ctx.flags, 'task-id')
  if (hasFlag(ctx.flags, 'all-ready')) {
    if (status == null) {
      status = await ctx.client.v1.getProductionStatus(orderId)
    }
    taskIds = readyTaskIdsFromStatus(status)
    if (taskIds.length === 0) {
      throw new Error('No ready tasks were found for --all-ready.')
    }
  }

  let executed: unknown
  let executionStatus: unknown
  if (taskIds.length > 0) {
    if (status == null) {
      status = await ctx.client.v1.getProductionStatus(orderId)
    }
    const missionId =
      getFlag(ctx.flags, 'mission-id') ?? singleMissionIdFromStatus(status)
    const partExtractorFlag = getPartExtractorFlag(ctx.flags)
    const agentVersion =
      partExtractorFlag == null
        ? await resolvePartExtractorFromMission(ctx, orderId, missionId)
        : resolvePartExtractorApiValue(partExtractorFlag)
    const partExtractionMode = getFlag(ctx.flags, 'part-extraction-mode')
    if (
      partExtractionMode != null &&
      partExtractionMode !== 'fast' &&
      partExtractionMode !== 'high_quality'
    ) {
      throw new Error(
        '--part-extraction-mode must be "fast" or "high_quality"',
      )
    }

    const result = await executeRecorded(
      session,
      'production.execute',
      {
        orderId,
        missionId,
        confirmedTaskIds: taskIds,
        agentVersion,
        partExtractionMode,
      },
      {
        ...executionOptions(ctx.flags),
        operationId: execution
          ? await childOperationId(operationId, 'execute')
          : operationId,
        parentRunId:
          execution?.runId ?? executionOptions(ctx.flags).parentRunId,
      },
    )
    executed = result
    execution = result.execution
    if (hasFlag(ctx.flags, 'wait')) {
      executionStatus = await pollProductionStatus({
        ctx,
        orderId,
        terminalStatuses: productionExecuteTerminalStatuses,
      })
    }
  }

  if (
    execution &&
    (hasFlag(ctx.flags, 'wait') || hasFlag(ctx.flags, 'all-ready'))
  ) {
    execution = await waitForExecution(
      ctx.client,
      execution.runId,
      watchOptions(ctx.flags),
    )
  }
  if (execution) process.exitCode = executionExitCode(execution)
  return sanitizeProductionOutput({
    execution,
    analyzed,
    status,
    executed,
    executionStatus,
  }) as Record<string, unknown>
}
