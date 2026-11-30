import type {FileMediaType} from '@assethub/api-client'
import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {stdin, stdout} from 'node:process'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {type Flags, type ParsedArgs, UUID_PATTERN} from './types.js'

export const execFileAsync = promisify(execFile)

export const cliEntryFile = fileURLToPath(new URL('../index.js', import.meta.url))
export const monorepoRootPath = fileURLToPath(new URL('../../../../', import.meta.url))

let printSuppressed = false

export const print = (value: unknown): void => {
  if (printSuppressed) return
  stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

export const withSuppressedPrint = async <T>(
  fn: () => Promise<T>,
): Promise<T> => {
  printSuppressed = true
  try {
    return await fn()
  } finally {
    printSuppressed = false
  }
}

export const parseArgs = (args: string[]): ParsedArgs => {
  const positionals: string[] = []
  const flags: Flags = {}

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (!arg.startsWith('--')) {
      positionals.push(arg)
      continue
    }

    const withoutPrefix = arg.slice(2)
    const [rawKey, inlineValue] = withoutPrefix.split(/=(.*)/s, 2)
    const key = rawKey.trim()
    if (key.length === 0) {
      throw new Error(`Invalid flag: ${arg}`)
    }

    const next = args[index + 1]
    const value =
      inlineValue != null
        ? inlineValue
        : next != null && !next.startsWith('--')
          ? ((index += 1), next)
          : true

    const previous = flags[key]
    if (previous == null) {
      flags[key] = value
    } else if (Array.isArray(previous)) {
      previous.push(String(value))
    } else {
      flags[key] = [String(previous), String(value)]
    }
  }

  return {positionals, flags}
}

export const getFlag = (flags: Flags, name: string): string | undefined => {
  const value = flags[name]
  if (value == null || value === false) {
    return undefined
  }
  if (value === true) {
    return 'true'
  }
  if (Array.isArray(value)) {
    return value[value.length - 1]
  }
  return value
}

export const getFlagValues = (flags: Flags, name: string): string[] => {
  const value = flags[name]
  if (value == null || value === false) {
    return []
  }
  if (value === true) {
    return ['true']
  }
  return Array.isArray(value) ? value : [value]
}

export const hasFlag = (flags: Flags, name: string): boolean => flags[name] != null

export const requireFlag = (flags: Flags, name: string): string => {
  const value = getFlag(flags, name)
  if (value == null || value.trim().length === 0 || value === 'true') {
    throw new Error(`Missing required flag: --${name}`)
  }
  return value
}

export const parsePositiveIntegerFlag = (
  flags: Flags,
  name: string,
  fallback: number,
): number => {
  const raw = getFlag(flags, name)
  if (raw == null) {
    return fallback
  }
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`--${name} must be a positive number`)
  }
  return Math.floor(parsed)
}

export const parseBooleanFlag = (flags: Flags, name: string): boolean | undefined => {
  const raw = getFlag(flags, name)
  if (raw == null) {
    return undefined
  }
  if (raw === 'true') {
    return true
  }
  if (raw === 'false') {
    return false
  }
  throw new Error(`--${name} must be true or false`)
}

/**
 * An optional flag whose value must come from a fixed set.
 *
 * The server stays the authority on what it accepts; this only turns a typo
 * into an immediate local error that names the valid values, instead of a
 * round trip that comes back as an opaque 400. Same contract as
 * `parseBooleanFlag`: absent means `undefined`, present-but-wrong throws.
 */
export const parseEnumFlag = <const T extends readonly string[]>(
  flags: Flags,
  name: string,
  allowed: T,
): T[number] | undefined => {
  const raw = getFlag(flags, name)
  if (raw == null) {
    return undefined
  }
  if ((allowed as readonly string[]).includes(raw)) {
    return raw as T[number]
  }
  throw new Error(`--${name} must be one of: ${allowed.join(', ')}`)
}

export const parseMediaType = (value: string): FileMediaType => {
  if (value === 'image' || value === 'mesh') {
    return value
  }
  throw new Error('--media-type must be "image" or "mesh"')
}

export const defaultFileNameForMediaType = (mediaType: FileMediaType): string =>
  mediaType === 'image' ? 'stdin.png' : 'stdin.glb'

export const getSourceResourceIdFlag = (flags: Flags): string | undefined =>
  getFlag(flags, 'source-resource-id') ??
  getFlag(flags, 'source-id') ??
  getFlag(flags, 'resource-id')

export const readStdin = async (): Promise<string> =>
  await new Promise((resolve, reject) => {
    let value = ''
    stdin.setEncoding('utf8')
    stdin.on('data', chunk => {
      value += chunk
    })
    stdin.on('end', () => resolve(value))
    stdin.on('error', reject)
  })

export const readStdinBlob = async (type?: string): Promise<Blob> =>
  await new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    stdin.on('data', chunk => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    })
    stdin.on('end', () => {
      const buffer = Buffer.concat(chunks)
      const arrayBuffer = buffer.buffer.slice(
        buffer.byteOffset,
        buffer.byteOffset + buffer.byteLength,
      ) as ArrayBuffer
      resolve(new Blob([arrayBuffer], type == null ? undefined : {type}))
    })
    stdin.on('error', reject)
  })

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value != null && typeof value === 'object' && !Array.isArray(value)

export const getContentTypeFlag = (flags: Flags): string | undefined =>
  getFlag(flags, 'content-type') ?? getFlag(flags, 'mime-type')

export const getSourceUrlFlag = (flags: Flags): string | undefined =>
  getFlag(flags, 'source-url') ??
  getFlag(flags, 'image-url') ??
  getFlag(flags, 'url')

export const assertFlagHasValue = (value: string, flagDescription: string): string => {
  if (value === 'true' || value.trim() === '') {
    throw new Error(`Missing required flag value: ${flagDescription}`)
  }
  return value
}

export const parseJsonValue = (raw: string, sourceName: string): unknown => {
  try {
    return JSON.parse(raw)
  } catch (error) {
    throw new Error(
      `${sourceName} must be valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

export const requirePositional = (
  positionals: string[],
  index: number,
  label: string,
): string => {
  const value = positionals[index]
  if (value == null || value.trim().length === 0) {
    throw new Error(`Missing required argument: ${label}`)
  }
  return value
}

/**
 * A text flag's value, or the contents of `@file` / stdin for `@-`. Multi-line
 * text and JSON go through a file so no shell (PowerShell and cmd.exe least of
 * all) has to carry newlines or quotes inside one argument.
 */
export const readTextArgument = async (value: string): Promise<string> =>
  value === '@-'
    ? await readStdin()
    : value.startsWith('@')
      ? await readFile(resolve(value.slice(1)), 'utf8')
      : value

export const readJsonArgument = async (
  value: string,
  flag: string,
): Promise<Record<string, unknown>> => {
  const text =
    value === '@-'
      ? await readStdin()
      : value.startsWith('@')
        ? await readFile(resolve(value.slice(1)), 'utf8')
        : value
  const parsed = parseJsonValue(text, flag)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error(`${flag} must contain a JSON object`)
  return parsed as Record<string, unknown>
}

export const pageOptions = (flags: Flags) => ({
  cursor: getFlag(flags, 'cursor'),
  limit:
    getFlag(flags, 'limit') == null
      ? undefined
      : parsePositiveIntegerFlag(flags, 'limit', 50),
})

export const parseNonNegativeIntegerFlag = (
  flags: Flags,
  name: string,
): number | undefined => {
  const raw = getFlag(flags, name)
  if (raw == null || raw === 'true') {
    return undefined
  }
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`--${name} must be a non-negative integer`)
  }
  return parsed
}

/**
 * `assethub memory memorize` and `assethub memory replay`.
 *
 * Both drive the trajectory-memory feature: memorize captures a canvas as a
 * reusable recipe, replay re-runs a memory's recipe onto a new image. Neither
 * route is documented at /docs/api — the four replay addresses are listed in
 * `INTERNAL_ONLY_EXPOSED_API_PATHS` and memorize does not exist yet — so
 * neither belongs in `CLI_OPERATIONS`. See the docblock on that file for the
 * full reasoning.
 *
 * `@assethub/api-client` has no memory methods, so this module talks to the
 * API directly with `fetch`, reusing the client's own envelope types and
 * error class rather than inventing new ones.
 */

export const operationIdFlag = (flags: Flags): string => {
  const value = getFlag(flags, 'operation-id') ?? randomUUID()
  if (!UUID_PATTERN.test(value))
    throw new Error('--operation-id must be a UUID')
  return value
}
