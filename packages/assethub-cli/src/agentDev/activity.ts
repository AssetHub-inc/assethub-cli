// One transcript line -> the sanitized activity shown by `assethub agent dev`.
//
// Same rules as saved sessions (../hooks): only the conversation is kept
// (trim.ts), then recognised secrets are masked (redact.ts). Everything here
// runs before a line reaches the local database, so neither the database nor
// the browser ever holds the original.

import {REDACTED, redactText} from '../hooks/redact.js'
import {parseTranscript} from '../hooks/transcript.js'
import {codexEntry, trimTranscriptEntry} from '../hooks/trim.js'
import type {HookClient} from '../hooks/types.js'

export type Activity = {
  /** `summary` is a compaction summary; `error` is an API or stream error, including retries. */
  kind: 'prompt' | 'reply' | 'tool' | 'result' | 'summary' | 'error' | 'notice'
  at?: string
  text: string
  /** `text` was longer than MAX_TEXT_CHARS. */
  truncated?: true
  /** Links a `result` to its `tool`. */
  toolId?: string
  toolName?: string
  /** One line saying what the tool was asked to do. */
  title?: string
  failed?: true
  /** Written by a subagent into the same transcript. */
  subagent?: true
}

/** An activity as stored and sent to the browser. */
export type RecordedActivity = Activity & {seq: number}

export const MAX_TEXT_CHARS = 4_000
const MAX_TITLE_CHARS = 160
/** Longest string the masking rules run over; far more than is ever shown. */
const MAX_SCAN_CHARS = 64 * 1024
const MAX_DEPTH = 12

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json =>
  value != null && typeof value === 'object' && !Array.isArray(value)

// A key cut off before its END line, which redactText leaves alone.
const OPEN_PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*$/

export const sanitizeText = (text: string): string =>
  redactText(text.slice(0, MAX_SCAN_CHARS)).replace(OPEN_PRIVATE_KEY, REDACTED)

const isSecretName = (name: string): boolean =>
  redactText(JSON.stringify({[name]: 'x'})).includes(REDACTED)

/** A header or name in one argument can hold its secret in the next: `['-H', 'X-Api-Key:', 'value']`. */
const isSecretAfter = (previous: unknown, item: unknown): boolean =>
  typeof previous === 'string' &&
  typeof item === 'string' &&
  item.length > 0 &&
  item.length <= 1_000 &&
  !redactText(`${previous.slice(-200)} ${item}`).endsWith(redactText(item))

/**
 * Mask every string in a parsed value. Masking the raw JSON line instead can
 * eat a closing quote (`"TOKEN="`) and lose the whole line.
 */
const sanitizeValue = (value: unknown, depth = 0): unknown => {
  if (typeof value === 'string') return sanitizeText(value)
  if (value === null || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return '[nested too deeply]'
  if (Array.isArray(value)) return value.map((item, index) => {
    const previous = value[index - 1]
    if (isSecretAfter(previous, item)) return REDACTED
    if (isObject(previous) && isObject(item) && isSecretAfter(previous.text, item.text))
      return sanitizeValue({...item, text: REDACTED}, depth + 1)
    return sanitizeValue(item, depth + 1)
  })
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      sanitizeText(key),
      isSecretName(key) && item !== null && item !== '' ? REDACTED : sanitizeValue(item, depth + 1),
    ]),
  )
}

export const clip = (text: string, max = MAX_TEXT_CHARS): {text: string; truncated?: true} =>
  text.length > max ? {text: text.slice(0, max), truncated: true} : {text}

const oneLine = (text: string): string => clip(text.replace(/\s+/g, ' ').trim(), MAX_TITLE_CHARS).text

const TITLE_FIELDS = ['description', 'command', 'cmd', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt', 'input']

const commandText = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : Array.isArray(value)
      ? value.filter(item => typeof item === 'string').join(' ')
      : ''

const toolTitle = (input: unknown): string => {
  if (!isObject(input)) return ''
  for (const field of TITLE_FIELDS) {
    const text = oneLine(commandText(input[field]))
    if (text) return text
  }
  return ''
}

/** A call that is only a command reads better as one than as JSON. */
const toolInputText = (input: unknown): string => {
  if (isObject(input)) {
    const command = commandText(input.command ?? input.cmd)
    if (command) return command
  }
  return JSON.stringify(input ?? {}, null, 2)
}

const resultText = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(block =>
      !isObject(block) ? '' : block.type === 'image' ? '[image]' : typeof block.text === 'string' ? block.text : '',
    )
    .filter(Boolean)
    .join('\n')
}

// ---- what trimming drops but a failure view needs ----

const CODEX_FAILURE_TEXT = /^(?:apply_patch verification failed|failed to parse function arguments|unsupported call|aborted by user)/i
const CODEX_EXIT_CODE = /^(?:Exit code:|Process exited with code) (-?\d+)\s*$/m

/** Codex marks no result as failed; its exit code sits in the header before the output. */
const codexResultFailed = (output: unknown): boolean => {
  if (Array.isArray(output)) return output.some(block => isObject(block) && codexResultFailed(block.text))
  if (isObject(output)) {
    if (output.success === false) return true
    const exitCode = isObject(output.metadata) ? output.metadata.exit_code : undefined
    return typeof exitCode === 'number' ? exitCode !== 0 : codexResultFailed(output.content)
  }
  if (typeof output !== 'string') return false
  if (output.trimStart().startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(output)
      if (isObject(parsed) && isObject(parsed.metadata)) return codexResultFailed(parsed)
    } catch {
      // plain text that happens to start with a brace
    }
  }
  if (CODEX_FAILURE_TEXT.test(output)) return true
  // Only the header: a command may print these words itself.
  const outputAt = output.search(/^Output:/m)
  const header = outputAt === -1 ? output.split('\n', 1)[0] : output.slice(0, outputAt)
  const code = CODEX_EXIT_CODE.exec(header)?.[1]
  return code !== undefined && Number(code) !== 0
}

const timestampOf = (entry: Json): {at?: string} => {
  const time = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : Number.NaN
  return Number.isNaN(time) ? {} : {at: new Date(time).toISOString()}
}

/** Errors and interruptions, which are not conversation and so not in the trimmed entry. */
const outOfBand = (entry: Json, client: HookClient): Activity | undefined => {
  const at = timestampOf(entry)
  if (client === 'claude') {
    if (entry.type !== 'system' || entry.subtype !== 'api_error') return undefined
    const status = isObject(entry.error) && Number.isInteger(entry.error.status) ? ` (HTTP ${entry.error.status})` : ''
    const retry = Number.isInteger(entry.retryAttempt)
      ? `; retry ${entry.retryAttempt}${Number.isInteger(entry.maxRetries) ? ` of ${entry.maxRetries}` : ''}`
      : ''
    return {kind: 'error', ...at, text: `The model API returned an error${status}${retry}.`}
  }
  if (entry.type !== 'event_msg' || !isObject(entry.payload)) return undefined
  const {type, message} = entry.payload
  if (type === 'turn_aborted') return {kind: 'notice', ...at, text: 'The turn was interrupted.'}
  if (type !== 'error' && type !== 'stream_error') return undefined
  return {kind: 'error', ...at, ...clip(sanitizeText(typeof message === 'string' ? message : 'Codex reported an error.'))}
}

const COMMAND_NAME = /<command-name>([^<]*)<\/command-name>/
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/

/** Claude Code writes slash commands, their output and interruptions as user messages. */
const claudePrompt = (text: string): Pick<Activity, 'kind' | 'text'> | undefined => {
  if (/^<local-command-(?:stdout|stderr|caveat)>/.test(text)) return undefined
  if (text.startsWith('[Request interrupted by user')) return {kind: 'notice', text: 'Interrupted by the user.'}
  const command = COMMAND_NAME.exec(text)?.[1].trim()
  return {kind: 'prompt', text: command ? `${command} ${COMMAND_ARGS.exec(text)?.[1] ?? ''}`.trim() : text}
}

/** An image-only prompt still starts a turn, so say there was one. */
const labelImages = (entry: Json): Json => {
  const message = entry.message as Json | undefined
  if (entry.type !== 'user' || !isObject(message) || !Array.isArray(message.content)) return entry
  const content = message.content.map(block => (isObject(block) && block.type === 'image' ? {type: 'text', text: '[image]'} : block))
  return {...entry, message: {...message, content}}
}

/** The activity in one parsed transcript line, in order; empty for bookkeeping lines. */
export const activityFromEntry = (entry: unknown, client: HookClient): Activity[] => {
  if (!isObject(entry)) return []
  const extra = outOfBand(entry, client)
  if (extra) return [extra]
  const trimmed = client === 'codex' ? codexEntry(entry) : trimTranscriptEntry(entry)
  if (!trimmed) return []
  const clean = labelImages(sanitizeValue(trimmed) as Json)
  const common = {...timestampOf(entry), ...(entry.isSidechain === true ? {subagent: true as const} : {})}
  if (clean.type === 'summary') return [{kind: 'summary', ...common, ...clip(String(clean.summary))}]

  const activities: Activity[] = []
  const content = (clean.message as Json).content
  if (clean.type === 'user' && Array.isArray(content)) {
    for (const block of content) {
      if (!isObject(block) || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue
      const failed =
        client === 'codex' ? codexResultFailed((entry.payload as Json).output) : block.is_error === true
      activities.push({
        kind: 'result',
        ...common,
        toolId: block.tool_use_id,
        ...(failed ? {failed: true as const} : {}),
        ...clip(resultText(block.content)),
      })
    }
  }
  for (const item of parseTranscript(JSON.stringify(clean)).items) {
    if (item.kind === 'tool') {
      activities.push({
        kind: 'tool',
        ...common,
        toolId: item.toolUseId,
        toolName: oneLine(item.toolName) || 'unknown',
        title: toolTitle(item.input),
        ...clip(toolInputText(item.input)),
      })
    } else if (item.kind === 'assistant') {
      activities.push({kind: entry.isApiErrorMessage === true ? 'error' : 'reply', ...common, ...clip(item.text)})
    } else if (entry.isCompactSummary === true) {
      activities.push({kind: 'summary', ...common, ...clip(item.text)})
    } else {
      const prompt = client === 'claude' ? claudePrompt(item.text) : {kind: 'prompt' as const, text: item.text}
      if (prompt) activities.push({...common, ...prompt, ...clip(prompt.text)})
    }
  }
  return activities
}
