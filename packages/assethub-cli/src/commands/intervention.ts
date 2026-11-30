import type {Intervention} from '@assethub/api-client'
import {readFile} from 'node:fs/promises'
import {getFlag, parseJsonValue, readStdin} from '../cli/args.js'
import type {Flags} from '../cli/types.js'

/**
 * Flag forms for the intervention ops, one per contract op.
 *
 * `params.set` has no `--params-set`: parameters arrive as repeated
 * `--set-param key=value` and merge into a single op (see below).
 */
const interventionOpFlags = [
  'add-part',
  'exclude',
  'include',
  'regenerate',
  'reject',
  'rename',
  'set-param',
] as const

type InterventionOpFlag = (typeof interventionOpFlags)[number]

const isInterventionOpFlag = (name: string): name is InterventionOpFlag =>
  (interventionOpFlags as readonly string[]).includes(name)

/** Splits on the FIRST `=` so a value may itself contain one. */
const splitOnFirstEquals = (value: string): [string, string | undefined] => {
  const index = value.indexOf('=')
  return index === -1
    ? [value, undefined]
    : [value.slice(0, index), value.slice(index + 1)]
}

const requireOpValue = (
  flag: string,
  value: string | undefined,
  shape: string,
): string => {
  if (value == null || value.trim().length === 0) {
    throw new Error(`--${flag} requires a value: --${flag} ${shape}`)
  }
  return value
}

/**
 * Builds an intervention batch from the raw argument slice.
 *
 * Raw argv rather than the parsed `Flags` record on purpose: that record is
 * keyed by flag name, so it can report every `--exclude` but not whether one of
 * them preceded an `--add-part`. The batch's order becomes the log's `seq`
 * order, which is the order the operator made the decisions in, so it has to
 * survive parsing.
 *
 * Repeated `--set-param` flags merge into ONE `params.set` op, emitted at the
 * position of the first of them. Two parameters set in the same invocation are
 * one decision; writing them as two log rows would make the log claim the
 * operator changed their mind halfway through.
 *
 * Values are not validated against the contract's key set. The CLI carries no
 * zod and must not carry a second copy of the contract either -- an unknown
 * param key is the server's 400 to give, from the one place the contract is
 * enforced. Only the shape this function itself has to parse is checked here.
 */
export const interventionOpsFromArgs = (
  args: readonly string[],
): Intervention[] => {
  const ops: Intervention[] = []
  let paramsOp: {op: 'params.set'; patch: Record<string, string>} | null = null

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (!arg.startsWith('--')) continue

    const [rawName, inlineValue] = splitOnFirstEquals(arg.slice(2))
    const flag = rawName.trim()
    if (!isInterventionOpFlag(flag)) continue

    const next = args[index + 1]
    const value =
      inlineValue != null
        ? inlineValue
        : next != null && !next.startsWith('--')
          ? ((index += 1), next)
          : undefined

    if (flag === 'add-part') {
      ops.push({op: 'part.add', name: requireOpValue(flag, value, '<name>')})
      continue
    }

    if (flag === 'exclude' || flag === 'include') {
      ops.push({
        op: flag === 'exclude' ? 'part.exclude' : 'part.include',
        targetId: requireOpValue(flag, value, '<target-id>'),
      })
      continue
    }

    if (flag === 'rename') {
      const [targetId, name] = splitOnFirstEquals(
        requireOpValue(flag, value, '<target-id>=<name>'),
      )
      if (
        targetId.trim().length === 0 ||
        name == null ||
        name.trim().length === 0
      ) {
        throw new Error('--rename requires --rename <target-id>=<name>')
      }
      ops.push({op: 'part.rename', targetId, name})
      continue
    }

    if (flag === 'regenerate') {
      const [targetId, mode] = splitOnFirstEquals(
        requireOpValue(flag, value, '<target-id>=<mode>'),
      )
      if (
        targetId.trim().length === 0 ||
        mode == null ||
        mode.trim().length === 0
      ) {
        throw new Error('--regenerate requires --regenerate <target-id>=<mode>')
      }
      ops.push({op: 'part.regenerate', targetId, mode})
      continue
    }

    if (flag === 'reject') {
      const [targetId, reason] = splitOnFirstEquals(
        requireOpValue(flag, value, '<target-id>[=<reason>]'),
      )
      if (targetId.trim().length === 0) {
        throw new Error('--reject requires --reject <target-id>[=<reason>]')
      }
      // `--reject 7=` is a typo, not "no reason": the contract rejects a blank
      // one, so it is refused here rather than round-tripped for a 400.
      if (reason != null && reason.trim().length === 0) {
        throw new Error('--reject reason must not be blank')
      }
      ops.push(
        reason == null
          ? {op: 'part.reject', targetId}
          : {op: 'part.reject', targetId, reason},
      )
      continue
    }

    const [key, paramValue] = splitOnFirstEquals(
      requireOpValue(flag, value, '<key>=<value>'),
    )
    if (
      key.trim().length === 0 ||
      paramValue == null ||
      paramValue.trim().length === 0
    ) {
      throw new Error('--set-param requires --set-param <key>=<value>')
    }
    if (paramsOp == null) {
      paramsOp = {op: 'params.set', patch: {}}
      // Cast because the patch is intentionally open here: the contract's key
      // set is enforced server-side, in one place, not duplicated in the CLI.
      ops.push(paramsOp as unknown as Intervention)
    }
    paramsOp.patch[key] = paramValue
  }

  return ops
}

export const readOpsJsonFlag = async (flags: Flags): Promise<Intervention[]> => {
  const value = getFlag(flags, 'ops-json')
  if (value == null || value === 'true' || value.trim() === '') {
    throw new Error('Missing required flag value: --ops-json <json|@file|@->')
  }
  const raw =
    value === '@-' || value === '-'
      ? await readStdin()
      : value.startsWith('@')
        ? await readFile(value.slice(1), 'utf8')
        : value
  const parsed = parseJsonValue(raw, '--ops-json')
  if (!Array.isArray(parsed)) {
    throw new Error('--ops-json must be a JSON array of intervention ops')
  }
  return parsed as Intervention[]
}
