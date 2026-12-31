/**
 * `agent note --state`: what the 3D model looks like now. A fake fetch plays the
 * server and the storage upload.
 */
import {createHash} from 'node:crypto'
import {mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {runAgentCommand} from '../agentRun/command.js'

const RUN = '11111111-1111-4111-8111-111111111111'
const WORKSPACE = '44444444-4444-4444-8444-444444444444'
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('picture')])
const glb = (size = 84, ...extensions: string[]) => {
  const bytes = Buffer.alloc(size)
  const json = Buffer.from(JSON.stringify(extensions.length ? {extensionsRequired: extensions} : {}).padEnd(64))
  bytes.write('glTF', 0, 'latin1')
  bytes.writeUInt32LE(2, 4)
  bytes.writeUInt32LE(size, 8)
  bytes.writeUInt32LE(json.length, 12)
  bytes.write('JSON', 16, 'latin1')
  json.copy(bytes, 20)
  return bytes
}
const GLB = glb()
const SHA = createHash('sha256').update(GLB).digest('hex')
const UPLOAD = 'https://store.test/put?token=t'

type Sent = {method: string; url: string; path: string; body: any; headers: Record<string, string>}
let root: string
let cwd: string
let sent: Sent[]
let out: string
let err: string
let stored: boolean
let override: (request: Sent) => Response | undefined

const ok = (data: unknown, code = 200) =>
  new Response(JSON.stringify({success: true, data}), {status: code, headers: {'content-type': 'application/json'}})
const refuse = (code: string, status = 409) =>
  new Response(JSON.stringify({success: false, error: {code, message: `Refused: ${code}`}}), {status})

const server = (request: Sent): Response => {
  const forced = override(request)
  if (forced) return forced
  if (request.url === UPLOAD) return new Response('{}')
  if (request.method === 'GET')
    return ok({id: RUN, status: 'running', steps: [], events: [], evaluations: [], rules: [{id: 'face', subject: '', must: '', avoid: '', standard: true}]})
  if (request.path.endsWith('/media')) return ok({sha256: 'a'.repeat(64), type: 'image/png', size: PNG.length}, 201)
  if (request.path.endsWith('/models')) {
    if (request.body.action === 'ready') return ok({stored: true}, 201)
    return ok(stored ? {stored: true} : {stored: false, upload: UPLOAD}, 201)
  }
  if (request.path.endsWith('/events')) return ok({seq: 1, status: 'running', replay: false})
  return refuse('NOT_FOUND', 404)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'agent-model-'))
  cwd = join(root, 'work')
  await mkdir(cwd, {recursive: true})
  await writeFile(join(cwd, 'still.png'), PNG)
  await writeFile(join(cwd, 'm.glb'), GLB)
  sent = []
  stored = false
  override = () => undefined
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const parsed = new URL(url)
    const request = {
      method: init.method!,
      url: String(url),
      path: parsed.pathname.replace('/api/v2', ''),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
      headers: init.headers as Record<string, string>,
    }
    sent.push(request)
    return server(request)
  }))
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(root, {recursive: true, force: true})
})

const agent = (argv: string[]) => {
  out = ''
  err = ''
  return runAgentCommand([...argv, '--api-key', 'ah_pat_secretsecret', '--base-url', 'https://api.test', '--workspace', WORKSPACE], {
    cwd,
    home: join(root, 'home'),
    env: {},
    write: text => void (out += text),
    writeErr: text => void (err += text),
  })
}
const note = (...extra: string[]) => agent(['note', RUN, 'shape', '--state', 'still.png', '--note', 'Sleeve fixed', ...extra])
const dir = () => join(cwd, '.assethub/runs', RUN)
const outbox = async () =>
  (await readFile(join(dir(), 'outbox.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean)
const posts = () => sent.map(r => `${r.method} ${r.url === UPLOAD ? 'upload' : r.path.split('/').at(-1)}${r.body?.action ? `:${r.body.action}` : ''}`)

describe('agent note --state', () => {
  it('sends the still picture as a model state', async () => {
    expect(await note('--round', '2')).toBe(0)
    expect(posts().slice(0, 2)).toEqual(['POST media', 'POST events'])
    expect(sent[1]!.body).toEqual({
      kind: 'note',
      stepId: 'shape',
      note: 'Sleeve fixed',
      media: [{sha256: 'a'.repeat(64), type: 'image/png', size: PNG.length, name: 'still.png'}],
      modelState: true,
      round: 2,
      operationId: expect.any(String),
    })
  })

  it('takes the step as --step, and leaves round out when not given', async () => {
    expect(await agent(['note', RUN, '--step', 'shape', '--state', 'still.png', '--note', 'x'])).toBe(0)
    expect(sent[1]!.body).toMatchObject({stepId: 'shape', modelState: true})
    expect(sent[1]!.body).not.toHaveProperty('round')
  })

  it('uploads the GLB straight to storage and makes it ready before reporting', async () => {
    expect(await note('--model', 'm.glb')).toBe(0)
    expect(posts().slice(0, 5)).toEqual(['POST media', 'POST models:upload', 'PUT upload', 'POST models:ready', 'POST events'])
    expect(sent[1]!.body).toEqual({action: 'upload', sha256: SHA, size: GLB.length})
    expect(Buffer.from(sent[2]!.body).equals(GLB)).toBe(true)
    expect(sent[2]!.headers['content-type']).toBe('model/gltf-binary')
    // The signed URL is its own permission: the key never goes to storage.
    expect(JSON.stringify(sent[2]!.headers)).not.toContain('secret')
    expect(sent[4]!.body.model).toEqual({sha256: SHA, size: GLB.length, name: 'm.glb'})
    expect(await readdir(join(dir(), 'models'))).toEqual([])
  })

  it('does not upload a model the run already has', async () => {
    stored = true
    expect(await note('--model', 'm.glb')).toBe(0)
    expect(posts().slice(0, 3)).toEqual(['POST media', 'POST models:upload', 'POST events'])
  })

  it('keeps the report and its copy when the upload fails, and resume sends them', async () => {
    override = r => (r.url === UPLOAD ? new Response('busy', {status: 503}) : undefined)
    expect(await note('--model', 'm.glb')).toBe(0)
    expect(out).toContain('Queued')
    expect(err).toContain('not sent yet')
    expect(await outbox()).toHaveLength(1)
    // The original may change; the copy is what is sent.
    await writeFile(join(cwd, 'm.glb'), glb(96))
    override = () => undefined
    sent = []
    await agent(['resume', RUN])
    expect(posts().slice(0, 5)).toEqual(['POST media', 'POST models:upload', 'PUT upload', 'POST models:ready', 'POST events'])
    expect(sent[1]!.body.sha256).toBe(SHA)
    expect(await outbox()).toEqual([])
  })

  it('sends the state without the model after three failed uploads, keeping the file', async () => {
    override = r => (r.url === UPLOAD ? new Response('busy', {status: 503}) : undefined)
    expect(await note('--model', 'm.glb')).toBe(0)
    await agent(['resume', RUN])
    expect(await outbox()).toHaveLength(1)
    sent = []
    await agent(['resume', RUN])
    const event = sent.find(r => r.path.endsWith('/events'))!
    expect(event.body).toMatchObject({modelState: true})
    expect(event.body).not.toHaveProperty('model')
    expect(err).toContain('without its model')
    expect(await outbox()).toEqual([])
    const [kept] = await readdir(join(dir(), 'models'))
    expect(err).toContain(join(dir(), 'models', kept!))
  })

  it.each(['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_texture_basisu'])('refuses a GLB that needs %s', async extension => {
    await writeFile(join(cwd, 'm.glb'), glb(128, extension))
    expect(await note('--model', 'm.glb')).toBe(1)
    expect(err).toContain(extension)
    expect(err).toContain('without compression')
    expect(sent).toEqual([])
  })

  it('says what to do when the run holds no more models', async () => {
    override = r => (r.path.endsWith('/models') ? refuse('MODELS_FULL') : undefined)
    expect(await note('--model', 'm.glb')).toBe(1)
    expect(err).toContain('MODELS_FULL')
    expect(err).toContain('without --model')
    expect(await outbox()).toEqual([])
  })

  it('says so when the server takes no model states', async () => {
    override = r => (r.path.endsWith('/events') ? refuse('INVALID_INPUT', 400) : undefined)
    expect(await note()).toBe(1)
    expect(err).toContain('model state')
  })

  it.each([
    ['a long caption', ['--note', 'x'.repeat(201)], '200'],
    ['a round that is no number', ['--round', 'two'], '--round'],
    ['a round over the limit', ['--round', '201'], '--round'],
    ['a second picture', ['--picture', 'still.png'], '--picture'],
  ])('refuses %s before anything is sent', async (_, extra, message) => {
    const argv = ['note', RUN, 'shape', '--state', 'still.png', ...(extra[0] === '--note' ? [] : ['--note', 'x']), ...extra]
    expect(await agent(argv)).toBe(1)
    expect(err).toContain(message)
    expect(sent).toEqual([])
  })

  it('refuses a model over 12 MB, a file that is no GLB and --model without --state', async () => {
    await truncate(join(cwd, 'm.glb'), 12 * 1024 * 1024 + 1)
    expect(await note('--model', 'm.glb')).toBe(1)
    expect(err).toContain('12 MB')
    expect(await note('--model', 'still.png')).toBe(1)
    expect(err).toContain('GLB')
    expect(await agent(['note', RUN, 'shape', '--note', 'x', '--model', 'm.glb'])).toBe(1)
    expect(err).toContain('--state')
    expect(sent).toEqual([])
  })
})

describe('verdicts are not lost with their details', () => {
  const files = async () => {
    await mkdir(join(cwd, 'eval'))
    await writeFile(join(cwd, 'eval/numbers.json'), JSON.stringify({modules: {}}))
    await writeFile(join(cwd, 'eval/defects.json'), '[]')
    await writeFile(join(cwd, 'results.json'), JSON.stringify([{ruleId: 'face', verdict: 'pass', reason: 'ok'}]))
    await mkdir(dir(), {recursive: true})
  }

  it('sends the verdicts alone when the server refuses the details', async () => {
    await files()
    override = r => (!r.path.endsWith('/evaluations') ? undefined : r.body.check ? refuse('INVALID_INPUT', 400) : ok({seq: 1, status: 'running', replay: false}))
    expect(await agent(['evaluate', RUN, 'shape', '--by', 'check', '--file', 'results.json', '--check', 'eval'])).toBe(0)
    const calls = sent.filter(r => r.path.endsWith('/evaluations'))
    expect(calls.map(r => Boolean(r.body.check))).toEqual([true, false])
    expect(calls[1]!.body.operationId).toBe(calls[0]!.body.operationId)
    expect(err).toContain('without the details')
    expect(await outbox()).toEqual([])
  })
})

describe('resume after listen', () => {
  it('records the drawing that was handed over as the input', async () => {
    await mkdir(dir(), {recursive: true})
    await writeFile(join(dir(), 'input.png'), PNG)
    await writeFile(join(dir(), 'reference-1.jpg'), PNG)
    await writeFile(join(dir(), 'message.txt'), 'Keep the red scarf.')
    override = r =>
      r.method === 'GET'
        ? ok({id: RUN, projectId: RUN, private: false, agentId: RUN, agentName: 'a', revision: 1, title: 't', status: 'running', seq: 0, steps: [], events: [], evaluations: []})
        : ok({workspaces: []})
    expect(await agent(['resume', RUN])).toBe(0)
    expect(JSON.parse(await readFile(join(dir(), 'run.json'), 'utf8')).inputs).toEqual([join(dir(), 'input.png'), join(dir(), 'reference-1.jpg')])
    expect(await readFile(join(dir(), 'brief.md'), 'utf8')).toContain('> Keep the red scarf.')
    // Again, from run.json this time.
    await rm(join(dir(), 'message.txt'))
    expect(await agent(['resume', RUN])).toBe(0)
    expect(await readFile(join(dir(), 'brief.md'), 'utf8')).toContain('> Keep the red scarf.')
  })
})

describe('agent evaluate --check, several times in one step', () => {
  it('records each call as its own round', async () => {
    await mkdir(join(cwd, 'eval'))
    await writeFile(join(cwd, 'eval/numbers.json'), JSON.stringify({modules: {}}))
    await writeFile(join(cwd, 'eval/defects.json'), '[]')
    await writeFile(join(cwd, 'results.json'), JSON.stringify([{ruleId: 'face', verdict: 'pass', reason: 'ok'}]))
    await mkdir(dir(), {recursive: true})
    override = r => (r.path.endsWith('/evaluations') ? ok({seq: 1, status: 'running', replay: false}) : undefined)
    for (let i = 0; i < 3; i += 1)
      expect(await agent(['evaluate', RUN, 'shape', '--by', 'check', '--file', 'results.json', '--check', 'eval'])).toBe(0)
    const calls = sent.filter(r => r.path.endsWith('/evaluations'))
    expect(new Set(calls.map(r => r.body.operationId)).size).toBe(3)
    expect(calls.every(r => r.body.check && r.body.stepId === 'shape')).toBe(true)
  })
})
