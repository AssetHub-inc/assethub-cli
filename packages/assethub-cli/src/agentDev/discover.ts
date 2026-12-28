// Find the Claude Code and Codex transcripts that belong to one folder, and
// check a transcript the user named. Only file metadata and each session's own
// id and folder are read here: no conversation is shown before consent.

import {constants, type Stats} from 'node:fs'
import {open, readdir, realpath, stat} from 'node:fs/promises'
import {join} from 'node:path'

import type {HookClient} from '../hooks/types.js'

export type TranscriptFile = {
  client: HookClient
  /** Absolute path with symlinks resolved. */
  path: string
  fileId: string
  sessionId?: string
  /** Folder the session was started in. */
  cwd?: string
  modifiedAt: Date
  size: number
}

/** Read from the start of a transcript to identify it; Codex's first line carries its whole instructions. */
const HEAD_BYTES = 1024 * 1024
/** Only the most recent files are opened. Codex files every project's sessions together, so it needs more. */
const MAX_OPENED: Record<HookClient, number> = {claude: 50, codex: 200}

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json =>
  value != null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)

export const fileId = (info: Stats): string => `${info.dev}:${info.ino}`
export const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

const readHead = async (path: string, stopAtFirstLine: boolean, expected: string): Promise<string[]> => {
  const file = await open(path, readFlags)
  try {
    const info = await file.stat()
    if (!info.isFile() || fileId(info) !== expected) throw new Error('The selected transcript changed. Choose it again.')
    const chunks: Buffer[] = []
    let read = 0
    while (read < HEAD_BYTES) {
      const chunk = Buffer.alloc(64 * 1024)
      const {bytesRead} = await file.read(chunk, 0, chunk.length, read)
      if (bytesRead === 0) break
      chunks.push(chunk.subarray(0, bytesRead))
      read += bytesRead
      if (stopAtFirstLine && chunk.subarray(0, bytesRead).includes(0x0a)) break
    }
    return Buffer.concat(chunks).toString('utf8').split('\n')
  } finally {
    await file.close()
  }
}

const CODEX_TYPES = new Set(['session_meta', 'response_item', 'event_msg', 'turn_context', 'compacted'])

const identify = (lines: string[]): Pick<TranscriptFile, 'sessionId' | 'cwd'> & {client?: HookClient} => {
  let client: HookClient | undefined
  let sessionId: string | undefined
  let cwd: string | undefined
  for (const line of lines) {
    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (!isObject(entry)) continue
    if (CODEX_TYPES.has(String(entry.type)) && isObject(entry.payload)) {
      if (client === 'claude') continue
      client = 'codex'
      if (entry.type === 'session_meta') {
        sessionId ??= text(entry.payload.id)
        cwd ??= text(entry.payload.cwd)
      }
    } else if (client !== 'codex' && text(entry.type) && (text(entry.sessionId) || isObject(entry.message))) {
      client = 'claude'
      sessionId ??= text(entry.sessionId)
      cwd ??= text(entry.cwd)
    }
    if (client && sessionId && cwd) break
  }
  return {client, sessionId, cwd}
}

/** Check the one file the user named with --file. */
export const inspectTranscript = async (path: string, client?: HookClient): Promise<TranscriptFile> => {
  let real: string
  try {
    real = await realpath(path)
  } catch {
    throw new Error('The transcript file does not exist or cannot be read.')
  }
  const info = await stat(real)
  if (!info.isFile()) throw new Error('--file must name one transcript file, not a folder or device.')
  const found = identify(await readHead(real, false, fileId(info)))
  if (found.client && client && found.client !== client)
    throw new Error(`That file is a ${found.client === 'codex' ? 'Codex' : 'Claude Code'} transcript, not --client ${client}.`)
  const resolved = found.client ?? client
  if (!resolved)
    throw new Error('That file is not a Claude Code or Codex JSONL transcript. If the session has only just started, pass --client claude|codex.')
  return {client: resolved, path: real, fileId: fileId(info), sessionId: found.sessionId, cwd: found.cwd, modifiedAt: info.mtime, size: info.size}
}

const realOrSame = (path: string): Promise<string> => realpath(path).catch(() => path)

const candidates = async (paths: string[]): Promise<{path: string; fileId: string; modifiedAt: Date; size: number}[]> => {
  const files = await Promise.all(
    paths.map(async path => {
      const info = await stat(path).catch(() => undefined)
      return info?.isFile() && info.size > 0 ? {path, fileId: fileId(info), modifiedAt: info.mtime, size: info.size} : undefined
    }),
  )
  return files.filter(file => file !== undefined).sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime())
}

/** Claude Code keeps a project's sessions in a folder named after its path. */
export const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

/** Sessions started in exactly `cwd`, newest first. */
export const discoverTranscripts = async (options: {
  cwd: string
  claudeDir: string
  codexDir: string
  client?: HookClient
}): Promise<TranscriptFile[]> => {
  const cwd = await realOrSame(options.cwd)
  const found: TranscriptFile[] = []
  const collect = async (client: HookClient, paths: string[]): Promise<void> => {
    for (const file of (await candidates(paths)).slice(0, MAX_OPENED[client])) {
      const head = identify(await readHead(file.path, client === 'codex', file.fileId).catch(() => []))
      // Different folders can share a Claude Code folder name, so the session's own record decides.
      if (head.client !== client || !head.cwd || (await realOrSame(head.cwd)) !== cwd) continue
      found.push({...file, client, path: await realOrSame(file.path), sessionId: head.sessionId, cwd: head.cwd})
    }
  }
  if (options.client !== 'codex') {
    const names = new Set([claudeProjectSlug(cwd), claudeProjectSlug(options.cwd)])
    const paths: string[] = []
    for (const name of names) {
      const dir = join(options.claudeDir, 'projects', name)
      const entries = await readdir(dir).catch(() => [])
      // agent-*.jsonl are subagents of another session.
      paths.push(...entries.filter(entry => entry.endsWith('.jsonl') && !entry.startsWith('agent-')).map(entry => join(dir, entry)))
    }
    await collect('claude', paths)
  }
  if (options.client !== 'claude') {
    const root = join(options.codexDir, 'sessions')
    const entries = await readdir(root, {recursive: true}).catch(() => [])
    await collect('codex', entries.filter(entry => /(?:^|[\\/])rollout-[^\\/]*\.jsonl$/.test(entry)).map(entry => join(root, entry)))
  }
  return found.sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime())
}
