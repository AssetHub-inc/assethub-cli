// Follow one growing transcript and record its activity.
//
// Every read starts at the recorded position, which only ever moves to the end
// of a line in the same transaction that saves that line's activity. So a
// half-written line is simply read again later, and a crash or a failed write
// neither loses nor repeats anything.

import {createHash} from 'node:crypto'
import {type FileHandle, open} from 'node:fs/promises'

import type {HookClient} from '../hooks/types.js'
import {type Activity, activityFromEntry} from './activity.js'
import {fileId, readFlags} from './discover.js'
import type {ActivityStore, Position} from './store.js'

export type RecorderStatus = {
  /**
   * `reading`: catching up with what is already in the file. `watching`: up to
   * date. A changed source or persistent error pauses until fresh consent.
   */
  state: 'reading' | 'watching' | 'missing' | 'unreadable' | 'not-saved' | 'paused'
  skipped: number
  epoch: number
}

export type Recorder = {
  status: () => RecorderStatus
  start: () => void
  stop: () => Promise<void>
  /** Read what is new once; `start` does this on a timer. */
  poll: () => Promise<void>
}

const POLL_INTERVAL_MS = 400
const WINDOW_BYTES = 1024 * 1024
/** A longer line (many large inline images) is skipped rather than held in memory. */
export const MAX_LINE_BYTES = 64 * 1024 * 1024
const HEAD_BYTES = 4096
const NEWLINE = 0x0a

const isObject = (value: unknown): value is Record<string, unknown> => value != null && typeof value === 'object' && !Array.isArray(value)
class SourceChanged extends Error {}

const readAt = async (file: FileHandle, start: number, length: number): Promise<Buffer> => {
  const buffer = Buffer.alloc(length)
  let filled = 0
  while (filled < length) {
    const {bytesRead} = await file.read(buffer, filled, length - filled, start + filled)
    if (bytesRead === 0) break
    filled += bytesRead
  }
  return buffer.subarray(0, filled)
}

// Check both the start and the last committed bytes without rereading a long
// transcript on every append. The cursor alone cannot detect an in-place rewrite.
const checkpoint = async (file: FileHandle, offset: number): Promise<string> => {
  const head = await readAt(file, 0, Math.min(offset, HEAD_BYTES))
  const digest = createHash('sha256').update(head)
  if (offset > HEAD_BYTES) {
    const start = Math.max(HEAD_BYTES, offset - HEAD_BYTES)
    digest.update(await readAt(file, start, offset - start))
  }
  return digest.digest('hex')
}

export const createRecorder = (options: {
  path: string
  client: HookClient
  expectedFileId?: string
  sessionId?: string
  store: ActivityStore
  /** Called after activity is saved or the status changes. */
  onChange: () => void
  intervalMs?: number
  maxLineBytes?: number
}): Recorder => {
  const {store, client} = options
  // The store holds an exclusive lock for the life of this recorder. Read
  // the cursor once and advance it only after the transaction commits.
  let committed = store.position()
  const maxLineBytes = options.maxLineBytes ?? MAX_LINE_BYTES
  let state: RecorderStatus['state'] = 'reading'
  let seen = ''
  let stopped = false
  let sessionId = options.sessionId
  let failures = 0
  let timer: NodeJS.Timeout | undefined
  let running: Promise<void> | undefined

  const setState = (next: RecorderStatus['state']): void => {
    if (state === next) return
    state = next
    options.onChange()
  }

  const save = async (file: FileHandle, from: Position, activities: Activity[], offset: number, skipped: number): Promise<Position> => {
    const headBytes = Math.min(HEAD_BYTES, offset)
    const headHash = await checkpoint(file, offset)
    const next = {...from, offset, headBytes, headHash, skipped: from.skipped + skipped}
    store.append(activities, next)
    committed = next
    options.onChange()
    return next
  }

  /** Where the line that starts at `from` ends, or undefined while it is still being written. */
  const endOfLine = async (file: FileHandle, from: number): Promise<number | undefined> => {
    for (let at = from; !stopped; ) {
      const chunk = await readAt(file, at, WINDOW_BYTES)
      if (chunk.length === 0) return undefined
      const newline = chunk.indexOf(NEWLINE)
      if (newline !== -1) return at + newline + 1
      at += chunk.length
    }
    return undefined
  }

  const extract = (entry: unknown): Activity[] => {
    if (isObject(entry)) {
      const id = entry.type === 'session_meta' && isObject(entry.payload) ? entry.payload.id : entry.sessionId
      if (typeof id === 'string' && id) {
        sessionId ??= id
        if (id !== sessionId) throw new SourceChanged()
      }
    }
    return activityFromEntry(entry, client)
  }

  const readLines = (bytes: Buffer): {activities: Activity[]; skipped: number} => {
    const activities: Activity[] = []
    let skipped = 0
    for (const line of bytes.toString('utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        activities.push(...extract(JSON.parse(line)))
      } catch (error) {
        if (error instanceof SourceChanged) throw error
        skipped += 1
      }
    }
    return {activities, skipped}
  }

  const readNew = async (file: FileHandle, size: number): Promise<void> => {
    let position = committed
    if (position.headBytes > 0) {
      if (size < position.offset || (await checkpoint(file, position.offset)) !== position.headHash) {
        if (options.expectedFileId && seen) throw new SourceChanged()
        store.restart()
        committed = store.position()
        options.onChange()
        position = committed
      }
    }
    let window = WINDOW_BYTES
    while (!stopped) {
      const bytes = await readAt(file, position.offset, Math.min(window, maxLineBytes))
      if (bytes.length === 0) return
      const end = bytes.lastIndexOf(NEWLINE) + 1
      if (end > 0) {
        const {activities, skipped} = readLines(bytes.subarray(0, end))
        position = await save(file, position, activities, position.offset + end, skipped)
        window = WINDOW_BYTES
      } else if (bytes.length >= maxLineBytes) {
        const next = await endOfLine(file, position.offset + bytes.length)
        if (next === undefined) return
        const notice: Activity = {kind: 'notice', text: 'A transcript line was too long to read and was skipped.'}
        position = await save(file, position, [notice], next, 1)
      } else if (bytes.length >= window) {
        window *= 2
      } else {
        // The last line has no newline yet. Part of a JSON object never parses,
        // so if this does, the line is whole.
        try {
          const entry: unknown = JSON.parse(bytes.toString('utf8'))
          if (isObject(entry)) await save(file, position, extract(entry), position.offset + bytes.length, 0)
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error
        }
        return
      }
    }
  }

  const pollOnce = async (): Promise<void> => {
    if (stopped || state === 'paused') return
    let file: FileHandle
    try {
      file = await open(options.path, readFlags)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ELOOP') return setState('paused')
      return setState((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable')
    }
    try {
      const info = await file.stat()
      if (!info.isFile() || (options.expectedFileId && fileId(info) !== options.expectedFileId)) throw new SourceChanged()
      const version = `${info.ino}:${info.size}:${info.mtimeMs}`
      if (version !== seen) {
        await readNew(file, info.size)
        if (!stopped) seen = version
      }
      if (!stopped) setState('watching')
    } catch (error) {
      // Nothing was shown that was not saved; the next poll tries again.
      if (error instanceof SourceChanged) return setState('paused')
      setState((error as {code?: unknown}).code === 'ERR_SQLITE_ERROR' ? 'not-saved' : 'unreadable')
    } finally {
      await file.close().catch(() => {})
    }
  }

  const poll = (): Promise<void> => {
    running ??= pollOnce().finally(() => {
      running = undefined
    })
    return running
  }
  const loop = async (): Promise<void> => {
    await poll()
    if (stopped || state === 'paused') return
    failures = state === 'watching' ? 0 : failures + 1
    if (failures > 7) return setState('paused')
    const delay = Math.min((options.intervalMs ?? POLL_INTERVAL_MS) * 2 ** failures, 15_000)
    timer = setTimeout(() => void loop(), delay)
  }

  return {
    status: () => {
      const {skipped, epoch} = committed
      return {state, skipped, epoch}
    },
    start: () => void loop(),
    stop: async () => {
      stopped = true
      clearTimeout(timer)
      await running
    },
    poll,
  }
}
