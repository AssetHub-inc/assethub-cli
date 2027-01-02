// The benchmark suite: which assets, under which conditions, with which limits.
// A person writes it; every command reads it again, so nothing starts on a
// suite whose rights, budget or acceptance checks are missing.
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {basename, dirname, resolve} from 'node:path'

import {UUID_PATTERN} from '../cli/types.js'

export type Measure = {id: string; label: string; min?: number; max?: number}
export type BenchCase = {
  id: string
  kind: 'character' | 'weapon' | 'prop'
  agent: {agentId: string; projectId: string; revision: number; private: boolean}
  inputs: {file: string; sha256: string}[]
  /** The version a person accepted. Never shown to the agent under test. */
  reference?: string
  maxCredits: number
  rights: {owner: string; workspaceId: string; uses: string[]; confirmedBy: string; confirmedOn: string}
  acceptance: Measure[]
}
export type Suite = {
  version: 1
  id: string
  maxCredits: number
  repeats: number
  /** The most one call may cost, by command ("mesh generate"). No price, no call. */
  prices: Record<string, number>
  baseline: {model: string; wording: string}
  models: Record<string, {client: 'claude' | 'codex' | 'other'; model: string}>
  wordings: Record<string, string>
  repeatability?: {
    targetsPercent: {reliability: number; similarity: number; acceptance: number}
    steps: {id: string; provider: string; model: string; temperature: number | null; seed: number | null; toolVersion: string}[]
  }
  cases: BenchCase[]
}
export type LoadedSuite = {suite: Suite; path: string; dir: string}

export const MIN_REPEATS = 3
/** Every trial shows the art to the model provider that runs the agent. */
const REQUIRED_USES = ['benchmark', 'send-to-models']
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/

type Raw = Record<string, unknown>
const object = (value: unknown): Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Raw) : {}
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const filled = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const credits = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const unique = (values: unknown[]) => new Set(values).size === values.length

const caseProblems = (value: unknown, at: string): string[] => {
  const one = object(value)
  const agent = object(one.agent)
  const rights = object(one.rights)
  const uses = list(rights.uses)
  const checks = list(one.acceptance).map(object)
  const inputs = list(one.inputs).map(object)
  const problems: string[] = []
  const need = (ok: boolean, message: string) => void (ok || problems.push(`${at}.${message}`))

  need(filled(one.id) && ID.test(one.id), 'id must be lower-case letters, digits and "-"')
  need(['character', 'weapon', 'prop'].includes(String(one.kind)), 'kind must be character, weapon or prop')
  for (const key of ['agentId', 'projectId'])
    need(UUID_PATTERN.test(String(agent[key])), `agent.${key} must be a UUID`)
  need(credits(agent.revision) && agent.revision > 0, 'agent.revision must be the saved revision to repeat')
  need(typeof agent.private === 'boolean', 'agent.private must be true or false')
  need(
    inputs.length > 0 && inputs.every(i => filled(i.file) && /^[0-9a-f]{64}$/.test(String(i.sha256))),
    'inputs needs at least one {file, sha256}',
  )
  need(unique(inputs.map(i => basename(String(i.file)).toLowerCase())), 'inputs: every file needs its own name, also across folders')
  need(one.reference === undefined || filled(one.reference), 'reference must be a file')
  need(credits(one.maxCredits), 'maxCredits must be a whole number of credits')
  for (const key of ['owner', 'confirmedBy']) need(filled(rights[key]), `rights.${key} must name who`)
  need(/^\d{4}-\d{2}-\d{2}$/.test(String(rights.confirmedOn)), 'rights.confirmedOn must be a date (YYYY-MM-DD)')
  need(UUID_PATTERN.test(String(rights.workspaceId)), 'rights.workspaceId must be the workspace that may keep the results')
  for (const use of REQUIRED_USES)
    need(uses.includes(use), `rights.uses does not allow "${use}". Ask the owner; do not add it yourself`)
  need(checks.length > 0 && unique(checks.map(c => c.id)), 'acceptance needs at least one check, each with its own id')
  for (const check of checks) {
    need(filled(check.id) && ID.test(check.id) && filled(check.label), 'acceptance: every check needs an id and a label')
    need(
      (check.min === undefined || finite(check.min)) && (check.max === undefined || finite(check.max)) &&
        (check.min !== undefined || check.max !== undefined),
      `acceptance: ${String(check.id)} needs a number for min or max`,
    )
  }
  return problems
}

/** The suite, or one error that lists everything wrong with it. */
export const parseSuite = (value: unknown): Suite => {
  const raw = object(value)
  const models = object(raw.models)
  const wordings = object(raw.wordings)
  const baseline = object(raw.baseline)
  const cases = list(raw.cases)
  const problems: string[] = []
  const need = (ok: boolean, message: string) => void (ok || problems.push(message))

  need(raw.version === 1, 'version must be 1')
  need(filled(raw.id) && ID.test(raw.id), 'id must be lower-case letters, digits and "-"')
  need(credits(raw.maxCredits), 'maxCredits must be a whole number of credits')
  need(
    credits(raw.repeats) && raw.repeats >= MIN_REPEATS && raw.repeats <= 20,
    `repeats must be ${MIN_REPEATS} to 20: fewer cannot show how much results vary by themselves`,
  )
  need(Object.values(object(raw.prices)).every(p => credits(p) && p > 0), 'prices must be whole credits above 0')
  need(
    Object.entries(models).every(
      ([id, m]) => ID.test(id) && ['claude', 'codex', 'other'].includes(String(object(m).client)) && filled(object(m).model),
    ),
    'models: every entry needs an id, a client (claude, codex or other) and a model',
  )
  need(Object.entries(wordings).every(([id, text]) => ID.test(id) && filled(text)), 'wordings: every entry needs an id and a text')
  need(
    unique(Object.values(models).map(m => `${String(object(m).client)} ${String(object(m).model)}`)) && unique(Object.values(wordings)),
    'models and wordings: two entries are the same, so there is nothing to compare',
  )
  need(Object.hasOwn(models, String(baseline.model)), 'baseline.model must be one of models')
  need(Object.hasOwn(wordings, String(baseline.wording)), 'baseline.wording must be one of wordings')
  need(cases.length > 0 && unique(cases.map(c => object(c).id)), 'cases needs at least one case, each with its own id')
  cases.forEach((one, index) => problems.push(...caseProblems(one, `cases[${index}]`)))
  if (raw.repeatability !== undefined) {
    const spec = object(raw.repeatability)
    need(cases.length <= 100, 'repeatability supports at most 100 cases')
    need(/^[a-z0-9_.@:/+-]{1,128}$/i.test(String(object(models[String(baseline.model)]).model)),
      'repeatability needs a short baseline model ID, without spaces')
    const targets = object(spec.targetsPercent)
    const steps = list(spec.steps).map(object)
    need(['reliability', 'similarity', 'acceptance'].every(k => {
      const v = targets[k]
      return finite(v) && v >= 0 && v <= 100
    }), 'repeatability.targetsPercent needs three percentages from 0 to 100')
    need(Array.isArray(spec.steps) && steps.length <= 100 && unique(steps.map(s => s.id)) && steps.every(s =>
      ['id', 'provider', 'model', 'toolVersion'].every(k => filled(s[k]) && /^[a-z0-9_.@:/+-]{1,128}$/i.test(String(s[k]))) &&
      (s.temperature === null || (finite(s.temperature) && s.temperature >= 0)) &&
      (s.seed === null || Number.isSafeInteger(s.seed))
    ), 'repeatability.steps needs at most 100 unique IDs, provider, model, toolVersion, temperature and seed (null if unavailable)')
  }
  if (problems.length) throw new Error(`The suite is not ready:\n${problems.map(p => `  - ${p}`).join('\n')}`)

  const suite = {...(value as Suite)}
  // Whitelist exported fields. A suite can contain private metadata.
  if (suite.repeatability) {
    const {targetsPercent: {reliability, similarity, acceptance}, steps} = suite.repeatability
    suite.repeatability = {
      targetsPercent: {reliability, similarity, acceptance},
      steps: steps.map(({id, provider, model, toolVersion, temperature, seed}) => ({id, provider, model, toolVersion, temperature, seed})),
    }
  }
  const {credits: worst} = planOf(suite)
  if (worst > suite.maxCredits)
    throw new Error(`All trials together may use ${worst} credits, over the suite limit of ${suite.maxCredits}. Plan fewer trials or ask for a higher limit.`)
  return suite
}

export type Variant = {model: string; wording: string}

/** The baseline, then every other model, then every other wording: one change at a time. */
export const variantsOf = ({baseline, models, wordings}: Suite): Variant[] => [
  baseline,
  ...Object.keys(models).filter(m => m !== baseline.model).map(model => ({model, wording: baseline.wording})),
  ...Object.keys(wordings).filter(w => w !== baseline.wording).map(wording => ({model: baseline.model, wording})),
]

export const variantName = ({baseline}: Suite, {model, wording}: Variant): string =>
  model !== baseline.model ? `model ${model}` : wording !== baseline.wording ? `wording ${wording}` : 'baseline'

export const planOf = (suite: Suite) => {
  const perCase = variantsOf(suite).length * suite.repeats
  return {
    trials: perCase * suite.cases.length,
    credits: suite.cases.reduce((sum, one) => sum + one.maxCredits * perCase, 0),
  }
}

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

/** Trials are comparable only when made under these exact conditions. */
export const conditionsOf = (suite: Suite, one: BenchCase, variant: Variant): string =>
  sha256(
    JSON.stringify([
      one.agent.agentId, one.agent.revision, one.inputs.map(i => i.sha256), one.maxCredits,
      one.acceptance.map(c => [c.id, c.label, c.min ?? null, c.max ?? null]),
      Object.entries(suite.prices).sort(([a], [b]) => (a < b ? -1 : 1)),
      suite.models[variant.model]!.client, suite.models[variant.model]!.model, suite.wordings[variant.wording],
      ...(suite.repeatability ? [suite.repeatability.steps, one.agent.projectId, one.rights.workspaceId, one.agent.private, references.get(one)] : []),
    ]),
  )

// Keep the reference digest out of the generation prompt and suite serialization.
const references = new WeakMap<BenchCase, string>()

export const loadSuite = async (path: string): Promise<LoadedSuite> => {
  const text = await readFile(path, 'utf8')
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${(error as Error).message}`)
  }
  const suite = parseSuite(value)
  const dir = dirname(path)
  for (const one of suite.cases) {
    for (const input of one.inputs) {
      const actual = sha256(await readFile(resolve(dir, input.file)))
      if (actual !== input.sha256)
        throw new Error(`${input.file} changed since the suite was written (sha256 is now ${actual}). Trials with different inputs cannot be compared.`)
    }
    if (one.reference) {
      const reference = sha256(await readFile(resolve(dir, one.reference)))
      references.set(one, reference)
      if (one.inputs.some(i => i.sha256 === reference))
        throw new Error(`Case ${one.id}: the reference is also an input. The agent under test must not see the accepted version.`)
    }
  }
  return {suite, path, dir}
}
