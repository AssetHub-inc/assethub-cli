import {AssetHubApiError} from '@assethub/api-client'
import {stderr} from 'node:process'
import {setTimeout as delay} from 'node:timers/promises'
import {
  getFlag,
  hasFlag,
  parsePositiveIntegerFlag,
  print,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import {CALLER_ERROR_STATUSES, internalV2Request} from '../cli/internalApi.js'
import type {CommandContext} from '../cli/types.js'

/** `POST /memory/memorize` rejects a `--nodes` selection larger than this. */
const MAX_NODE_SELECTION = 256

/**
 * How many times `/memory/start` may answer `preparing` in a row before this
 * command gives up. Each round is a fresh pick-scoped search dispatched by the
 * server, not a client retry, so a bound here is what stops a
 * `preparing` -> `preparing` cycle from spinning forever.
 */
const MAX_PREPARE_ROUNDS = 5

/** Default `--timeout`, in seconds. Matches `pollJob`'s 900_000ms default. */
const DEFAULT_TIMEOUT_SECONDS = 900

/** Spacing between polls of a search, a pick-scoped search, or a run. */
const MEMORY_POLL_INTERVAL_MS = 3000

type MemorySelection = {kind: 'whole'} | {kind: 'nodes'; nodeIds: string[]}

type MemorizeStartResponse = {
  memorizeJobId: string
  graphId: string
  canvasId: number
  nodeIds: string[] | null
}

/**
 * `GET /memory/memorize/{jobId}`.
 *
 * `status` carries the same four states as a replay walk rather than the
 * pipeline's internal `done`: the route maps that to `completed` at its
 * boundary so both memory commands terminate on the same word. Waiting on
 * `done` here would poll a finished job until the timeout.
 */
type MemorizeJobResponse = {
  memorizeJobId: string
  status: MemoryRunStatus
  [key: string]: unknown
}

type MemoryCandidate = {
  memoryId: string
  headline: string | null
  description: string | null
  keywords: string[]
  rank: number
  confidence?: number
  reason?: string
}

type MemoryStepPlan = {
  id: string
  level: number
  title: string
  status: string
  op?: string
  code?: string
}

type MemoryMatchStatus = 'searching' | 'ready' | 'failed'

type MemoryMatchResponse = {
  matchId: string
  expiresAt: string
  status: MemoryMatchStatus
  reason?: string
  preparedMemoryId?: string | null
  candidates?: MemoryCandidate[]
  steps?: MemoryStepPlan[]
}

type MemoryMatchStatusResponse = MemoryMatchResponse & {
  consumed: boolean
}

type MemoryStartResponse =
  | {status: 'queued'; runId: string}
  | {status: 'preparing'; matchId: string; expiresAt: string; memoryId: string}

type MemoryRunStep = {
  id: string
  level: number
  title: string
  status: string
  op?: string
  jobId?: string
  outputAssetIds: string[]
  error?: string
  code?: string
}

type MemoryRunOutput = {
  stepId: string
  assetId: string
  url: string | null
}

type MemoryRunStatus = 'queued' | 'running' | 'completed' | 'failed'

type MemoryRunResponse = {
  runId: string
  status: MemoryRunStatus
  createdAt: string | null
  steps: MemoryRunStep[]
  outputs: MemoryRunOutput[]
}

const parseNodeIds = (raw: string): string[] => {
  const nodeIds = raw
    .split(',')
    .map(id => id.trim())
    .filter(id => id.length > 0)
  if (nodeIds.length > MAX_NODE_SELECTION) {
    throw new Error(
      `--nodes accepts at most ${MAX_NODE_SELECTION} node ids, got ${nodeIds.length}.`,
    )
  }
  return nodeIds
}

const runMemorize = async (ctx: CommandContext): Promise<void> => {
  const canvasId = Number(requireFlag(ctx.flags, 'canvas'))
  if (!Number.isSafeInteger(canvasId) || canvasId <= 0)
    throw new Error('--canvas must be a positive integer')
  const nodesFlag = getFlag(ctx.flags, 'nodes')
  const selection: MemorySelection =
    nodesFlag == null
      ? {kind: 'whole'}
      : {kind: 'nodes', nodeIds: parseNodeIds(nodesFlag)}

  const started = await internalV2Request<MemorizeStartResponse>(
    ctx,
    'POST',
    '/memory/memorize',
    {
      canvasId,
      selection,
    },
  )

  if (!hasFlag(ctx.flags, 'wait')) {
    print(started)
    return
  }

  const deadline =
    Date.now() +
    parsePositiveIntegerFlag(ctx.flags, 'timeout', DEFAULT_TIMEOUT_SECONDS) *
      1000
  let job = await internalV2Request<MemorizeJobResponse>(
    ctx,
    'GET',
    `/memory/memorize/${started.memorizeJobId}`,
  )
  while (job.status !== 'completed' && job.status !== 'failed') {
    if (Date.now() >= deadline) {
      print({...started, job, timedOut: true})
      process.exitCode = 3
      return
    }
    stderr.write(
      `[poll] memorizeJobId=${started.memorizeJobId} status=${job.status}\n`,
    )
    await delay(MEMORY_POLL_INTERVAL_MS)
    job = await internalV2Request<MemorizeJobResponse>(
      ctx,
      'GET',
      `/memory/memorize/${started.memorizeJobId}`,
    )
  }

  print({...started, job})
  if (job.status === 'failed') {
    process.exitCode = 1
  }
}

/**
 * Resolves a `searching` match to a terminal one (`ready` or `failed`),
 * polling `GET /memory/match/{matchId}` on `MEMORY_POLL_INTERVAL_MS`. Returns
 * `undefined` once `deadline` passes without a terminal answer — the caller
 * has already been told (`print` + `process.exitCode = 3`) and should return.
 */
const resolveMatch = async (
  ctx: CommandContext,
  match: MemoryMatchResponse,
  deadline: number,
): Promise<MemoryMatchResponse | undefined> => {
  let current = match
  while (current.status === 'searching') {
    if (Date.now() >= deadline) {
      print({matchId: current.matchId, status: 'searching', timedOut: true})
      process.exitCode = 3
      return undefined
    }
    stderr.write(`[poll] matchId=${current.matchId} status=searching\n`)
    await delay(MEMORY_POLL_INTERVAL_MS)
    current = await internalV2Request<MemoryMatchStatusResponse>(
      ctx,
      'GET',
      `/memory/match/${current.matchId}`,
    )
  }
  return current
}

const runReplay = async (
  ctx: CommandContext,
  positionals: string[],
): Promise<void> => {
  const memoryId = requirePositional(positionals, 2, 'memory-id')
  const source = requireFlag(ctx.flags, 'source')
  const wait = hasFlag(ctx.flags, 'wait')
  const deadline =
    Date.now() +
    parsePositiveIntegerFlag(ctx.flags, 'timeout', DEFAULT_TIMEOUT_SECONDS) *
      1000

  const initialMatch = await internalV2Request<MemoryMatchResponse>(
    ctx,
    'POST',
    '/memory/match',
    {
      source: {resourceId: source},
    },
  )

  const match = await resolveMatch(ctx, initialMatch, deadline)
  if (match == null) {
    return
  }
  if (match.status === 'failed') {
    print({matchId: match.matchId, status: 'failed', reason: match.reason})
    process.exitCode = 1
    return
  }
  if (match.preparedMemoryId == null) {
    print({
      matchId: match.matchId,
      status: 'ready',
      matched: false,
      message: 'The organization has curated no memories to replay.',
      candidates: match.candidates ?? [],
    })
    return
  }

  let matchId = match.matchId
  let dispatched: {status: 'queued'; runId: string} | undefined
  for (let round = 0; round < MAX_PREPARE_ROUNDS; round += 1) {
    const started = await internalV2Request<MemoryStartResponse>(
      ctx,
      'POST',
      '/memory/start',
      {
        matchId,
        memoryId,
      },
    )
    if (started.status === 'queued') {
      dispatched = started
      break
    }

    // `preparing`: the server dispatched a fresh, pick-scoped search rather
    // than a walk. Poll it to `ready`, then loop to call /start again.
    stderr.write(
      `[poll] matchId=${started.matchId} status=preparing (pick-scoped search for ${memoryId})\n`,
    )
    const preparedMatch = await resolveMatch(
      ctx,
      await internalV2Request<MemoryMatchStatusResponse>(
        ctx,
        'GET',
        `/memory/match/${started.matchId}`,
      ),
      deadline,
    )
    if (preparedMatch == null) {
      return
    }
    if (preparedMatch.status === 'failed') {
      print({
        matchId: preparedMatch.matchId,
        status: 'failed',
        reason: preparedMatch.reason,
      })
      process.exitCode = 1
      return
    }
    matchId = preparedMatch.matchId
  }

  if (dispatched == null) {
    print({
      status: 'timeout',
      message: `Could not confirm memoryId ${memoryId} after ${MAX_PREPARE_ROUNDS} pick-scoped search rounds.`,
      matchId,
    })
    process.exitCode = 3
    return
  }

  if (!wait) {
    print(dispatched)
    return
  }

  let run = await internalV2Request<MemoryRunResponse>(
    ctx,
    'GET',
    `/memory/runs/${dispatched.runId}`,
  )
  while (run.status !== 'completed' && run.status !== 'failed') {
    if (Date.now() >= deadline) {
      print({...run, timedOut: true})
      process.exitCode = 3
      return
    }
    stderr.write(`[poll] runId=${run.runId} status=${run.status}\n`)
    await delay(MEMORY_POLL_INTERVAL_MS)
    run = await internalV2Request<MemoryRunResponse>(
      ctx,
      'GET',
      `/memory/runs/${dispatched.runId}`,
    )
  }

  print(run)
  if (run.status === 'failed') {
    process.exitCode = 1
  }
}

export const commandMemory = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  try {
    if (subcommand === 'memorize') {
      await runMemorize(ctx)
      return
    }
    if (subcommand === 'replay') {
      await runReplay(ctx, positionals)
      return
    }
    if (subcommand === 'match') {
      // Finding a memory id is the step BEFORE `skills build --memory`:
      // without it that source is only usable by someone who already knows
      // the ids, which nobody does.
      print(
        await ctx.client.v2.matchMemory({
          goal: getFlag(ctx.flags, 'goal'),
          imageAssetId: getFlag(ctx.flags, 'image-asset'),
          imageUrl: getFlag(ctx.flags, 'image-url'),
        }),
      )
      return
    }
  } catch (error) {
    if (
      error instanceof AssetHubApiError &&
      CALLER_ERROR_STATUSES.has(error.status)
    ) {
      print({
        error: {code: error.code, message: error.message, status: error.status},
      })
      process.exitCode = 2
      return
    }
    throw error
  }

  throw new Error(
    'Unknown memory command. Use "memory memorize" or "memory replay".',
  )
}
