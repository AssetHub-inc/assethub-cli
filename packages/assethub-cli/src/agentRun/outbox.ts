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
  /** A model state: the note's one picture, and optionally a GLB in `models/`. */
  state?: {round?: number; model?: ModelCopy}
  evaluation?: {evaluator: 'check' | 'ai'; results: EvaluationResult[]; check?: object}
}

export type ModelCopy = {file: string; name: string; sha256: string; size: number; failures?: number}
// Then the state goes without it, so that later reports are not held back.
const MODEL_TRIES = 3

const UPLOAD_MS = 180_000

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
  /** Evaluations whose details the server did not take; the verdicts went. */
  trimmed: {entry: Entry; error: Error}[]
  /** States sent without their GLB, and where the copy was left. */
  withoutModel: {entry: Entry; error: Error; file: string}[]
  pending: number
  /** Why the queue stopped. */
  failure?: Error
}

export const api = <T>(auth: CommandContext['auth'], method: 'GET' | 'POST', path: string, body?: unknown) =>
  internalV2Request<T>({auth}, method, path, body, AbortSignal.timeout(REQUEST_MS))

/** A 4xx answer will not change by asking again; anything else may. */
export const isRefusal = (error: unknown): error is AssetHubApiError =>
  error instanceof AssetHubApiError && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)

export const alive = (pid: number): boolean => {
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

/** Straight to storage: the file is too large for the API. */
const sendModel = async (auth: CommandContext['auth'], dir: string, runId: string, model: ModelCopy) => {
  const {file, name, sha256, size} = model
  const path = `${agentRunsPath}/${runId}/models`
  const place = await api<{stored: boolean; upload?: string}>(auth, 'POST', path, {action: 'upload', sha256, size})
  if (!place.stored) {
    // The signed URL is its own permission; no key is sent to storage.
    const response = await fetch(place.upload!, {
      method: 'PUT',
      headers: {'content-type': 'model/gltf-binary'},
      body: new Uint8Array(await readFile(join(dir, 'models', file))),
      signal: AbortSignal.timeout(UPLOAD_MS),
    })
    if (!response.ok) throw new Error(`The model upload failed (${response.status})`)
    await api(auth, 'POST', path, {action: 'ready', sha256})
  }
  return {sha256, size, name}
}

/** Undefined once the upload has failed too often: the state goes alone. */
const tryModel = async (auth: CommandContext['auth'], dir: string, runId: string, entry: Entry, result: Flush) => {
  const copy = entry.state!.model!
  try {
    return await sendModel(auth, dir, runId, copy)
  } catch (error) {
    // A refusal is final, and a lost copy can never be sent.
    if (isRefusal(error) || (error as NodeJS.ErrnoException).code === 'ENOENT') throw error
    copy.failures = (copy.failures ?? 0) + 1
    if (copy.failures < MODEL_TRIES) {
      await save(dir, entry)
      throw error
    }
    result.withoutModel.push({entry, error: error as Error, file: join(dir, 'models', copy.file)})
    // No longer part of the entry, so its copy stays for a later try.
    delete entry.state!.model
    await save(dir, entry)
    return undefined
  }
}

const rewrite = (dir: string, entries: Entry[]) =>
  writeAtomic(join(dir, 'outbox.jsonl'), entries.map(entry => `${JSON.stringify(entry)}\n`).join(''))

const save = async (dir: string, entry: Entry) =>
  rewrite(dir, (await readOutbox(dir)).map(other => (other.operationId === entry.operationId ? entry : other)))

const send = async (
  auth: CommandContext['auth'],
  dir: string,
  runId: string,
  entry: Entry,
  result: Flush,
): Promise<RunChange> => {
  const {kind, stepId, note, operationId} = entry
  const media = new Map<string, object>()
  for (const picture of entry.pictures) {
    const bytes = new Uint8Array(await readFile(join(dir, 'pictures', picture.file)))
    const stored = await api<object>(auth, 'POST', `${agentRunsPath}/${runId}/media`, bytes)
    media.set(picture.file, {...stored, name: picture.name})
  }
  if (entry.evaluation) {
    const {evaluator, results, check} = entry.evaluation
    const post = (details?: object) =>
      api<RunChange>(auth, 'POST', `${agentRunsPath}/${runId}/evaluations`, {
        stepId,
        evaluator,
        operationId,
        ...(details && {check: details}),
        results: results.map(({reference, picture, ...result}) => ({
          ...result,
          ...(reference && {reference: media.get(reference)}),
          ...(picture && {picture: media.get(picture)}),
        })),
      })
    try {
      return await post(check)
    } catch (error) {
      // The verdicts matter more than what was read for them.
      if (!check || !(error instanceof AssetHubApiError) || ![400, 413].includes(error.status)) throw error
      const change = await post()
      result.trimmed.push({entry, error})
      return change
    }
  }
  const {state} = entry
  const model = state?.model && (await tryModel(auth, dir, runId, entry, result))
  return api<RunChange>(auth, 'POST', `${agentRunsPath}/${runId}/events`, {
    ...(state && {modelState: true, ...(state.round !== undefined && {round: state.round}), ...(model && {model})}),
    kind,
    ...(stepId !== undefined && {stepId, media: [...media.values()]}),
    note,
    operationId,
  })
}

const remove = async (dir: string, entry: Entry) => {
  const rest = (await readOutbox(dir)).filter(other => other.operationId !== entry.operationId)
  await rewrite(dir, rest)
  for (const picture of entry.pictures) await rm(join(dir, 'pictures', picture.file), {force: true})
  if (entry.state?.model) await rm(join(dir, 'models', entry.state.model.file), {force: true})
}

/** An expired sign-in is fixed by signing in, so the work stays queued. */
export const isSignIn = (error: unknown): boolean =>
  error instanceof AssetHubApiError && (error.status === 401 || error.status === 403)

/** Send queued reports in order. Call inside `withLock`. */
export const flush = async (auth: CommandContext['auth'], dir: string, runId: string): Promise<Flush> => {
  const result: Flush = {refused: [], trimmed: [], withoutModel: [], pending: 0}
  const queue = await readOutbox(dir)
  for (const [index, entry] of queue.entries()) {
    try {
      result.change = await send(auth, dir, runId, entry, result)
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
