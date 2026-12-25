// What the trials say. No verdict on the suite: numbers, their spread, and who
// accepted what.
import {MIN_REPEATS, conditionsOf, variantName, variantsOf, type BenchCase, type Measure, type Suite, type Variant} from './suite.js'

export type Trial = {
  id: string
  caseId: string
  variant: Variant
  conditions: string
  folder: string
  startedAt: string
  state: 'open' | 'submitted' | 'failed'
  measures?: Record<string, number>
  credits?: number
  runId?: string
  note?: string
}
export type Comparison = {trial: string; against: string; winner: 'trial' | 'other' | 'tie'; judge: string; note: string}
export type State = {trials: Trial[]; comparisons: Comparison[]}

export type Outcome = 'open' | 'failed' | 'unknown' | 'fail' | 'pass'

const within = ({min, max}: Measure, value: number) => (min === undefined || value >= min) && (max === undefined || value <= max)

/** One value outside its limit fails; a value nobody measured never passes. */
export const outcomeOf = (trial: Trial, checks: Measure[]): Outcome => {
  if (trial.state !== 'submitted') return trial.state
  const values = checks.map(check => ({check, value: trial.measures?.[check.id]}))
  if (values.some(({check, value}) => value !== undefined && !within(check, value))) return 'fail'
  return values.some(({value}) => value === undefined) ? 'unknown' : 'pass'
}

type Spread = {n: number; min?: number; max?: number; mean?: number; sd?: number}
const spread = (values: number[]): Spread => {
  if (values.length === 0) return {n: 0}
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  return {
    n: values.length,
    min: Math.min(...values),
    max: Math.max(...values),
    mean,
    ...(values.length > 1 && {sd: Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (values.length - 1))}),
  }
}

/** Ranges that touch are not a difference: with a few trials that is all one can say. */
const versus = (base: Spread, other: Spread): string => {
  if (base.n < MIN_REPEATS || other.n < MIN_REPEATS) return 'too few trials'
  if (other.max! < base.min!) return 'lower'
  if (other.min! > base.max!) return 'higher'
  return 'within the baseline spread'
}

/** `accepted` holds the trials a person approved on the web; undefined when nobody asked the server. */
export const reportCase = (suite: Suite, one: BenchCase, state: State, accepted?: Set<string>) => {
  const all = state.trials.filter(t => t.caseId === one.id)
  const known = variantsOf(suite)
  const current = (trial: Trial) =>
    known.some(v => v.model === trial.variant.model && v.wording === trial.variant.wording) &&
    trial.conditions === conditionsOf(suite, one, trial.variant)
  const trials = all.filter(current)
  const ids = new Set(trials.map(t => t.id))
  const spreads = (variant: Variant) => {
    const mine = trials.filter(t => t.state === 'submitted' && variantName(suite, t.variant) === variantName(suite, variant))
    return one.acceptance.map(check => spread(mine.map(t => t.measures?.[check.id]).filter(v => v !== undefined)))
  }
  const base = spreads(suite.baseline)
  return {
    case: one.id,
    outdated: all.length - trials.length,
    variants: known.map((variant, index) => {
      const mine = trials.filter(t => variantName(suite, t.variant) === variantName(suite, variant))
      const count = (outcome: Outcome) => mine.filter(t => outcomeOf(t, one.acceptance) === outcome).length
      const own = spreads(variant)
      return {
        variant: variantName(suite, variant),
        planned: suite.repeats,
        pass: count('pass'),
        fail: count('fail'),
        failed: count('failed'),
        unknown: count('unknown'),
        open: count('open'),
        accepted: accepted ? mine.filter(t => accepted.has(t.id)).length : null,
        credits: mine.reduce((sum, t) => sum + (t.credits ?? 0), 0),
        checks: one.acceptance.map((check, i) => ({
          id: check.id,
          label: check.label,
          ...own[i]!,
          versusBaseline: index > 0 ? versus(base[i]!, own[i]!) : null,
        })),
      }
    }),
    comparisons: state.comparisons.filter(c => ids.has(c.trial)),
  }
}

const number = (value: number) => String(Number(value.toPrecision(4)))

export const reportLines = (result: ReturnType<typeof reportCase>): string[] => [
  `Case ${result.case}`,
  ...result.variants.flatMap(v => [
    `  ${v.variant}: ${v.pass} of ${v.pass + v.fail + v.failed + v.unknown} finished trials pass the checks (${v.fail} outside a limit, ${v.failed} not finished by the agent, ${v.unknown} not fully measured, ${v.open} open, ${v.planned} planned)`,
    `    accepted by a person on the web: ${v.accepted ?? 'not asked (--offline)'}; budget used: ${v.credits} credits`,
    ...v.checks.map(c =>
      c.n === 0
        ? `    ${c.label}: no value`
        : `    ${c.label}: ${number(c.mean!)} (${number(c.min!)} to ${number(c.max!)}, n=${c.n})${c.versusBaseline ? `, ${c.versusBaseline}` : ''}`,
    ),
  ]),
  ...result.comparisons.map(c => `  ${c.trial} against ${c.against}: ${c.winner} (${c.judge}) ${c.note}`),
  ...(result.outdated ? [`  ${result.outdated} trial(s) left out: made under other conditions than the suite now states.`] : []),
]
