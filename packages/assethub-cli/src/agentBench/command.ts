// `assethub agent bench <subcommand>`: repeat a saved agent with fresh coding
// agents under fixed conditions, and compare (internal). The operator runs
// these; the agent under test sees only its trial folder.
import {createHash, randomBytes} from 'node:crypto'
import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {basename, dirname, join, resolve} from 'node:path'

import {writeAtomic} from '../agentRun/files.js'
import {api, withLock} from '../agentRun/outbox.js'
import {agentRunsPath, type RunDetail} from '../agentRun/types.js'
import {getFlag, hasFlag, parseArgs, requireFlag} from '../cli/args.js'
import {isPersonalProfile, personalAccount, resolveAuth} from '../cli/auth.js'
import {UUID_PATTERN, type Flags} from '../cli/types.js'
import {reportCase, reportLines, type Comparison, type State, type Trial} from './report.js'
import {scorecard, uploadBaseline} from './scorecard.js'
import {parseTrial, spentBy, trialFile, type TrialFile} from './spend.js'
import {conditionsOf, loadSuite, planOf, variantName, variantsOf, type BenchCase, type LoadedSuite, type Measure, type Suite, type Variant} from './suite.js'

export type BenchDeps = {cwd?: string; home?: string; write?: (text: string) => void}

const USAGE = `Usage (internal):
  assethub agent bench check <suite.json>
  assethub agent bench start <suite.json> --case <id> [--model <id> | --wording <id>]
  assethub agent bench submit <suite.json> <trial> --measures <json> [--run <run-id>] | --failed --note <text>
  assethub agent bench compare <suite.json> <trial> --against reference|<trial> --winner trial|other|tie --judge <name> --note <text>
  assethub agent bench report <suite.json> [--offline | --workspace <id> --upload] [--scorecard <new-file.json>]
  Every command takes --json. report also takes --profile <name>.`

const SHARED = ['json', 'profile', 'workspace', 'api-key', 'base-url', 'config']
const OPTIONS: Record<string, string[]> = {
  check: [],
  start: ['case', 'model', 'wording'],
  submit: ['measures', 'run', 'failed', 'note'],
  compare: ['against', 'winner', 'judge', 'note'],
  report: ['offline', 'scorecard', 'upload'],
}

type Session = LoadedSuite & {flags: Flags; home: string; cwd: string; out: (human: string[], data: object) => void}

/** State lies beside the suite, never in a trial folder. */
const stateDir = (s: LoadedSuite) => join(s.dir, `${s.suite.id}.bench`)
const statePath = (s: LoadedSuite) => join(stateDir(s), 'state.json')

const readState = async (s: LoadedSuite): Promise<State> => {
  const text = await readFile(statePath(s), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  return text === undefined ? {trials: [], comparisons: []} : (JSON.parse(text) as State)
}

const change = async <T>(s: LoadedSuite, work: (state: State) => Promise<T>): Promise<T> => {
  await mkdir(stateDir(s), {recursive: true, mode: 0o700})
  return withLock(stateDir(s), async () => {
    const state = await readState(s)
    const result = await work(state)
    await writeAtomic(statePath(s), `${JSON.stringify(state, null, 2)}\n`)
    return result
  })
}

const findTrial = (state: State, id: string | undefined): Trial => {
  const found = state.trials.find(t => t.id === id)
  if (!found) throw new Error(`Unknown trial ${id ?? ''}. Trials are listed in the suite's state.json.`)
  return found
}

const limit = ({min, max}: Measure) =>
  min === undefined ? `at most ${max}` : max === undefined ? `at least ${min}` : `${min} to ${max}`

/** Ties a followed run to its trial: the server keeps the title of a run. */
const trialTitle = (id: string) => `Benchmark ${id}`

const promptFor = (suite: Suite, one: BenchCase, variant: Variant, id: string, folder: string): string => {
  const {client} = suite.models[variant.model]!
  const {agentId, projectId, revision, private: own} = one.agent
  const inputs = one.inputs.map(i => `--input "inputs/${basename(i.file)}"`).join(' ')
  const prices = Object.entries(suite.prices).map(([command, price]) => `"assethub ${command}" up to ${price}`)
  const title = trialTitle(id)
  return `${suite.wordings[variant.wording]}

Folder: ${folder}
${suite.repeatability ? 'Read config.json first. Use its declared steps exactly. If a required setting cannot be honored, stop and report it. Never substitute providers.\n' : ''}
1. Work only in this folder. The pictures are in inputs/.
2. Start the saved agent and follow its steps with the skill agent-builder-run:

   assethub agent run ${agentId} --project ${projectId}${own ? ' --private' : ''} --revision ${revision} --workspace ${one.rights.workspaceId} --client ${client} --title "${title}" ${inputs}

3. This is a repeat from the saved agent alone. Do not search earlier conversations, memories, other folders or Agent Builder records of this asset for a finished version or its numbers.
4. Budget: ${one.maxCredits} credits (${prices.join(', ') || 'no paid command is approved'}). Prices are for one result. The CLI stops at the limit. When it does, stop spending and say so; do not go around it.
5. The art belongs to ${one.rights.owner}. Do not send it anywhere except the models this work uses and workspace ${one.rights.workspaceId}, and do not share the result.
6. Put the finished files in output/. They are measured by someone else against:
${one.acceptance.map(check => `   - ${check.label}: ${limit(check)}`).join('\n')}
7. If you cannot finish, say what stopped you. An honest failure is a result.
`
}

const check = async (s: Session) => {
  const plan = planOf(s.suite)
  s.out(
    [
      `Suite ${s.suite.id} is ready: ${s.suite.cases.length} case(s), ${plan.trials} trials, at most ${plan.credits} of ${s.suite.maxCredits} credits.`,
      ...s.suite.cases.map(c => `  ${c.id} (${c.kind}): rights confirmed by ${c.rights.confirmedBy} on ${c.rights.confirmedOn}, ${c.maxCredits} credits per trial`),
      `Order: baseline, then ${variantsOf(s.suite).slice(1).map(v => variantName(s.suite, v)).join(', ') || 'nothing else'}. Nothing was started.`,
    ],
    {...plan, maxCredits: s.suite.maxCredits},
  )
}

const start = async (s: Session) => {
  const {suite, flags} = s
  const one = suite.cases.find(c => c.id === requireFlag(flags, 'case'))
  if (!one) throw new Error(`Unknown case. Cases: ${suite.cases.map(c => c.id).join(', ')}`)
  const variant = {model: getFlag(flags, 'model') ?? suite.baseline.model, wording: getFlag(flags, 'wording') ?? suite.baseline.wording}
  if (!Object.hasOwn(suite.models, variant.model)) throw new Error(`Unknown model. Models: ${Object.keys(suite.models).join(', ')}`)
  if (!Object.hasOwn(suite.wordings, variant.wording)) throw new Error(`Unknown wording. Wordings: ${Object.keys(suite.wordings).join(', ')}`)
  if (variant.model !== suite.baseline.model && variant.wording !== suite.baseline.wording)
    throw new Error('Change one thing at a time: another model or another wording, not both.')

  const trial = await change(s, async state => {
    const made = (v: Variant) => {
      const conditions = conditionsOf(suite, one, v)
      return state.trials.filter(t => t.caseId === one.id && t.conditions === conditions)
    }
    const name = variantName(suite, variant)
    if (name !== 'baseline') {
      const done = made(suite.baseline).filter(t => t.state !== 'open').length
      if (done < suite.repeats)
        throw new Error(`Finish the baseline first: ${done} of ${suite.repeats} trials are handed in. Without it nobody can tell a difference from chance.`)
    }
    if (made(variant).length >= suite.repeats)
      throw new Error(`The suite plans ${suite.repeats} trials for ${one.id}, ${name}, and all ${suite.repeats} trials were started.`)
    // Trials left over from other conditions were paid for as well.
    const committed = state.trials.reduce((sum, t) => sum + (t.credits ?? suite.cases.find(c => c.id === t.caseId)?.maxCredits ?? 0), 0)
    if (committed + one.maxCredits > suite.maxCredits)
      throw new Error(`${committed} of ${suite.maxCredits} credits are used or set aside. A new trial may need ${one.maxCredits} more.`)

    const id = randomBytes(6).toString('hex')
    const folder = join(s.home, '.assethub', 'bench', id)
    await mkdir(join(folder, '.assethub'), {recursive: true, mode: 0o700})
    for (const sub of ['inputs', 'output']) await mkdir(join(folder, sub))
    for (const input of one.inputs) await copyFile(resolve(s.dir, input.file), join(folder, 'inputs', basename(input.file)))
    const file: TrialFile = {trial: id, workspaceId: one.rights.workspaceId, maxCredits: one.maxCredits, prices: suite.prices, spent: [], closed: false}
    await writeAtomic(trialFile(folder), `${JSON.stringify(file, null, 2)}\n`)
    if (suite.repeatability) {
      const {agentId, revision} = one.agent
      const config = {
        version: 1, agentId, revision, client: suite.models[variant.model]!.client, model: suite.models[variant.model]!.model,
        steps: suite.repeatability.steps, inputs: one.inputs.map(i => i.sha256),
        allowSubstitution: false,
      }
      await writeFile(join(folder, 'config.json'), JSON.stringify(config, null, 2) + '\n', {mode: 0o600})
    }
    await writeFile(join(folder, 'PROMPT.md'), promptFor(suite, one, variant, id, folder))
    const added: Trial = {id, caseId: one.id, variant, conditions: conditionsOf(suite, one, variant), folder, startedAt: new Date().toISOString(), state: 'open'}
    state.trials.push(added)
    return added
  })
  const {client, model} = suite.models[variant.model]!
  const prompt = join(trial.folder, 'PROMPT.md')
  s.out(
    [
      `Trial ${trial.id}: ${one.id}, ${variantName(suite, variant)}. No agent was started and nothing was spent.`,
      `Open a new ${client} session with model ${model} in ${trial.folder} and give it ${prompt}.`,
    ],
    {trial: trial.id, folder: trial.folder, prompt, client, model},
  )
}

const readMeasures = async (path: string, checks: Measure[]): Promise<Record<string, number>> => {
  const value = JSON.parse(await readFile(path, 'utf8')) as unknown
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('--measures must be a JSON object of numbers')
  for (const [id, number] of Object.entries(value)) {
    if (!checks.some(c => c.id === id)) throw new Error(`"${id}" is not a check of this case. Checks: ${checks.map(c => c.id).join(', ')}`)
    if (typeof number !== 'number' || !Number.isFinite(number)) throw new Error(`"${id}" must be a number. Leave out what was not measured.`)
  }
  return value as Record<string, number>
}

const submit = async (s: Session, id: string | undefined) => {
  const {flags} = s
  const failed = hasFlag(flags, 'failed')
  if (failed === hasFlag(flags, 'measures')) throw new Error('Give either --measures <json> or --failed')
  const note = failed ? requireFlag(flags, 'note') : getFlag(flags, 'note')
  const runId = getFlag(flags, 'run')?.toLowerCase()
  if (runId && !UUID_PATTERN.test(runId)) throw new Error('--run must be a run id')
  const trial = await change(s, async state => {
    const found = findTrial(state, id)
    if (found.state !== 'open') throw new Error(`Trial ${found.id} was already handed in.`)
    const one = s.suite.cases.find(c => c.id === found.caseId)
    if (!one) throw new Error(`Case ${found.caseId} is no longer in the suite.`)
    if (runId && state.trials.some(t => t.runId === runId)) throw new Error(`Run ${runId} already belongs to another trial.`)
    const measures = failed ? undefined : await readMeasures(resolve(s.cwd, requireFlag(flags, 'measures')), one.acceptance)
    // Close the budget under its own lock, so no call slips in while it is counted.
    const credits = await withLock(join(found.folder, '.assethub'), async () => {
      const file = parseTrial(await readFile(trialFile(found.folder), 'utf8'), found.folder)
      await writeAtomic(trialFile(found.folder), `${JSON.stringify({...file, closed: true}, null, 2)}\n`)
      return spentBy(file)
    })
    return Object.assign(found, {state: failed ? 'failed' : 'submitted', credits, ...(measures && {measures}), ...(runId && {runId}), ...(note && {note})})
  })
  s.out([`Trial ${trial.id} handed in: ${trial.state}, ${trial.credits} credits of its budget used.`], trial)
}

const compare = async (s: Session, id: string | undefined) => {
  const against = requireFlag(s.flags, 'against')
  const winner = requireFlag(s.flags, 'winner')
  if (!['trial', 'other', 'tie'].includes(winner)) throw new Error('--winner must be trial, other or tie')
  const judge = requireFlag(s.flags, 'judge')
  const note = requireFlag(s.flags, 'note')
  const added = await change(s, async state => {
    const trial = findTrial(state, id)
    const other = against === 'reference' ? undefined : findTrial(state, against)
    for (const one of [trial, other]) if (one && one.state !== 'submitted') throw new Error(`Trial ${one.id} is not handed in with a result.`)
    if (other && (other.id === trial.id || other.caseId !== trial.caseId)) throw new Error('Compare two different trials of the same case.')
    if (!other && !s.suite.cases.find(c => c.id === trial.caseId)?.reference) throw new Error('This case has no reference.')
    const comparison: Comparison = {trial: trial.id, against, winner: winner as Comparison['winner'], judge, note}
    state.comparisons.push(comparison)
    return comparison
  })
  s.out([`Noted: ${added.trial} against ${added.against}: ${added.winner}.`], added)
}

/** Trials whose followed run a person approved on the web. This CLI cannot approve. */
const acceptedTrials = async (s: Session, state: State): Promise<Set<string>> => {
  const accepted = new Set<string>()
  const followed = state.trials.filter(t => t.runId && t.state === 'submitted')
  if (followed.length === 0) return accepted
  const auth = await resolveAuth(s.flags)
  for (const trial of followed) {
    const one = s.suite.cases.find(c => c.id === trial.caseId)
    if (!one) continue
    const {agent, rights} = one
    const run = await api<RunDetail>({...auth, workspaceId: rights.workspaceId}, 'GET', `${agentRunsPath}/${trial.runId}`)
    const reviews = run.steps.filter(step => step.mode === 'review')
    if (
      run.id === trial.runId && run.projectId === agent.projectId && run.private === agent.private &&
      run.title === trialTitle(trial.id) && run.agentId === agent.agentId && run.revision === agent.revision &&
      run.status === 'completed' && reviews.length > 0 && reviews.every(step => step.state === 'done')
    )
      accepted.add(trial.id)
  }
  return accepted
}

const report = async (s: Session) => {
  const state = await readState(s)
  const offline = hasFlag(s.flags, 'offline')
  const upload = hasFlag(s.flags, 'upload')
  if (upload && s.flags.upload !== 'true') throw new Error('Use --upload once without a value, or omit it to keep the report local.')
  if (upload && offline) throw new Error('Choose either --offline or --upload.')
  const first = s.suite.cases[0]!
  const workspaceId = first.rights.workspaceId
  if (upload && (Array.isArray(s.flags.workspace) || requireFlag(s.flags, 'workspace') !== workspaceId))
    throw new Error('--workspace must match the benchmark workspace.')

  // Validate the target and evidence before any review lookup or upload.
  const evidence = upload ? uploadBaseline(s.suite, state) : state
  if (upload) scorecard(s.suite, evidence)
  const auth = upload ? await resolveAuth(s.flags) : undefined
  if (auth && !isPersonalProfile(auth) && !(await personalAccount(auth)))
    throw new Error('Use a personal AssetHub login for private benchmark uploads.')
  const accepted = offline ? undefined : await acceptedTrials(s, evidence)
  let receipt: string | undefined
  if (auth || hasFlag(s.flags, 'scorecard')) {
    const data = scorecard(s.suite, evidence, accepted)
    if (hasFlag(s.flags, 'scorecard')) {
      const path = resolve(s.cwd, requireFlag(s.flags, 'scorecard'))
      await writeFile(path, JSON.stringify(data, null, 2) + '\n', {flag: 'wx', mode: 0o600})
    }
    if (auth) {
      const ids = evidence.trials.map(t => t.id).sort()
      const result = await api<{receipt: string}>({...auth, workspaceId}, 'POST', '/production/agents/benchmarks', {
        workspaceId, projectId: first.agent.projectId, private: first.agent.private, report: data,
        trialsSha256: createHash('sha256').update(JSON.stringify(ids)).digest('hex'),
      })
      if (typeof result?.receipt !== 'string' || !/^[a-f0-9]{64}$/.test(result.receipt))
        throw new Error('Upload not confirmed. Retry report --upload with the same suite and workspace, without --scorecard.')
      receipt = result.receipt
    }
  }
  const cases = s.suite.cases.map(one => reportCase(s.suite, one, state, accepted))
  s.out(
    [
      ...(receipt ? [`Saved to Agent Builder. Receipt ${receipt}`] : []),
      ...cases.flatMap(reportLines),
      'Passing the checks is not acceptance. Ranges come from few trials: read them as hints, and look at the results.',
    ],
    {suite: s.suite.id, cases, ...(receipt && {receipt})},
  )
}

export const runBenchCommand = async (argv: string[], deps: BenchDeps = {}): Promise<number> => {
  const write = deps.write ?? (text => void process.stdout.write(text))
  // Boolean switches never take the next word as their value.
  const {positionals, flags} = parseArgs(argv.map(arg => (['--json', '--failed', '--offline', '--upload'].includes(arg) ? `${arg}=true` : arg)))
  const [action, path, trial, ...extra] = positionals
  if (!action || !Object.hasOwn(OPTIONS, action) || !path) {
    write(`${USAGE}\n`)
    return action ? 1 : 0
  }
  const unknown = Object.keys(flags).find(flag => ![...SHARED, ...OPTIONS[action]!].includes(flag))
  if (unknown) throw new Error(`Unknown option --${unknown}\n${USAGE}`)
  const takesTrial = action === 'submit' || action === 'compare'
  if (extra.length || (trial !== undefined && !takesTrial)) throw new Error(`Unexpected "${extra[0] ?? trial}"\n${USAGE}`)
  const cwd = deps.cwd ?? process.cwd()
  const file = resolve(cwd, path)
  const s: Session = {
    ...(await loadSuite(file)),
    path: file,
    dir: dirname(file),
    flags,
    cwd,
    home: deps.home ?? homedir(),
    out: (human, data) => write(hasFlag(flags, 'json') ? `${JSON.stringify(data, null, 2)}\n` : `${human.join('\n')}\n`),
  }
  if (action === 'check') await check(s)
  else if (action === 'start') await start(s)
  else if (action === 'submit') await submit(s, trial)
  else if (action === 'compare') await compare(s, trial)
  else await report(s)
  return 0
}
