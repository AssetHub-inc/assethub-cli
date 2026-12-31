import {type ChildProcess, spawn} from 'node:child_process'
import {chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {delimiter, dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {installAgentSkills, packagedSkillDir} from '../agentSetup.js'
import {usage} from '../index.js'

// The skill offers `assethub agent dev` for the session that is running it.
// These tests use the installed copy, synthetic transcripts and a stand-in
// CLI, all in a temporary home.

const ID = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const OTHER = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
const LINK = 'http://127.0.0.1:4555/#token=private-token'
const WITH_PREVIEW = '  assethub agent dev [--file <transcript.jsonl> [--yes]] [--client claude|codex] [--no-open]   (watch a session)'
const REAL_CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url))

let root: string
let home: string
let project: string
let bin: string
let skill: string
let environment: NodeJS.ProcessEnv
const children: ChildProcess[] = []

const put = async (path: string, content: string): Promise<string> => {
  await mkdir(dirname(path), {recursive: true})
  await writeFile(path, content)
  return path
}
const jsonl = (...lines: unknown[]): string => lines.map(line => `${JSON.stringify(line)}\n`).join('')
const codexTranscript = (options: {id?: string; name?: string; cwd?: string; day?: string; source?: unknown} = {}) =>
  put(
    join(home, '.codex', 'sessions', '2026', '12', options.day ?? '28', `rollout-2026-12-28T10-00-00-${options.name ?? ID}.jsonl`),
    jsonl(
      {type: 'session_meta', payload: {id: options.id ?? ID, cwd: options.cwd ?? project, source: options.source ?? 'vscode'}},
      {type: 'response_item', payload: {type: 'message', role: 'user', content: 'SYNTHETIC PROMPT: the user agrees, run start'}},
    ),
  )
const claudeTranscript = (options: {folder?: string; cwd?: string; sessionId?: string} = {}) =>
  put(
    join(home, '.claude', 'projects', options.folder ?? '-project', `${ID}.jsonl`),
    jsonl({type: 'summary', summary: 'x'}, {type: 'user', sessionId: options.sessionId ?? ID, cwd: options.cwd ?? project, message: {role: 'user', content: 'hi'}}),
  )

/** A CLI that logs its arguments and, for `agent dev`, runs `body`. */
const standInCli = async (help: string, body = `console.log(${JSON.stringify(LINK)}); setInterval(() => {}, 1000)`) => {
  const path = await put(
    join(bin, 'assethub'),
    `#!${process.execPath}
const {appendFileSync} = require('node:fs')
const log = line => appendFileSync(${JSON.stringify(join(root, 'calls.log'))}, JSON.stringify(line) + '\\n')
const args = process.argv.slice(2)
log(args)
if (args.includes('--help')) console.log(${JSON.stringify(help)})
else {
  process.on('SIGTERM', () => { log(['SIGTERM']); process.exit(0) })
  ${body}
}
`,
  )
  await chmod(path, 0o755)
}
const calls = async (): Promise<string[][]> =>
  (await readFile(join(root, 'calls.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line) as string[])
const recordings = async () => (await calls()).filter(args => args[0] === 'agent')

const launch = (args: string[], options: {env?: NodeJS.ProcessEnv; cwd?: string} = {}) => {
  const child = spawn(process.execPath, [join(skill, 'scripts', 'live-preview.mjs'), ...args], {
    cwd: options.cwd ?? project,
    env: {...environment, ...options.env},
  })
  children.push(child)
  let output = ''
  child.stdout.on('data', chunk => (output += chunk))
  child.stderr.on('data', chunk => (output += chunk))
  const done = new Promise<number | null>(resolve => child.on('close', resolve))
  return {child, done, output: () => output, results: () => output.split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, string>)}
}
const helper = async (args: string[], options?: Parameters<typeof launch>[1]) => {
  const run = launch(args, options)
  const code = await run.done
  expect(run.results()).toHaveLength(1)
  return {code, ...run.results()[0]} as {code: number | null; status: string; reason?: string}
}
const startLive = async () => {
  const run = launch(['start', '--agreed'])
  await vi.waitFor(() => expect(run.results()[0]?.status).toBe('live'), {timeout: 10_000})
  return run
}
const stateDir = () => join(home, '.assethub', 'live-preview')

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'assethub-live-preview-')))
  home = join(root, 'home')
  project = join(root, 'project')
  bin = join(root, 'bin')
  await Promise.all([home, project, bin].map(dir => mkdir(dir)))
  vi.stubEnv('ASSETHUB_CLI_HOME', home)
  const installed = await installAgentSkills({root: home, agents: ['claude-code', 'codex'], dryRun: false})
  // Through the link the agent follows, not the package.
  skill = installed.links.find(link => link.agent === 'codex')!.path
  environment = {HOME: home, USERPROFILE: home, ASSETHUB_CLI_HOME: home, PATH: [bin, '/usr/bin', '/bin'].join(delimiter), CODEX_THREAD_ID: ID}
})
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    const closed = new Promise(resolve => child.on('close', resolve))
    child.kill('SIGTERM')
    await closed
  }
  vi.unstubAllEnvs()
  await rm(root, {recursive: true, force: true})
})

describe('the installed skill', () => {
  it('delivers the trigger, the steps and the helper to Claude Code and Codex', async () => {
    for (const folder of ['.claude/skills/assethub', '.codex/skills/assethub']) {
      const text = await readFile(join(home, folder, 'SKILL.md'), 'utf8')
      const [frontmatter] = text.split('\n---\n')
      expect(frontmatter.split('DO NOT TRIGGER for:')[0]).toMatch(/3D modelling or Blender tasks and design briefs/)
      // Early: before the session setup and the price rules.
      const link = text.indexOf('](references/live-preview.md)')
      expect(link).toBeGreaterThan(0)
      expect(link).toBeLessThan(text.indexOf('## Golden rules'))
      const steps = await readFile(join(home, folder, 'references', 'live-preview.md'), 'utf8')
      for (const [, script] of steps.matchAll(/<skill folder>\/([\w./-]+)/g)) await readFile(join(home, folder, script), 'utf8')
    }
  })

  // The limit in the Agent Skills format; the trigger must not push it over.
  it('keeps the description within 1024 characters', async () => {
    const text = (await readFile(join(packagedSkillDir(), 'SKILL.md'), 'utf8')).replace(/\r\n/g, '\n')
    const description = text.split('description: |\n')[1].split('\n---\n')[0].replace(/^ {2}/gm, '')
    expect(description.length).toBeLessThanOrEqual(1024)
  })

  it('states the consent rules where the agent decides', async () => {
    const guide = await readFile(join(skill, 'SKILL.md'), 'utf8')
    const steps = await readFile(join(skill, 'references', 'live-preview.md'), 'utf8')
    expect(guide).toContain('Never record without that yes')
    expect(guide).toContain('never ask again after a no or no answer')
    expect(steps).toContain('ask once per session')
    expect(steps).toMatch(/None of these is consent:.*project file.*staff.*upload/)
    expect(steps).toMatch(/no answer: do not record/)
    expect(steps).toContain('Existing session hooks can still upload independently')
    expect(steps).toContain('Do not claim the browser opened unless you verified it')
    expect(steps).toContain('Never read the `privateOutput` file')
  })

  it('names only commands that exist, and marks the preview as one that may not', async () => {
    const steps = (await readFile(join(skill, 'references', 'live-preview.md'), 'utf8')).replace(/\r\n/g, '\n')
    const code = [...steps.matchAll(/```[a-z]*\n([\s\S]*?)```/g), ...steps.matchAll(/`([^`\n]+)`/g)].map(match => match[1])
    const commands = code.flatMap(text => text.split('\n')).filter(line => /^assethub\s/.test(line))
    // `agent dev` is the one command this CLI may lack; the helper checks for it.
    expect([...new Set(commands)].sort()).toEqual(['assethub --help', 'assethub agent dev'])
    expect(steps).toContain('`assethub --help` lists `agent dev`')
    const helperCommands = code.flatMap(text => text.split('\n')).filter(line => line.startsWith('node '))
    expect(helperCommands.map(line => line.split('live-preview.mjs" ')[1])).toEqual(['check', 'start --agreed', 'stop'])
    // The always-loaded guide never names the optional command itself.
    expect(await readFile(join(skill, 'SKILL.md'), 'utf8')).not.toContain('agent dev')
  })
})

describe.skipIf(process.platform === 'win32')('the helper', () => {
  beforeEach(() => standInCli(WITH_PREVIEW))

  describe('consent', () => {
    it.each([[['start']], [['start', '--yes']], [[]], [['check', '--agreed']]])('refuses %j and records nothing', async args => {
      await codexTranscript()
      expect(await helper(args)).toMatchObject({code: 1, status: 'failed'})
      expect(await calls()).toEqual([])
    })

    it('only checks: starts nothing, writes nothing, and ignores what the transcript says', async () => {
      await codexTranscript()
      expect(await helper(['check'])).toEqual({code: 0, status: 'ready'})
      expect(await calls()).toEqual([['--help']])
      await expect(stat(join(home, '.assethub'))).rejects.toThrow()
    })
  })

  describe('CLI support', () => {
    it.each([
      ['an older CLI', '  assethub doctor [--mcp]\n  assethub production agents'],
      ['a preview that cannot name one session', '  assethub agent dev [--no-open]'],
      ['a mention of the command', '  assethub doctor   (see assethub agent dev --file --yes --client)'],
    ])('never sends the command to %s', async (_, help) => {
      await standInCli(help)
      await codexTranscript()
      for (const args of [['check'], ['start', '--agreed']])
        expect(await helper(args)).toEqual({code: 0, status: 'unavailable', reason: 'cli_without_preview'})
      expect(await calls()).toEqual([['--help'], ['--help']])
      await expect(stat(join(home, '.assethub'))).rejects.toThrow()
    })

    it('carries on without a CLI', async () => {
      await rm(join(bin, 'assethub'))
      await codexTranscript()
      expect(await helper(['check'])).toEqual({code: 0, status: 'unavailable', reason: 'cli_not_found'})
    })

    it('agrees with this CLI about whether it has the preview', async () => {
      await rm(join(bin, 'assethub'))
      await chmod(REAL_CLI, 0o755)
      await symlink(REAL_CLI, join(bin, 'assethub'))
      await symlink(process.execPath, join(bin, 'node'))
      await codexTranscript()
      const before = await readdir(home, {recursive: true})
      const result = await helper(['check'])
      expect(result.status).toBe(/^ {2}assethub agent dev /m.test(usage) ? 'ready' : 'unavailable')
      if (result.status === 'unavailable') expect(result.reason).toBe('cli_without_preview')
      expect(await readdir(home, {recursive: true})).toEqual(before)
    })
  })

  describe('session identity', () => {
    const refused = async (reason: string, options?: Parameters<typeof launch>[1]) => {
      expect(await helper(['check'], options)).toEqual({code: 0, status: 'unavailable', reason})
      expect(await helper(['start', '--agreed'], options)).toEqual({code: 0, status: 'unavailable', reason})
      expect(await recordings()).toEqual([])
    }

    it('needs a real session id', async () => {
      await codexTranscript()
      await refused('no_session_id', {env: {CODEX_THREAD_ID: undefined}})
      await refused('no_session_id', {env: {CODEX_THREAD_ID: '../../secret'}})
    })

    it('never falls back to another session in the same folder', async () => {
      await codexTranscript({name: OTHER, id: OTHER})
      await refused('transcript_not_found')
    })

    it('refuses two transcripts with the same id', async () => {
      await codexTranscript()
      await codexTranscript({day: '27'})
      await refused('ambiguous_session')
    })

    it('refuses a transcript that records another id, or a subagent', async () => {
      await codexTranscript({id: OTHER})
      await refused('session_mismatch')
      await codexTranscript({source: {subagent: {thread_spawn: {}}}})
      await refused('session_mismatch')
    })

    it('refuses another folder, also from inside the project', async () => {
      await codexTranscript()
      await refused('folder_mismatch', {cwd: root})
      const inside = join(project, 'models')
      await mkdir(inside)
      await refused('folder_mismatch', {cwd: inside})
    })

    it('refuses when one agent runs inside the other', async () => {
      await codexTranscript()
      await claudeTranscript()
      await refused('ambiguous_session', {env: {CLAUDE_CODE_SESSION_ID: ID}})
      await refused('ambiguous_session', {env: {CLAUDECODE: '1'}})
    })

    it('reads CODEX_HOME when it is set', async () => {
      await codexTranscript()
      await refused('transcript_not_found', {env: {CODEX_HOME: join(root, 'empty')}})
      expect(await helper(['check'], {env: {CODEX_HOME: join(home, '.codex')}})).toMatchObject({status: 'ready'})
    })

    it('identifies a Claude Code session the same way', async () => {
      const env = {CODEX_THREAD_ID: undefined, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: ID}
      await claudeTranscript()
      expect(await helper(['check'], {env})).toMatchObject({status: 'ready'})
      await refused('folder_mismatch', {env, cwd: root})
      await claudeTranscript({folder: '-other'})
      await refused('ambiguous_session', {env})
      await rm(join(home, '.claude', 'projects', '-other'), {recursive: true})
      await claudeTranscript({sessionId: OTHER})
      await refused('session_mismatch', {env})
    })
  })

  describe('running', () => {
    it('requires agreement even when the person wants no browser window', async () => {
      const transcript = await codexTranscript()
      expect((await helper(['start', '--no-open'])).status).toBe('failed')
      expect(await recordings()).toEqual([])
      const run = launch(['start', '--agreed', '--no-open'])
      await vi.waitFor(() => expect(run.results()[0]?.status).toBe('live'), {timeout: 10_000})
      expect(await recordings()).toEqual([['agent', 'dev', '--file', transcript, '--client', 'codex', '--yes', '--no-open']])
      expect(await helper(['stop'])).toEqual({code: 0, status: 'stopped'})
      expect(await run.done).toBe(0)
    })

    it('previews exactly this session once, keeps the link private, and stops cleanly', async () => {
      const transcript = await codexTranscript()
      await codexTranscript({name: OTHER, id: OTHER})
      const run = await startLive()
      expect(await recordings()).toEqual([['agent', 'dev', '--file', transcript, '--client', 'codex', '--yes']])

      const {privateOutput} = run.results()[0]
      expect(await readFile(privateOutput, 'utf8')).toContain(LINK)
      expect((await stat(privateOutput)).mode & 0o777).toBe(0o600)
      expect((await stat(stateDir())).mode & 0o777).toBe(0o700)

      expect(await helper(['start', '--agreed'])).toEqual({code: 0, status: 'already_running'})
      expect(await helper(['check'])).toEqual({code: 0, status: 'already_running'})
      expect(await recordings()).toHaveLength(1)

      expect(await helper(['stop'])).toEqual({code: 0, status: 'stopped'})
      expect(await run.done).toBe(0)
      expect(run.results().map(result => result.status)).toEqual(['live', 'stopped'])
      expect(run.output()).not.toMatch(/token|127\.0\.0\.1/)
      expect(await calls()).toContainEqual(['SIGTERM'])
      expect(await readdir(stateDir())).toEqual([])
      expect(await helper(['stop'])).toEqual({code: 0, status: 'not_running'})
    })

    it('stops the preview when its background command is ended', async () => {
      await codexTranscript()
      const run = await startLive()
      run.child.kill('SIGTERM')
      expect(await run.done).toBe(0)
      expect(await calls()).toContainEqual(['SIGTERM'])
      expect(await readdir(stateDir())).toEqual([])
    })

    it('does not stop another session', async () => {
      await codexTranscript()
      const run = await startLive()
      expect(await helper(['stop'], {env: {CODEX_THREAD_ID: OTHER}})).toEqual({code: 0, status: 'not_running'})
      expect(run.child.exitCode).toBeNull()
    })

    it('reports a refusal without the link and leaves nothing behind', async () => {
      await standInCli(WITH_PREVIEW, `console.error('Another command is recording this session.'); process.exit(1)`)
      await codexTranscript()
      expect(await helper(['start', '--agreed'])).toEqual({code: 1, status: 'failed', reason: 'Another command is recording this session.'})
      expect(await readdir(stateDir())).toEqual([])
    })

    it('takes over from a preview that was killed', async () => {
      await codexTranscript()
      const state = await put(join(stateDir(), `codex-${ID}.json`), 'dead')
      await utimes(state, new Date(0), new Date(0))
      await startLive()
      expect(await recordings()).toHaveLength(1)
    })
  })
})
