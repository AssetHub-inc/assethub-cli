// The results file of `agent evaluate`, and where each look rule stands.
import type {EvaluationResult} from './outbox.js'
import type {RunDetail, RunEvaluation} from './types.js'

const MOST_RESULTS = 40
const FIELDS = ['ruleId', 'verdict', 'reason', 'fix', 'reference', 'picture', 'region']
const SIDES = ['x', 'y', 'width', 'height'] as const

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isRegion = (value: unknown): boolean =>
  isObject(value) &&
  Object.keys(value).length === SIDES.length &&
  SIDES.every(side => typeof value[side] === 'number' && value[side] >= 0 && value[side] <= 1) &&
  (value.x as number) + (value.width as number) <= 1.001 &&
  (value.y as number) + (value.height as number) <= 1.001

/** `reference` and `picture` are still the paths written in the file. */
export const parseResults = (json: string): EvaluationResult[] => {
  let rows: unknown
  try {
    rows = JSON.parse(json)
  } catch {
    throw new Error('The results file is not valid JSON')
  }
  if (!Array.isArray(rows)) throw new Error('The results file must hold a JSON array of verdicts')
  if (!rows.length || rows.length > MOST_RESULTS) throw new Error(`Give 1 to ${MOST_RESULTS} verdicts`)
  const seen = new Set<string>()
  for (const [index, row] of rows.entries()) {
    const fail = (why: string) => {
      throw new Error(`Verdict ${index + 1}: ${why}`)
    }
    if (!isObject(row)) fail('must be an object')
    const entry = row as Record<string, unknown>
    const extra = Object.keys(entry).find(key => !FIELDS.includes(key))
    if (extra) fail(`unknown field "${extra}"`)
    const {ruleId, verdict, reason, fix, reference, picture, region} = entry
    if (typeof ruleId !== 'string' || !ruleId || ruleId.length > 64) fail('ruleId is missing')
    if (seen.has(ruleId as string)) fail(`rule "${ruleId}" is listed twice`)
    seen.add(ruleId as string)
    if (!['pass', 'fail', 'unknown'].includes(verdict as string)) fail('verdict must be pass, fail or unknown')
    if (typeof reason !== 'string' || !reason.trim()) fail('reason is missing')
    for (const [name, value] of Object.entries({fix, reference, picture}))
      if (value !== undefined && typeof value !== 'string') fail(`${name} must be text`)
    if (region !== undefined && !isRegion(region))
      fail('region needs x, y, width and height as shares from 0 to 1 that stay inside the picture')
  }
  return rows as EvaluationResult[]
}

type Ruled = {id: string; subject: string; reason?: string}
export type Standing = {passed: Ruled[]; unresolved: Ruled[]; unevaluated: Ruled[]}

/** The latest round counts, but a person's verdict on the same submission wins. */
const current = (rounds: RunEvaluation[]): RunEvaluation | undefined => {
  const sorted = [...rounds].sort((a, b) => a.round - b.round)
  const latest = sorted.at(-1)
  const person = sorted.filter(e => e.evaluator === 'person').at(-1)
  return person && person.stepId === latest!.stepId && person.attempt === latest!.attempt ? person : latest
}

export const standing = ({rules, evaluations}: RunDetail): Standing | undefined => {
  if (!rules) return undefined
  const state: Standing = {passed: [], unresolved: [], unevaluated: []}
  for (const {id, subject} of rules) {
    const found = current((evaluations ?? []).filter(e => e.ruleId === id))
    if (!found) state.unevaluated.push({id, subject})
    else if (found.verdict === 'pass') state.passed.push({id, subject})
    else state.unresolved.push({id, subject, reason: `${found.verdict}: ${found.reason}`})
  }
  return state
}

export const standingLines = (state: Standing): string[] =>
  (
    [
      ['Passed', state.passed],
      ['Unresolved', state.unresolved],
      ['Not yet evaluated', state.unevaluated],
    ] as const
  ).flatMap(([title, rows]) =>
    rows.length
      ? [`${title}:`, ...rows.map(r => `  ${r.id}  ${r.subject}${r.reason ? ` - ${r.reason}` : ''}`)]
      : [],
  )
