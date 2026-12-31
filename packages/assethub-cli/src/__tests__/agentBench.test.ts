/**
 * `assethub agent bench …`: repeat one saved agent under fixed conditions and
 * compare. Every test works in a temporary folder; nothing is generated.
 */
import {createHash} from 'node:crypto'
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {runBenchCommand} from '../agentBench/command.js'
import {guardTrialSpend} from '../agentBench/spend.js'
import {parseSuite} from '../agentBench/suite.js'
import {usage} from '../cli/usage.js'

const AGENT = '22222222-2222-4222-8222-222222222222'
const PROJECT = '33333333-3333-4333-8333-333333333333'
const WORKSPACE = '44444444-4444-4444-8444-444444444444'
const RUN = '11111111-1111-4111-8111-111111111111'
const sha = (value: string) => createHash('sha256').update(value).digest('hex')

let root: string
let out: string
let suite: any

const file = () => join(root, 'suite/suite.json')
const save = () => writeFile(file(), JSON.stringify(suite))
const bench = async (...argv: string[]) => {
  out = ''
  return runBenchCommand(argv, {cwd: root, home: join(root, 'home'), write: text => void (out += text)})
}
const start = async (...extra: string[]) => {
  await bench('start', file(), '--case', 'sword', '--json', ...extra)
  return JSON.parse(out) as {trial: string; folder: string; prompt: string}
}
const submit = async (trial: string, polygons: number, ...extra: string[]) => {
  await writeFile(join(root, 'm.json'), JSON.stringify({polygons, gap: 1}))
  return bench('submit', file(), trial, '--measures', join(root, 'm.json'), ...extra)
}
const report = async (...extra: string[]) => {
  await bench('report', file(), '--json', ...extra)
  return JSON.parse(out).cases[0]
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'agent-bench-'))
  await mkdir(join(root, 'suite'), {recursive: true})
  await writeFile(join(root, 'suite/front.png'), 'front')
  await writeFile(join(root, 'suite/accepted.glb'), 'accepted')
  suite = {
    version: 1,
    id: 'golden',
    maxCredits: 2000,
    repeats: 3,
    prices: {'image generate': 9, 'mesh generate': 165},
    baseline: {model: 'opus', wording: 'plain'},
    models: {opus: {client: 'claude', model: 'claude-opus-5-6'}, astra: {client: 'codex', model: 'gpt-6-astra'}},
    wordings: {plain: 'Make this asset by following the saved agent.', strict: 'Follow every step in order.'},
    cases: [
      {
        id: 'sword',
        kind: 'weapon',
        agent: {agentId: AGENT, projectId: PROJECT, revision: 4, private: true},
        inputs: [{file: 'front.png', sha256: sha('front')}],
        reference: 'accepted.glb',
        maxCredits: 200,
        rights: {owner: 'AssetHub', workspaceId: WORKSPACE, uses: ['benchmark', 'send-to-models'], confirmedBy: 'Reviewer', confirmedOn: '2026-12-25'},
        acceptance: [
          {id: 'polygons', label: 'Triangles', max: 5000},
          {id: 'gap', label: 'Largest gap (mm)', max: 2},
        ],
      },
    ],
  }
  await save()
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(root, {recursive: true, force: true})
})

describe('the suite file', () => {
  it('states the trials and the most it can spend', async () => {
    expect(await bench('check', file())).toBe(0)
    // 3 baseline + 3 for the other model + 3 for the other wording, 200 each.
    expect(out).toMatch(/9 trials[\s\S]*1,?800 of 2,?000 credits/)
  })

  it.each([
    ['nobody confirmed the rights', (s: any) => (s.cases[0].rights.confirmedBy = ''), /rights\.confirmedBy/],
    ['the art may not be used for a benchmark', (s: any) => (s.cases[0].rights.uses = ['send-to-models']), /does not allow "benchmark"/],
    ['the art may not go to a model provider', (s: any) => (s.cases[0].rights.uses = ['benchmark']), /does not allow "send-to-models"/],
    ['all trials together could pass the limit', (s: any) => (s.maxCredits = 1799), /1,?800 credits, over the suite limit/],
    ['an input changed', (s: any) => (s.cases[0].inputs[0].sha256 = sha('other')), /front\.png changed/],
    ['there is nothing to pass', (s: any) => (s.cases[0].acceptance = []), /acceptance/],
    ['a check has no limit', (s: any) => delete s.cases[0].acceptance[0].max, /polygons.*min or max/],
    ['the accepted version is among the inputs', (s: any) => (s.cases[0].reference = 'front.png'), /reference.*input/],
    ['the baseline is too small to show variation', (s: any) => (s.repeats = 2), /repeats/],
    ['two inputs would overwrite each other', (s: any) => s.cases[0].inputs.push({file: 'side/front.png', sha256: sha('side')}), /own name/],
    ['two models are the same', (s: any) => (s.models.astra = {...s.models.opus}), /nothing to compare/],
    ['an id could leave the folder', (s: any) => (s.id = '../x'), /id/],
    ['the baseline names no model', (s: any) => (s.baseline.model = 'constructor'), /baseline\.model/],
  ])('is refused when %s', async (_name, change, message) => {
    change(suite)
    await save()
    await expect(bench('check', file())).rejects.toThrow(message)
    await expect(bench('start', file(), '--case', 'sword')).rejects.toThrow(message)
  })

  it('ships an example that has the right shape and still needs a person', async () => {
    const example = JSON.parse(await readFile(fileURLToPath(new URL('../../skills/agent-builder-bench/references/suite.example.json', import.meta.url)), 'utf8'))
    expect(() => parseSuite(example)).toThrow(/confirmedBy/)
    for (const one of example.cases) one.rights.confirmedBy = 'Someone'
    expect(parseSuite(example).cases.map(c => c.kind)).toEqual(['character', 'weapon', 'prop'])
  })
})

describe('a trial', () => {
  it('gives a fresh agent the inputs and the task, never the accepted version', async () => {
    const {folder, prompt, trial} = await start()
    expect(await readdir(join(folder, 'inputs'))).toEqual(['front.png'])
    const text = await readFile(prompt, 'utf8')
    expect(text).toContain(`assethub agent run ${AGENT} --project ${PROJECT} --private --revision 4 --workspace ${WORKSPACE} --client claude`)
    expect(text).toContain('Make this asset by following the saved agent.')
    expect(text).toMatch(/Triangles: at most 5000/)
    expect(text).toMatch(/200 credits/)
    const everything = text + (await readFile(join(folder, '.assethub/bench-trial.json'), 'utf8'))
    expect(everything).not.toContain('accepted')
    // The folder must not tell the agent which variant it is.
    expect(folder).not.toMatch(/opus|plain|sword/)
    expect(trial).toMatch(/^[0-9a-f]{12}$/)
  })

  it('compares models and wordings only after the baseline spread is known', async () => {
    await expect(start('--model', 'astra')).rejects.toThrow(/baseline first.*0 of 3/)
    for (const n of [1, 2, 3]) await submit((await start()).trial, 4000 + n)
    await expect(start()).rejects.toThrow(/all 3 trials/)
    expect(await readFile((await start('--model', 'astra')).prompt, 'utf8')).toContain('--client codex')
    await expect(start('--model', 'astra', '--wording', 'strict')).rejects.toThrow(/one thing at a time/)
  })

  it('never hands out more trials than planned when several start at once', async () => {
    const begun = await Promise.allSettled(
      Array.from({length: 5}, () =>
        runBenchCommand(['start', file(), '--case', 'sword'], {cwd: root, home: join(root, 'home'), write: () => {}}),
      ),
    )
    expect(begun.filter(b => b.status === 'fulfilled')).toHaveLength(3)
  })
})

describe('the spending limit', () => {
  const pay = (folder: string, words: string[], flags = {}) => guardTrialSpend(words, flags, folder)

  it('stops the call that would pass it, and counts a repeated operation once', async () => {
    const {folder} = await start()
    const mesh = {'operation-id': 'a'}
    await pay(folder, ['mesh', 'generate'], mesh)
    await pay(join(folder, 'inputs'), ['mesh', 'generate'], mesh)
    await expect(pay(folder, ['mesh', 'generate'], {'operation-id': 'b'})).rejects.toThrow(/165 of 200 credits.*165 more/)
    await pay(folder, ['image', 'generate'])
    await pay(folder, ['image', 'generate'])
    await pay(folder, ['image', 'generate'])
    await expect(pay(folder, ['image', 'generate'])).rejects.toThrow(/192 of 200/)
  })

  it('refuses the same operation id for a different command', async () => {
    const {folder} = await start()
    await pay(folder, ['image', 'generate'], {'operation-id': 'a'})
    await expect(pay(folder, ['mesh', 'generate'], {'operation-id': 'a'})).rejects.toThrow(/already used/)
  })

  it('holds when calls run at the same time', async () => {
    const {folder} = await start()
    const calls = await Promise.allSettled(Array.from({length: 30}, () => pay(folder, ['image', 'generate'])))
    expect(calls.filter(c => c.status === 'fulfilled')).toHaveLength(22)
  })

  it('refuses commands without an approved price, and leaves free ones and other folders alone', async () => {
    const {folder} = await start()
    await expect(pay(folder, ['composer', 'run'])).rejects.toThrow(/no approved price/)
    await expect(pay(folder, ['mcp'])).rejects.toThrow(/no approved price/)
    await expect(pay(folder, ['api', 'POST'])).rejects.toThrow(/no approved price/)
    await expect(pay(folder, ['models', 'compare'])).rejects.toThrow(/no approved price/)
    await expect(pay(folder, ['skills', 'run'])).rejects.toThrow(/no approved price/)
    await pay(folder, ['mesh', 'download'])
    await pay(folder, ['agent', 'step'])
    await pay(folder, ['runs', 'watch'])
    await pay(root, ['composer', 'run'])
  })

  it('rejects production batches before reserving even when priced', async () => {
    suite.prices['production batch'] = 100
    await save()
    const {folder} = await start()
    await expect(pay(folder, ['production', 'batch', 'a.png', 'b.png'], {repeat: '3', yes: true})).rejects.toThrow(/multiple paid/)
    await pay(folder, ['mesh', 'generate'])
  })

  it('counts every result of a batch, from a flag or a file', async () => {
    const {folder} = await start()
    await writeFile(join(root, 'in.json'), JSON.stringify({prompt: 'x', batchSize: 20}))
    await pay(folder, ['image', 'generate'], {'input-json': `@${join(root, 'in.json')}`})
    await expect(pay(folder, ['image', 'generate'], {'batch-size': '3'})).rejects.toThrow(/180 of 200 credits.*27 more/)
    await expect(pay(folder, ['image', 'generate'], {'input-json': '@-'})).rejects.toThrow(/@file/)
    await expect(pay(folder, ['mesh', 'generate'], {node: 'shape:1'})).rejects.toThrow(/one result at a time/)
  })

  it('charges a repeated operation id again where the server would run it again', async () => {
    suite.prices['rig create'] = 150
    await save()
    const {folder} = await start()
    await pay(folder, ['rig', 'create'], {'operation-id': 'a'})
    await expect(pay(folder, ['rig', 'create'], {'operation-id': 'a'})).rejects.toThrow(/150 of 200/)
  })

  it('keeps the art in the approved workspace', async () => {
    const {folder} = await start()
    expect(await pay(folder, ['files', 'upload'])).toBe(WORKSPACE)
    expect(await pay(folder, ['image', 'generate'])).toBe(WORKSPACE)
    expect(await pay(root, ['files', 'upload'])).toBeUndefined()
    await expect(pay(folder, ['files', 'upload'], {workspace: PROJECT})).rejects.toThrow(/another one/)
  })

  it('refuses paid calls after the trial was handed in, or when its file is damaged', async () => {
    const {folder, trial} = await start()
    await submit(trial, 4000)
    await expect(pay(folder, ['image', 'generate'])).rejects.toThrow(/handed in/)
    await writeFile(join(folder, '.assethub/bench-trial.json'), '{')
    await expect(pay(folder, ['image', 'generate'])).rejects.toThrow(/bench-trial\.json/)
  })
})

describe('the report', () => {
  const baseline = async (...values: number[]) => {
    for (const value of values) await submit((await start()).trial, value)
  }

  it('counts failures against the agent and a missing measure as unknown', async () => {
    await submit((await start()).trial, 4000)
    await bench('submit', file(), (await start()).trial, '--failed', '--note', 'Blender crashed')
    const third = (await start()).trial
    await writeFile(join(root, 'm.json'), JSON.stringify({polygons: 4100}))
    await bench('submit', file(), third, '--measures', join(root, 'm.json'))
    const {variants} = await report()
    expect(variants[0]).toMatchObject({variant: 'baseline', pass: 1, fail: 0, failed: 1, unknown: 1, open: 0})
  })

  it('calls a difference clear only when it leaves the baseline spread', async () => {
    await baseline(4000, 4200, 4400)
    for (const value of [4300, 4350, 4500]) await submit((await start('--model', 'astra')).trial, value)
    for (const value of [3000, 3100, 3200]) await submit((await start('--wording', 'strict')).trial, value)
    const {variants} = await report()
    const polygons = (name: string) => variants.find((v: any) => v.variant === name).checks.find((c: any) => c.id === 'polygons')
    expect(polygons('baseline')).toMatchObject({n: 3, min: 4000, max: 4400, mean: 4200})
    expect(polygons('model astra').versusBaseline).toBe('within the baseline spread')
    expect(polygons('wording strict').versusBaseline).toBe('lower')
  })

  it('does not judge a variant with fewer than three results', async () => {
    await baseline(4000, 4200, 4400)
    await submit((await start('--model', 'astra')).trial, 100)
    expect((await report()).variants[1].checks[0].versusBaseline).toBe('too few trials')
  })

  it('leaves out trials made before the conditions changed', async () => {
    await baseline(4000)
    suite.cases[0].agent.revision = 5
    await save()
    const result = await report()
    expect(result.outdated).toBe(1)
    expect(result.variants[0]).toMatchObject({pass: 0})
  })

  it('keeps the results when only the confirmation of the rights is updated', async () => {
    await baseline(4000)
    suite.cases[0].rights.confirmedOn = '2026-12-26'
    await save()
    expect(await report()).toMatchObject({outdated: 0})
  })

  it('takes a person’s acceptance from the web approval only', async () => {
    let steps = [{mode: 'review', state: 'waiting'}]
    let revision = 4
    let title = ''
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({success: true, data: {id: RUN, title, agentId: AGENT, revision, status: 'completed', steps}}), {status: 200}),
    ))
    const auth = ['--api-key', 'ah_pat_secretsecret', '--base-url', 'https://api.test', '--workspace', WORKSPACE]
    const {trial} = await start()
    title = `Benchmark ${trial}`
    await submit(trial, 4000, '--run', RUN)
    expect((await report(...auth)).variants[0].accepted).toBe(0)
    steps = [{mode: 'review', state: 'done'}]
    expect((await report(...auth)).variants[0].accepted).toBe(1)
    // An approved run of other work is not this trial.
    title = 'Delivery'
    expect((await report(...auth)).variants[0].accepted).toBe(0)
    title = `Benchmark ${trial}`
    revision = 3
    expect((await report(...auth)).variants[0].accepted).toBe(0)
    expect((await report('--offline')).variants[0].accepted).toBeNull()
    await expect(bench('submit', file(), 'x', '--accepted')).rejects.toThrow(/Unknown option --accepted/)
  })

  it('does not count one followed run for two trials', async () => {
    await submit((await start()).trial, 4000, '--run', RUN)
    await expect(submit((await start()).trial, 4000, '--run', RUN)).rejects.toThrow(/already belongs/)
  })

  it('records pairwise judgements beside the checks', async () => {
    const {trial} = await start()
    await expect(bench('compare', file(), trial, '--against', 'reference', '--winner', 'tie', '--judge', 'x', '--note', 'y')).rejects.toThrow(/not handed in/)
    await submit(trial, 4000)
    await bench('compare', file(), trial, '--against', 'reference', '--winner', 'other', '--judge', 'opus', '--note', 'Guard is thinner')
    expect((await report()).comparisons).toEqual([expect.objectContaining({trial, against: 'reference', winner: 'other', judge: 'opus'})])
  })
})

it('is documented where the command is found', async () => {
  for (const word of ['check', 'start', 'submit', 'compare', 'report']) expect(usage).toContain(`assethub agent bench ${word} `)
})
