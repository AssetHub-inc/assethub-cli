/**
 * `assethub agent …`: a coding agent reports a saved Agent Builder agent's run.
 * No network: a fake fetch plays the server and records what was sent.
 */
import {spawnSync} from 'node:child_process'
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {runAgentCommand} from '../agentRun/command.js'
import {usage} from '../cli/usage.js'

const RUN = '11111111-1111-4111-8111-111111111111'
const AGENT = '22222222-2222-4222-8222-222222222222'
const PROJECT = '33333333-3333-4333-8333-333333333333'
const WORKSPACE = '44444444-4444-4444-8444-444444444444'
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('picture')])

type Sent = {method: string; path: string; body: any; headers: Record<string, string>}
type Step = {id: string; title: string; instruction: string; mode: 'agent' | 'review' | 'skip'; detail: object; state: string; attempt: number; note: string}

let root: string
let cwd: string
let home: string
let sent: Sent[]
let out: string
let err: string
let clock: number
let steps: Step[]
let events: {seq: number; kind: string; stepId: string | null; note: string}[]
let status: string
let seq: number
/** Returns a Response to override the fake server, or throws for a dead network. */
let override: (request: Sent) => Response | undefined

const step = (id: string, mode: Step['mode'] = 'agent', state = 'pending'): Step => ({
  id,
  title: `Title ${id}`,
  instruction: `Instruction for ${id}`,
  mode,
  detail: id === 'shape' ? {check: {name: 'Silhouette', detail: 'Matches the picture'}, method: {description: 'Blockout', steps: ['Start rough'], revision: 1}} : {},
  state,
  attempt: 0,
  note: '',
})

const ok = (data: unknown, code = 200) =>
  new Response(JSON.stringify({success: true, data}), {status: code, headers: {'content-type': 'application/json'}})
const refuse = (code: string, httpStatus = 409, details?: object) =>
  new Response(JSON.stringify({success: false, error: {code, message: `Refused: ${code}`, ...(details && {details})}}), {status: httpStatus})

const detail = () => ({
  id: RUN, agentId: AGENT, agentName: 'Axe maker', revision: 3, title: 'Run A', client: 'claude',
  status, seq, projectId: PROJECT, private: false, note: '', steps, events,
})

const server = (request: Sent): Response => {
  const forced = override(request)
  if (forced) return forced
  const {method, path} = request
  if (method === 'POST' && path === '/production/agents/runs')
    return ok({id: RUN, replay: false, url: `https://api.test/production-agents?run=${RUN}`}, 201)
  if (method === 'GET' && path.startsWith(`/production/agents/runs/${RUN}`)) return ok(detail())
  if (path === `/production/agents/runs/${RUN}/media`) return ok({sha256: 'a'.repeat(64), type: 'image/png', size: PNG.length}, 201)
  if (path === `/production/agents/runs/${RUN}/events`) {
    const found = steps.find(s => s.id === request.body.stepId)
    if (found && request.body.kind !== 'note')
      found.state = request.body.kind === 'done' && found.mode === 'review' ? 'waiting' : request.body.kind
    seq += 1
    if (steps.some(s => s.state === 'waiting')) status = 'waiting'
    else if (['completed', 'cancelled'].includes(request.body.kind)) status = request.body.kind
    else status = 'running'
    return ok({seq, status, replay: false})
  }
  if (path.startsWith('/production/agents/workspace'))
    return ok({revision: 1, summary: {}, data: {[AGENT]: {card: {name: 'Axe maker', revision: 3}}}})
  throw Error(`unexpected ${method} ${path}`)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'agent-run-'))
  cwd = join(root, 'work')
  home = join(root, 'home')
  await mkdir(cwd, {recursive: true})
  await mkdir(home, {recursive: true})
  sent = []
  clock = Date.parse('2026-12-24T00:00:00Z')
  steps = [step('shape'), step('check', 'review'), step('export')]
  events = []
  status = 'running'
  seq = 0
  override = () => undefined
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    const parsed = new URL(url)
    const request = {method: init.method!, path: parsed.pathname.replace('/api/v2', '') + parsed.search, body, headers}
    sent.push(request)
    return server(request)
  }))
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(root, {recursive: true, force: true})
})

const agent = (argv: string[], options: {cwd?: string; env?: NodeJS.ProcessEnv} = {}) => {
  out = ''
  err = ''
  return runAgentCommand([...argv, '--api-key', 'ah_pat_secretsecret', '--base-url', 'https://api.test', '--workspace', WORKSPACE], {
    cwd: options.cwd ?? cwd,
    home,
    env: options.env ?? {CLAUDECODE: '1'},
    write: text => void (out += text),
    writeErr: text => void (err += text),
    now: () => clock,
    sleep: async ms => void (clock += ms),
  })
}
const start = (...extra: string[]) => agent(['run', AGENT, '--project', PROJECT, '--title', 'Run A', ...extra])
const runDir = () => join(cwd, '.assethub/runs', RUN)
const outbox = async () =>
  (await readFile(join(runDir(), 'outbox.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line))
const eventPosts = () => sent.filter(r => r.method === 'POST' && r.path.endsWith('/events'))
const offline = (request: Sent) => {
  if (request.method === 'POST') throw new TypeError('fetch failed')
  return undefined
}

describe('agent list', () => {
  it('lists the saved agents of a project', async () => {
    expect(await agent(['list', '--project', PROJECT, '--private'])).toBe(0)
    expect(sent[0]!.path).toContain(`op=read&area=agents&projectId=${PROJECT}&visibility=private`)
    expect(out).toContain('Axe maker')
    expect(out).toContain(AGENT)
  })
})

describe('agent run', () => {
  it('starts a run, says who sees it and writes the local files', async () => {
    await writeFile(join(cwd, 'ref.png'), PNG)
    expect(await start('--input', 'ref.png', '--revision', '2')).toBe(0)
    expect(sent[0]!.body).toMatchObject({agentId: AGENT, projectId: PROJECT, visibility: 'organization', title: 'Run A', client: 'claude', revision: 2})
    expect(sent[0]!.body.operationId).toMatch(/^[0-9a-f-]{36}$/)
    expect(JSON.stringify(sent[0]!.body)).not.toContain('ref.png')
    expect(err).toMatch(/visible to everyone in the workspace/i)
    expect(out).toContain(`https://api.test/production-agents?run=${RUN}`)
    expect(out).toContain('Instruction for shape')
    expect(out).toContain(`agent step ${RUN} shape start`)
    const runJson = await readFile(join(runDir(), 'run.json'), 'utf8')
    expect(JSON.parse(runJson)).toMatchObject({runId: RUN, revision: 3, status: 'running', inputs: [join(cwd, 'ref.png')]})
    expect(runJson).not.toContain('secretsecret')
    expect(runJson).not.toMatch(/apiKey|authorization|Bearer/i)
    const brief = await readFile(join(runDir(), 'brief.md'), 'utf8')
    for (const text of ['Instruction for shape', 'Instruction for export', 'Silhouette', 'Start rough', join(cwd, 'ref.png')])
      expect(brief).toContain(text)
  })

  it('detects Codex, prints JSON and says when only the person can see it', async () => {
    expect(await agent(['run', AGENT, '--project', PROJECT, '--title', 'Run A', '--private', '--json'], {env: {CODEX_THREAD_ID: 't1'}})).toBe(0)
    expect(sent[0]!.body).toMatchObject({client: 'codex', visibility: 'private', clientSessionId: 't1'})
    expect(err).toMatch(/only to you/i)
    expect(JSON.parse(out)).toMatchObject({runId: RUN, firstStep: {id: 'shape'}})
  })

  it('resumes the accepted start without another POST when fetching details fails', async () => {
    override = request => {
      if (request.method === 'GET') throw new TypeError('fetch failed')
      return undefined
    }
    expect(await start()).toBe(1)
    override = () => undefined
    expect(await start()).toBe(0)
    expect(sent.filter(r => r.method === 'POST')).toHaveLength(1)
    expect(await readFile(join(runDir(), 'brief.md'), 'utf8')).toContain('Axe maker')
    expect((await readdir(join(cwd, '.assethub/runs'))).filter(n => n.startsWith('start-'))).toEqual([])
  })

  it('reuses the operation id when the start did not arrive', async () => {
    override = offline
    expect(await start()).toBe(1)
    override = () => undefined
    expect(await start()).toBe(0)
    const posts = sent.filter(r => r.method === 'POST')
    expect(posts[1]!.body.operationId).toBe(posts[0]!.body.operationId)
    expect((await readdir(join(cwd, '.assethub/runs'))).filter(n => n.startsWith('start-'))).toEqual([])
  })
})

describe('agent step', () => {
  beforeEach(async () => {
    await start()
    sent = []
  })

  it('reports the step and prints the next one', async () => {
    expect(await agent(['step', RUN, 'shape', 'start'])).toBe(0)
    expect(eventPosts()[0]!.body).toMatchObject({kind: 'running', stepId: 'shape', note: '', media: []})
    expect(out).toContain('Instruction for shape')
    await writeFile(join(cwd, 'a.png'), PNG)
    expect(await agent(['step', RUN, 'shape', 'done', '--note', 'Blockout made', '--picture', 'a.png'])).toBe(0)
    const media = sent.find(r => r.path.endsWith('/media'))!
    expect(Buffer.from(media.body).equals(PNG)).toBe(true)
    expect(eventPosts()[1]!.body.media).toEqual([{sha256: 'a'.repeat(64), type: 'image/png', size: PNG.length, name: 'a.png'}])
    expect(out).toContain('Title check')
    expect(out).toContain('Instruction for check')
    expect(await outbox()).toEqual([])
  })

  it('tells that a person must approve a handed-in review step', async () => {
    steps[1]!.state = 'running'
    expect(await agent(['step', RUN, 'check', 'done', '--note', 'Ready'])).toBe(0)
    expect(out).toMatch(/person must approve/i)
    expect(out).toContain(`https://api.test/production-agents?run=${RUN}`)
    expect(out).toContain(`agent wait ${RUN}`)
    expect(out).not.toContain('Instruction for export')
  })

  it('needs a note to fail or skip', async () => {
    expect(await agent(['step', RUN, 'shape', 'fail'])).toBe(1)
    expect(await agent(['step', RUN, 'shape', 'skip'])).toBe(1)
    expect(sent).toEqual([])
  })

  it('removes secrets and the home folder from notes and cuts them', async () => {
    await agent(['step', RUN, 'shape', 'done', '--note', `key ah_pat_abcdefghijkl in ${home}/x.blend ${'y'.repeat(1200)}`])
    const {note} = eventPosts()[0]!.body
    expect(note).toContain('key [REDACTED] in ~/x.blend')
    expect(note).not.toContain(home)
    expect(note).toHaveLength(1000)
    expect(note.endsWith('…')).toBe(true)
  })

  it('keeps a report in the outbox when offline and sends it first, in order, with the same id', async () => {
    override = offline
    await writeFile(join(cwd, 'a.png'), PNG)
    expect(await agent(['step', RUN, 'shape', 'start'])).toBe(0)
    expect(err).toMatch(/not sent/i)
    const first = (await outbox())[0]
    expect(first.operationId).toMatch(/^[0-9a-f-]{36}$/)
    expect(await agent(['step', RUN, 'shape', 'done', '--note', 'ok', '--picture', 'a.png'])).toBe(0)
    expect(await outbox()).toHaveLength(2)
    // The original may be gone by the time the report is sent.
    await rm(join(cwd, 'a.png'))
    override = () => undefined
    sent = []
    expect(await agent(['note', RUN, 'export', '--note', 'later'])).toBe(0)
    expect(eventPosts().map(r => r.body.kind)).toEqual(['running', 'done', 'note'])
    expect(eventPosts()[0]!.body.operationId).toBe(first.operationId)
    expect(eventPosts()[1]!.body.media).toHaveLength(1)
    expect(await outbox()).toEqual([])
    expect(await readdir(join(runDir(), 'pictures'))).toEqual([])
  })

  it.each([429, 503])('keeps a report queued after %i', async code => {
    override = request => (request.method === 'POST' ? refuse('BUSY', code) : undefined)
    expect(await agent(['step', RUN, 'shape', 'start'])).toBe(0)
    expect(await outbox()).toHaveLength(1)
  })

  it('does not retry a refused report', async () => {
    override = request => (request.method === 'POST' ? refuse('INVALID_TRANSITION') : undefined)
    expect(await agent(['step', RUN, 'shape', 'done', '--json'])).toBe(1)
    expect(JSON.parse(out).error.code).toBe('INVALID_TRANSITION')
    expect(err).toContain('INVALID_TRANSITION')
    expect(await outbox()).toEqual([])
    expect(eventPosts()).toHaveLength(1)
  })

  it.each([401, 403])('keeps the report when the sign-in is refused (%i)', async code => {
    override = request => (request.method === 'POST' ? refuse('UNAUTHORIZED', code) : undefined)
    expect(await agent(['step', RUN, 'shape', 'start'])).toBe(0)
    expect(err).toContain('not sent yet')
    expect(err).toContain('auth login')
    expect(await outbox()).toHaveLength(1)
  })

  it('takes PNG, JPEG or WebP by their bytes, at most 4 of up to 4 MB', async () => {
    await writeFile(join(cwd, 'fake.png'), 'not a picture')
    await writeFile(join(cwd, 'big.png'), Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024)]))
    await writeFile(join(cwd, 'ok.bin'), PNG)
    const done = (...files: string[]) => agent(['step', RUN, 'shape', 'done', ...files.flatMap(f => ['--picture', f])])
    expect(await done('fake.png')).toBe(1)
    expect(err).toMatch(/PNG, JPEG or WebP/)
    expect(await done('big.png')).toBe(1)
    expect(err).toMatch(/4 MB/)
    expect(await done('ok.bin', 'ok.bin', 'ok.bin', 'ok.bin', 'ok.bin')).toBe(1)
    expect(err).toMatch(/4/)
    expect(sent).toEqual([])
    expect(await done('ok.bin')).toBe(0)
  })

  it('rejects a run id that is not a UUID', async () => {
    expect(await agent(['step', '../../x', 'shape', 'start'])).toBe(1)
    expect(err).toMatch(/run id/i)
    expect(sent).toEqual([])
  })

  it('does not lose a report when two commands run at once', async () => {
    override = offline
    await Promise.all([agent(['note', RUN, 'shape', '--note', 'a']), agent(['note', RUN, 'shape', '--note', 'b'])])
    expect((await outbox()).map(e => e.note).sort()).toEqual(['a', 'b'])
  })
})

describe('agent wait', () => {
  beforeEach(async () => {
    await start()
    steps[0]!.state = 'done'
    steps[1]!.state = 'waiting'
    status = 'waiting'
    seq = 2
    events = [{seq: 2, kind: 'waiting', stepId: 'check', note: ''}]
    sent = []
  })
  const decideAfter = (polls: number, decision: 'approved' | 'changes_requested', note = '') => {
    let count = 0
    override = request => {
      if (request.method === 'GET' && ++count === polls) {
        steps[1]!.state = decision === 'approved' ? 'done' : decision
        status = 'running'
        events = [...events, {seq: ++seq, kind: decision, stepId: 'check', note}]
      }
      return undefined
    }
  }

  it('exits 0 once approved, polling every 5 seconds', async () => {
    decideAfter(3, 'approved')
    const before = clock
    expect(await agent(['wait', RUN])).toBe(0)
    expect(clock - before).toBe(10_000)
    expect(out).toMatch(/approved/i)
  })

  it('exits 3 with the reason when changes are requested', async () => {
    decideAfter(1, 'changes_requested', 'The blade is too short')
    expect(await agent(['wait', RUN])).toBe(3)
    expect(out).toContain('The blade is too short')
  })

  it('exits 2 while still waiting, never longer than 540 seconds', async () => {
    const before = clock
    expect(await agent(['wait', RUN, '--timeout', '9999'])).toBe(2)
    expect(clock - before).toBe(540_000)
    expect(out).toContain(`agent wait ${RUN}`)
  })

  it('does not call an earlier approval the answer while a submission is unsent', async () => {
    steps[1]!.state = 'done'
    events = [{seq: 3, kind: 'approved', stepId: 'check', note: ''}]
    override = offline
    await agent(['step', RUN, 'export', 'start'])
    expect(await agent(['wait', RUN, '--timeout', '10'])).toBe(2)
  })

  it('exits 1 when nothing was handed in', async () => {
    steps[1]!.state = 'running'
    events = []
    expect(await agent(['wait', RUN])).toBe(1)
  })
})

describe('agent resume and finish', () => {
  it('rebuilds the local files in another folder', async () => {
    steps[0]!.state = 'done'
    steps[1]!.state = 'changes_requested'
    events = [{seq: 4, kind: 'changes_requested', stepId: 'check', note: 'Redo the grip'}]
    const other = join(root, 'other')
    await mkdir(other)
    expect(await agent(['resume', RUN], {cwd: other})).toBe(0)
    expect(out).toContain('Redo the grip')
    expect(out).toContain(`agent step ${RUN} check start`)
    expect(out).toContain('Title export')
    const runJson = JSON.parse(await readFile(join(other, '.assethub/runs', RUN, 'run.json'), 'utf8'))
    expect(runJson.url).toContain(`run=${RUN}#account/${WORKSPACE}/${PROJECT}/agents/`)
    expect(await readFile(join(other, '.assethub/runs', RUN, 'brief.md'), 'utf8')).toContain('Instruction for export')
  })

  it('lists the open steps when the run cannot be completed', async () => {
    await start()
    override = request =>
      request.method === 'POST' ? refuse('STEPS_OPEN', 409, {steps: [{id: 'export', title: 'Title export', state: 'pending'}]}) : undefined
    expect(await agent(['finish', RUN, '--note', 'done'])).toBe(1)
    expect(err).toContain('export (pending) Title export')
  })

  it.each([
    [[], 'completed'],
    [['--failed'], 'run_failed'],
    [['--cancel'], 'cancelled'],
  ])('finishes with %j as %s', async (flags, kind) => {
    await start()
    sent = []
    expect(await agent(['finish', RUN, ...flags, '--note', 'bye'])).toBe(0)
    expect(eventPosts()[0]!.body).toEqual({kind, note: 'bye', operationId: expect.any(String)})
  })
})

describe('agent evaluate', () => {
  const rules = [
    {id: 'face', subject: 'Face', must: 'Same face as the drawing', avoid: 'A rounder face', standard: true},
    {id: 'hair', subject: 'Hair', must: 'Same hair', avoid: '', standard: true},
  ]
  let evaluations: object[]
  const posts = () => sent.filter(r => r.method === 'POST' && r.path.endsWith('/evaluations'))
  const results = async (rows: unknown, name = 'results.json') => {
    await mkdir(join(cwd, 'eval'), {recursive: true})
    await writeFile(join(cwd, 'eval', name), JSON.stringify(rows))
    return join('eval', name)
  }
  const evaluate = (file: string, by = 'ai', ...extra: string[]) =>
    agent(['evaluate', RUN, 'shape', '--by', by, '--file', file, ...extra])
  const row = (ruleId: string, verdict = 'pass', more: object = {}) => ({ruleId, verdict, reason: `Looked at ${ruleId}`, ...more})

  beforeEach(async () => {
    evaluations = []
    override = request => {
      if (request.method === 'GET' && request.path.startsWith(`/production/agents/runs/${RUN}`))
        return ok({...detail(), rules, evaluations})
      if (request.path.endsWith('/evaluations')) {
        for (const r of request.body.results)
          evaluations.push({...r, round: evaluations.length + 1, stepId: request.body.stepId, attempt: 1, evaluator: request.body.evaluator})
        return ok({seq: ++seq, status, replay: false})
      }
      return undefined
    }
    await start()
    sent = []
  })

  it('writes the look rules into run.json and the brief', async () => {
    expect(JSON.parse(await readFile(join(runDir(), 'run.json'), 'utf8')).rules).toEqual(rules)
    const brief = await readFile(join(runDir(), 'brief.md'), 'utf8')
    expect(brief).toContain('Look rules: the work is judged on these')
    for (const text of ['Face', 'Same face as the drawing', 'A rounder face', 'Hair']) expect(brief).toContain(text)
  })

  it('uploads each picture once, relative to the file, and prints where the rules stand', async () => {
    await mkdir(join(cwd, 'eval'), {recursive: true})
    await writeFile(join(cwd, 'eval/drawing.png'), PNG)
    await writeFile(join(cwd, 'eval/render.png'), Buffer.concat([PNG, Buffer.from('2')]))
    const file = await results([
      row('face', 'fail', {reference: 'drawing.png', picture: 'render.png', region: {x: 0, y: 0, width: 0.5, height: 0.5}, reason: `Too round, see ${home}/a`}),
    ])
    expect(await evaluate(file)).toBe(0)
    expect(sent.filter(r => r.path.endsWith('/media'))).toHaveLength(2)
    expect(posts()[0]!.body).toMatchObject({stepId: 'shape', evaluator: 'ai'})
    expect(posts()[0]!.body.results[0]).toEqual({
      ruleId: 'face',
      verdict: 'fail',
      reason: 'Too round, see ~/a',
      region: {x: 0, y: 0, width: 0.5, height: 0.5},
      reference: {sha256: 'a'.repeat(64), type: 'image/png', size: PNG.length, name: 'drawing.png'},
      picture: {sha256: 'a'.repeat(64), type: 'image/png', size: PNG.length, name: 'render.png'},
    })
    expect(out).toMatch(/Unresolved[\s\S]*face.*Too round/)
    expect(out).toMatch(/Not yet evaluated[\s\S]*hair/)
    expect(await readdir(join(runDir(), 'pictures'))).toEqual([])
    sent = []
    const fixed = await results([
      row('face', 'pass', {fix: 'Narrowed the jaw', reference: 'drawing.png', picture: 'drawing.png'}),
      row('hair', 'pass', {reference: 'drawing.png'}),
    ])
    expect(await evaluate(fixed, 'check')).toBe(0)
    expect(sent.filter(r => r.path.endsWith('/media'))).toHaveLength(1)
    expect(posts()[0]!.body.results[0].fix).toBe('Narrowed the jaw')
    expect(out).toMatch(/Passed[\s\S]*face[\s\S]*hair/)
    expect(out).not.toContain('Unresolved')
  })

  it.each([
    [[row('face'), row('face')], /face.*twice/i],
    [[row('face', 'pass', {reason: ' '})], /reason/],
    [[row('face', 'maybe')], /verdict/],
    [[row('face', 'pass', {region: {x: 0.8, y: 0, width: 0.5, height: 0.5}})], /region/],
    [[row('nose')], /unknown rule.*nose.*face, hair/i],
    [[row('face', 'pass', {picture: 'missing.png'})], /missing\.png/],
    [[row('face', 'pass', {picure: 'x.png'})], /picure/],
    [[], /1 to 40/],
    [{}, /array/],
  ])('refuses %j before anything is sent', async (rows, message) => {
    expect(await evaluate(await results(rows))).toBe(1)
    expect(err).toMatch(message)
    expect(sent).toEqual([])
  })

  it('has no way to give the verdict of a person', async () => {
    const file = await results([row('face')])
    expect(await evaluate(file, 'person')).toBe(1)
    expect(err).toMatch(/people judge on the web/i)
    expect(sent).toEqual([])
  })

  it('keeps an evaluation queued offline and sends it before the hand-in', async () => {
    const serve = override
    override = offline
    await writeFile(join(cwd, 'a.png'), PNG)
    const file = await results([row('face', 'pass', {picture: '../a.png'}), row('hair')])
    expect(await evaluate(file)).toBe(0)
    expect(err).toMatch(/not sent/i)
    const {operationId} = (await outbox())[0]
    override = serve
    sent = []
    steps[1]!.state = 'running'
    expect(await agent(['step', RUN, 'check', 'done', '--note', 'ready'])).toBe(0)
    expect(sent.filter(r => r.method === 'POST').map(r => r.path.split('/').at(-1))).toEqual(['media', 'evaluations', 'events'])
    expect(posts()[0]!.body.operationId).toBe(operationId)
  })

  it('lists the missing rules when a hand-in is refused', async () => {
    const serve = override
    override = request =>
      request.path.endsWith('/events') ? refuse('RULES_OPEN', 409, {rules: [{id: 'hair', title: 'Hair'}]}) : serve(request)
    expect(await agent(['step', RUN, 'check', 'done'])).toBe(1)
    expect(err).toContain('hair  Hair')
    expect(err).toContain(`agent evaluate ${RUN} check --by ai --file`)
  })

  it('shows unresolved and unevaluated rules on resume, a person over a later AI', async () => {
    const base = {stepId: 'shape', attempt: 1}
    evaluations = [
      {...base, ruleId: 'face', round: 1, evaluator: 'person', verdict: 'fail', reason: 'Not her face'},
      {...base, ruleId: 'face', round: 2, evaluator: 'ai', verdict: 'pass', reason: 'ok'},
    ]
    expect(await agent(['resume', RUN])).toBe(0)
    expect(out).toMatch(/Unresolved[\s\S]*face.*Not her face/)
    expect(out).toMatch(/Not yet evaluated[\s\S]*hair/)
  })

  it('says plainly that an older server has no rules and keeps the rest working', async () => {
    override = request => (request.path.endsWith('/evaluations') ? refuse('NOT_FOUND', 404) : undefined)
    await start()
    sent = []
    expect(await agent(['resume', RUN])).toBe(0)
    expect(out).not.toMatch(/Unresolved|Not yet evaluated/)
    expect(await readFile(join(runDir(), 'brief.md'), 'utf8')).not.toContain('Look rules')
    expect(await evaluate(await results([row('face')]))).toBe(1)
    expect(err).toMatch(/older version.*no look rules/i)
    expect(posts()).toEqual([])
    expect(await agent(['step', RUN, 'shape', 'start'])).toBe(0)
  })
})

describe('approval', () => {
  it('has no command and no hint of one', async () => {
    await start()
    sent = []
    expect(await agent(['approve', RUN, 'check'])).toBe(1)
    expect(await agent(['decide', RUN, 'check'])).toBe(1)
    expect(sent).toEqual([])
    expect(usage).toContain('assethub agent wait <run-id>')
    expect(usage).not.toMatch(/agent (approve|decide)/)
  })
})

describe('the Agent Builder link hook during a run', () => {
  const hook = fileURLToPath(new URL('../../hooks/agent-builder-link.mjs', import.meta.url))
  const send = (session: string, event: string, data: object) => {
    const result = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({session_id: session, hook_event_name: event, ...data}),
      env: {...process.env, HOME: home, AGENT_BUILDER_LINK_STATE: join(root, 'state')},
      encoding: 'utf8',
    })
    return result.stdout
  }
  const prompt = (session: string, folder: string) => send(session, 'UserPromptSubmit', {prompt: '斧の3Dモデルを作って', cwd: folder})
  const open = async (state: string, updatedAt = new Date().toISOString()) => {
    await mkdir(runDir(), {recursive: true})
    await writeFile(join(runDir(), 'run.json'), JSON.stringify({status: state, updatedAt}))
  }

  it('skips the read-first reminders while a run is open here or above', async () => {
    const below = join(cwd, 'a/b')
    await mkdir(below, {recursive: true})
    await open('running')
    expect(prompt('s1', below)).toBe('')
    expect(send('s2', 'PostToolUse', {tool_name: 'Bash', tool_input: {command: 'blender -b -P x.py'}, cwd})).toBe('')
    await open('waiting')
    expect(prompt('s3', cwd)).toBe('')
  })

  it('reminds without an open run', async () => {
    expect(prompt('s1', cwd)).toContain('agent-builder-production')
    await open('completed')
    expect(prompt('s2', cwd)).toContain('agent-builder-production')
    await open('running', new Date(Date.now() - 25 * 3600_000).toISOString())
    expect(prompt('s3', cwd)).toContain('agent-builder-production')
  })

  it('still asks to record the result', async () => {
    await open('running')
    send('s1', 'UserPromptSubmit', {prompt: 'hi', cwd})
    send('s1', 'PostToolUse', {tool_name: 'Bash', tool_input: {command: `blender -b -P ${cwd}/x.py`}, cwd})
    await writeFile(join(cwd, 'axe.glb'), 'glb')
    expect(send('s1', 'Stop', {cwd})).toContain('"decision":"block"')
  })
})

describe('the skill', () => {
  it('ships with the package and names its triggers', async () => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const skill = await readFile(join(root, 'skills/agent-builder-run/SKILL.md'), 'utf8')
    expect(skill).toMatch(/^---\nname: agent-builder-run\ndescription: .*このエージェントを実行して/)
    expect(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).files).toContain('skills')
  })
})
