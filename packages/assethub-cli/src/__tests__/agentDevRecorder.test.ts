import {appendFile, chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {claudeProjectSlug, discoverTranscripts, inspectTranscript} from '../agentDev/discover.js'
import {type Recorder, createRecorder} from '../agentDev/recorder.js'
import {type ActivityStore, agentDevRoot, openActivityStore} from '../agentDev/store.js'
import {uploadPending} from '../hooks/index.js'
import {listSessionDirs} from '../hooks/paths.js'
import {SECRET, claude, codex, jsonl} from './agentDevFixtures.js'

let root: string
let home: string
let cwd: string
let path: string
let store: ActivityStore | undefined

const put = async (file: string, content: string): Promise<string> => {
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content)
  return file
}
const open = async (client: 'claude' | 'codex' = 'claude'): Promise<ActivityStore> => {
  store = await openActivityStore({home, client, transcriptPath: path})
  return store
}
const record = (to: ActivityStore, options: {client?: 'claude' | 'codex'; maxLineBytes?: number; onChange?: () => void} = {}): Recorder =>
  createRecorder({path, client: 'claude', store: to, onChange: () => {}, ...options})
const texts = (from: ActivityStore): string[] => from.after(0, 1000).map(activity => activity.text)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ah-agent-dev-'))
  home = join(root, 'home')
  cwd = join(root, 'project')
  path = join(root, 'session.jsonl')
  await mkdir(home)
  await mkdir(cwd)
})
afterEach(async () => {
  try {
    store?.close()
  } catch {
    // closed by the test
  }
  store = undefined
  vi.unstubAllGlobals()
  await rm(root, {recursive: true, force: true})
})

describe('discovery', () => {
  const claudeFile = (id: string, folder = cwd): string => join(home, '.claude/projects', claudeProjectSlug(folder), `${id}.jsonl`)
  const codexFile = (id: string): string => join(home, `.codex/sessions/2026/01/01/rollout-2026-${id}.jsonl`)
  const discover = (client?: 'claude' | 'codex') =>
    discoverTranscripts({cwd, client, claudeDir: join(home, '.claude'), codexDir: join(home, '.codex')})

  it('lists only sessions started in this folder, newest first', async () => {
    const mine = await put(claudeFile('a'), jsonl(claude(cwd, 'mine').prompt('hello')))
    await put(codexFile('b'), jsonl(codex(cwd, 'mine-too').meta()))
    // A folder with the same Claude Code project name, another project's Codex session, a subagent and other files.
    await put(claudeFile('c'), jsonl(claude(`${root}-project`, 'other').prompt('hello')))
    await put(codexFile('d'), jsonl(codex(join(cwd, 'sub'), 'nested').meta()))
    await put(claudeFile('agent-e'), jsonl(claude(cwd, 'subagent').prompt('hello')))
    await put(claudeFile('f'), 'not json\n')
    await put(claudeFile('g'), '')
    await utimes(mine, new Date(1000), new Date(1000))
    expect((await discover()).map(({client, sessionId}) => [client, sessionId])).toEqual([['codex', 'mine-too'], ['claude', 'mine']])
    expect((await discover('claude')).map(file => file.sessionId)).toEqual(['mine'])
    expect((await discover('codex')).map(file => file.sessionId)).toEqual(['mine-too'])
  })

  it('finds sessions through a symlinked folder, and nothing without any', async () => {
    expect(await discover()).toEqual([])
    const link = join(root, 'link')
    await symlink(cwd, link)
    await put(claudeFile('a', link), jsonl(claude(link, 'linked').prompt('hello')))
    expect(await discoverTranscripts({cwd: link, claudeDir: join(home, '.claude'), codexDir: join(home, '.codex')})).toHaveLength(1)
  })

  it('checks a named file', async () => {
    await writeFile(path, jsonl(claude(cwd).prompt('hello')))
    expect(await inspectTranscript(path)).toMatchObject({client: 'claude', cwd})
    await expect(inspectTranscript(path, 'codex')).rejects.toThrow('That file is a Claude Code transcript')
    await expect(inspectTranscript(join(root, 'none'))).rejects.toThrow('does not exist')
    await expect(inspectTranscript(root)).rejects.toThrow('not a folder')
    await writeFile(path, jsonl({display: 'typed', project: cwd}))
    await expect(inspectTranscript(path)).rejects.toThrow('not a Claude Code or Codex JSONL transcript')
    await writeFile(path, '')
    expect(await inspectTranscript(path, 'codex')).toMatchObject({client: 'codex'})
  })
})

describe('recording', () => {
  const c = claude('/work/app')
  const x = codex('/work/app')

  it('reads the locked cursor once across polls and concurrent page updates', async () => {
    await put(path, jsonl(c.prompt('ready')))
    const to = await open()
    const position = vi.spyOn(to, 'position')
    const recorder = record(to)
    await recorder.poll()
    await appendFile(path, 'invalid line\n')
    await recorder.poll()
    await recorder.poll()
    for (let i = 0; i < 16; i++) expect(recorder.status().skipped).toBe(1)
    expect(position).toHaveBeenCalledOnce()
  })

  it.each(['claude', 'codex'] as const)('pauses if a different %s session is appended to the selected file', async client => {
    const first = client === 'codex' ? [x.meta(), x.prompt('mine')] : [c.prompt('mine')]
    const other = client === 'codex' ? [codex(cwd, 'other').meta(), x.reply('private')] : [claude(cwd, 'other').reply('private')]
    await put(path, jsonl(...first))
    const to = await open(client)
    const recorder = record(to, {client})
    await recorder.poll()
    await appendFile(path, jsonl(...other))
    await recorder.poll()
    await recorder.poll()
    expect(recorder.status().state).toBe('paused')
    expect(texts(to)).toEqual(['mine'])
  })

  it('pauses after an in-place rewrite beyond a long unchanged header', async () => {
    const header = c.prompt('x'.repeat(5000))
    await put(path, jsonl(header, c.prompt('before')))
    const {fileId, sessionId} = await inspectTranscript(path)
    const to = await open()
    const recorder = createRecorder({path, client: 'claude', expectedFileId: fileId, sessionId, store: to, onChange: () => {}})
    await recorder.poll()
    await writeFile(path, jsonl(header, c.prompt('replacement'), c.prompt('other')))
    await recorder.poll()
    expect(recorder.status().state).toBe('paused')
    expect(texts(to).at(-1)).toBe('before')
  })

  it.each(['rename', 'rewrite', 'symlink'] as const)('never follows a %s to another transcript after consent', async change => {
    await put(path, jsonl(c.prompt('mine')))
    const {fileId, sessionId} = await inspectTranscript(path)
    const to = await open()
    const recorder = createRecorder({path, client: 'claude', expectedFileId: fileId, sessionId, store: to, onChange: () => {}})
    await recorder.poll()
    const next = await put(`${path}.new`, jsonl(c.prompt('different')))
    if (change === 'rename') await rename(next, path)
    if (change === 'rewrite') await writeFile(path, jsonl(c.prompt('different')))
    if (change === 'symlink') {
      await rename(path, `${path}.old`)
      await symlink(next, path)
    }
    await recorder.poll()
    expect(recorder.status().state).toBe('paused')
    expect(texts(to)).toEqual(['mine'])
  })

  it.each(['claude', 'codex'] as const)('records a growing %s session', async client => {
    const s = client === 'claude' ? c : x
    await writeFile(path, jsonl(s.prompt('one')))
    const to = await open(client)
    const recorder = record(to, {client})
    await recorder.poll()
    await appendFile(path, jsonl(s.tool('t1', 'Bash', {command: 'ls'}), s.result('t1', 'files'), s.reply('two')))
    await recorder.poll()
    await recorder.poll()
    expect(to.after(0, 100).map(({seq, kind}) => [seq, kind])).toEqual([[1, 'prompt'], [2, 'tool'], [3, 'result'], [4, 'reply']])
    expect(recorder.status()).toEqual({state: 'watching', skipped: 0, epoch: 1})
  })

  it('waits for the rest of a partial line, even inside a character', async () => {
    const line = Buffer.from(jsonl(c.prompt('größe 🎨')))
    const cut = line.indexOf(Buffer.from('🎨')) + 2
    await writeFile(path, Buffer.concat([Buffer.from(jsonl(c.prompt('one'))), line.subarray(0, cut)]))
    const to = await open()
    const recorder = record(to)
    await recorder.poll()
    expect(texts(to)).toEqual(['one'])
    await appendFile(path, line.subarray(cut))
    await recorder.poll()
    expect(texts(to)).toEqual(['one', 'größe 🎨'])
    expect(recorder.status().skipped).toBe(0)
  })

  it('records a whole last line that has no newline yet, once', async () => {
    await writeFile(path, jsonl(c.prompt('one')).trimEnd())
    const to = await open()
    const recorder = record(to)
    await recorder.poll()
    await appendFile(path, `\n${jsonl(c.reply('two'))}`)
    await recorder.poll()
    expect(texts(to)).toEqual(['one', 'two'])
  })

  it('skips malformed and overlong lines and goes on', async () => {
    await writeFile(path, `${jsonl(c.prompt('one'))}{"broken\n${jsonl(c.prompt('x'.repeat(5000)), c.reply('two'))}`)
    const to = await open()
    const recorder = record(to, {maxLineBytes: 1000})
    await recorder.poll()
    expect(texts(to)).toEqual(['one', 'A transcript line was too long to read and was skipped.', 'two'])
    expect(recorder.status().skipped).toBe(2)
  })

  it('reads lines larger than one read window', async () => {
    await writeFile(path, jsonl(c.result('t1', 'y'.repeat(3 * 1024 * 1024)), c.reply('after')))
    const to = await open()
    await record(to).poll()
    expect(to.after(0, 10).map(activity => activity.kind)).toEqual(['result', 'reply'])
  })

  it('starts over when the transcript is replaced or cut short', async () => {
    await writeFile(path, jsonl(c.prompt('one'), c.reply('two')))
    const to = await open()
    const recorder = record(to)
    await recorder.poll()
    await writeFile(`${path}.new`, jsonl(c.prompt('new one'), c.reply('new two'), c.reply('new three')))
    await rename(`${path}.new`, path)
    await recorder.poll()
    expect(texts(to)).toEqual(['new one', 'new two', 'new three'])
    expect(recorder.status().epoch).toBe(2)
    await writeFile(path, jsonl(c.prompt('new one')))
    await recorder.poll()
    expect(texts(to)).toEqual(['new one'])
    expect(recorder.status().epoch).toBe(3)
  })

  it('reports a missing file and recovers', async () => {
    const to = await open()
    const recorder = record(to)
    await recorder.poll()
    expect(recorder.status().state).toBe('missing')
    await writeFile(path, jsonl(c.prompt('one')))
    await recorder.poll()
    expect(recorder.status().state).toBe('watching')
    expect(texts(to)).toEqual(['one'])
  })

  it('keeps what could not be saved for the next try', async () => {
    await writeFile(path, jsonl(c.prompt('one')))
    const to = await open()
    let fail = true
    const recorder = record({
      ...to,
      append: (...args) => {
        if (fail) throw Object.assign(new Error('disk full'), {code: 'ERR_SQLITE_ERROR'})
        to.append(...args)
      },
    })
    await recorder.poll()
    expect(recorder.status().state).toBe('not-saved')
    expect(texts(to)).toEqual([])
    fail = false
    await recorder.poll()
    expect(recorder.status().state).toBe('watching')
    expect(texts(to)).toEqual(['one'])
  })

  it('saves before it announces, and resumes without repeating', async () => {
    await writeFile(path, jsonl(c.prompt('one')))
    let to = await open()
    const saved: number[] = []
    await record(to, {onChange: () => saved.push(texts(to).length)}).poll()
    expect(saved[0]).toBe(1)
    to.close()
    await appendFile(path, jsonl(c.reply('two')))
    to = await open()
    expect(texts(to)).toEqual(['one'])
    await record(to).poll()
    expect(to.after(0, 10).map(({seq, text}) => [seq, text])).toEqual([[1, 'one'], [2, 'two']])
  })
})

describe('storage', () => {
  it('is private, masked, and never seen by the session upload', async () => {
    await writeFile(path, jsonl(claude(cwd).prompt(`key ${SECRET}`)))
    const to = await open()
    await record(to).poll()
    to.close()
    const dir = agentDevRoot(home)
    if (process.platform !== 'win32') expect((await stat(dir)).mode & 0o777).toBe(0o700)
    const files = await readdir(dir)
    expect(files).toEqual([expect.stringMatching(/^claude-[0-9a-f]{32}\.sqlite$/)])
    if (process.platform !== 'win32') expect((await stat(join(dir, files[0]))).mode & 0o777).toBe(0o600)
    const bytes = await readFile(join(dir, files[0]))
    expect(bytes.includes('[REDACTED]')).toBe(true)
    expect(bytes.includes(SECRET)).toBe(false)
    expect(bytes.includes(path)).toBe(false)

    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    expect(await listSessionDirs(home)).toEqual([])
    await uploadPending({home, auth: {apiKey: 'test', baseUrl: 'http://127.0.0.1:9'}} as Parameters<typeof uploadPending>[0])
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(await readdir(join(home, '.assethub'))).toEqual(['agent-dev'])
  })

  it('lets only one command record a session, and keeps sessions apart', async () => {
    const first = await open()
    await expect(openActivityStore({home, client: 'claude', transcriptPath: path})).rejects.toThrow('already being recorded')
    const other = await openActivityStore({home, client: 'claude', transcriptPath: `${path}2`})
    other.append([{kind: 'prompt', text: 'other'}], other.position())
    expect(texts(first)).toEqual([])
    other.close()
  })

  it('names a damaged recording and tightens its permissions', async () => {
    const {path: file} = await open()
    store?.close()
    await writeFile(file, 'not a database, but long enough to be read as one'.repeat(20))
    await chmod(file, 0o644)
    await expect(open()).rejects.toThrow(`Delete ${file}`)
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
  })
})
