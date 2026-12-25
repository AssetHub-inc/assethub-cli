// Every report is written to `outbox.jsonl` before it is sent and removed once
// the server answers, so a lost connection never stops production and a resend
// carries the same operation id.
import {appendFile, mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {AssetHubApiError} from '@assethub/api-client'

import {internalV2Request} from '../cli/internalApi.js'
import type {CommandContext} from '../cli/types.js'
import {writeAtomic} from './files.js'
import {agentRunsPath, type ReportKind, type RunChange, type Verdict} from './types.js'

const REQUEST_MS = 60_000
const LOCK_WAIT_MS = 120_000

export type Entry = {
  operationId: string
  kind: ReportKind | 'evaluate'
  stepId?: string
  note: string
  /** Copies in `pictures/`, so the originals may change or go away. */
  pictures: {file: string; name: string}[]
  evaluation?: {evaluator: 'check' | 'ai'; results: EvaluationResult[]}
}

/** `reference` and `picture` name a file among the entry's `pictures`. */
export type EvaluationResult = {
  ruleId: string
  verdict: Verdict
  reason: string
  fix?: string
  reference?: string
  picture?: string
  region?: {x: number; y: number; width: number; height: number}
}

export type Flush = {
  change?: RunChange
  refused: {entry: Entry; error: Error}[]
  pending: number
  /** Why the queue stopped. */
  failure?: Error
}

export const api = <T>(auth: CommandContext['auth'], method: 'GET' | 'POST', path: string, body?: unknown) =>
  internalV2Request<T>({auth}, method, path, body, AbortSignal.timeout(REQUEST_MS))

/** A 4xx answer will not change by asking again; anything else may. */
export const isRefusal = (error: unknown): error is AssetHubApiError =>
  error instanceof AssetHubApiError && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** One writer of a run's outbox at a time. */
export const withLock = async <T>(dir: string, work: () => Promise<T>): Promise<T> => {
  const lock = join(dir, '.outbox-lock')
  const until = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      await mkdir(lock)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const pid = Number(await readFile(join(lock, 'pid'), 'utf8').catch(() => ''))
    const age = await stat(lock).then(s => Date.now() - s.mtimeMs, () => 0)
    // A killed command leaves its lock behind.
    if (pid ? !alive(pid) : age > 5000) {
      const stale = `${lock}.${process.pid}.stale`
      await rename(lock, stale).then(() => rm(stale, {recursive: true, force: true}), () => {})
      continue
    }
    if (Date.now() > until) throw new Error(`Another command is still sending reports for this run (${lock}).`)
    await new Promise(done => setTimeout(done, 50))
  }
  try {
    await writeFile(join(lock, 'pid'), String(process.pid))
    return await work()
  } finally {
    await rm(lock, {recursive: true, force: true})
  }
}

export const readOutbox = async (dir: string): Promise<Entry[]> => {
  const text = await readFile(join(dir, 'outbox.jsonl'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as Entry)
}

export const append = (dir: string, entry: Entry) =>
  appendFile(join(dir, 'outbox.jsonl'), `${JSON.stringify(entry)}\n`, {mode: 0o600})

const send = async (auth: CommandContext['auth'], dir: string, runId: string, entry: Entry): Promise<RunChange> => {
  const {kind, stepId, note, operationId} = entry
  const media = new Map<string, object>()
  for (const picture of entry.pictures) {
    const bytes = new Uint8Array(await readFile(join(dir, 'pictures', picture.file)))
    const stored = await api<object>(auth, 'POST', `${agentRunsPath}/${runId}/media`, bytes)
    media.set(picture.file, {...stored, name: picture.name})
  }
  if (entry.evaluation) {
    const {evaluator, results} = entry.evaluation
    return api<RunChange>(auth, 'POST', `${agentRunsPath}/${runId}/evaluations`, {
      stepId,
      evaluator,
      operationId,
      results: results.map(({reference, picture, ...result}) => ({
        ...result,
        ...(reference && {reference: media.get(reference)}),
        ...(picture && {picture: media.get(picture)}),
      })),
    })
  }
  return api<RunChange>(auth, 'POST', `${agentRunsPath}/${runId}/events`, {
    kind,
    ...(stepId !== undefined && {stepId, media: [...media.values()]}),
    note,
    operationId,
  })
}

const remove = async (dir: string, entry: Entry) => {
  const rest = (await readOutbox(dir)).filter(other => other.operationId !== entry.operationId)
  await writeAtomic(join(dir, 'outbox.jsonl'), rest.map(other => `${JSON.stringify(other)}\n`).join(''))
  for (const picture of entry.pictures) await rm(join(dir, 'pictures', picture.file), {force: true})
}

/** An expired sign-in is fixed by signing in, so the work stays queued. */
export const isSignIn = (error: unknown): boolean =>
  error instanceof AssetHubApiError && (error.status === 401 || error.status === 403)

/** Send queued reports in order. Call inside `withLock`. */
export const flush = async (auth: CommandContext['auth'], dir: string, runId: string): Promise<Flush> => {
  const result: Flush = {refused: [], pending: 0}
  const queue = await readOutbox(dir)
  for (const [index, entry] of queue.entries()) {
    try {
      result.change = await send(auth, dir, runId, entry)
    } catch (error) {
      // A missing picture copy can never be sent either.
      if ((!isRefusal(error) || isSignIn(error)) && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
        result.pending = queue.length - index
        result.failure = error as Error
        return result
      }
      result.refused.push({entry, error: error as Error})
    }
    await remove(dir, entry)
  }
  return result
}
