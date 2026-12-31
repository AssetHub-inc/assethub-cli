import {execFile, spawn} from 'node:child_process'
import {appendFile, mkdir, mkdtemp, readdir, rm, utimes, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import type {RecordedActivity} from '../agentDev/activity.js'
import {type AgentDevDeps, commandAgentDev, openLocalPreview, stopActiveAgentDev} from '../agentDev/command.js'
import {type ConnectionState, followActivity, obtainToken} from '../agentDev/connection.js'
import {claudeProjectSlug} from '../agentDev/discover.js'
import * as activityServer from '../agentDev/server.js'
import * as activityStore from '../agentDev/store.js'
import {SCRIPT_DIR, SECRET, claude, codex, jsonl, until} from './agentDevFixtures.js'

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url))

let root: string
let home: string
let cwd: string
let path: string
let running: Promise<void> | undefined

const put = async (file: string, content: string): Promise<string> => {
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content)
  return file
}
const linkIn = (text: string): string | undefined => /http:\/\/127\.0\.0\.1:\d+\/#token=\S+/.exec(text)?.[0]

/** Run the command with everything that reaches the person or the browser replaced. */
const run = (args: string[], deps: AgentDevDeps = {}) => {
  const said: string[] = []
  const links: string[] = []
  const opened: string[] = []
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected question')
  }
  const done = commandAgentDev(args, {
    home,
    cwd,
    env: {},
    interactive: true,
    prompt: unexpected,
    confirm: unexpected,
    openBrowser: url => void opened.push(url),
    write: text => void said.push(text),
    writeLink: text => void links.push(text),
    scriptDir: SCRIPT_DIR,
    ...deps,
  })
  running = done.catch(() => {})
  return {done, opened, links, said: () => said.join('')}
}

/** Open a link the way the page does. */
const watch = async (link: string) => {
  const {origin, hash} = new URL(link)
  const token = await obtainToken({fragment: hash, storage: {getItem: () => null, setItem: () => {}}, origin})
  const states: ConnectionState[] = []
  const texts: string[] = []
  const done = followActivity({
    token: token ?? '',
    origin,
    onState: state => states.push(state),
    onEvent: ({event, data}) => {
      if (event === 'activity') texts.push(...(data as RecordedActivity[]).map(({text}) => text))
    },
  })
  return {token, states, texts, done}
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ah-agent-dev-command-'))
  home = join(root, 'home')
  cwd = join(root, 'project')
  path = join(root, 'session.jsonl')
  await mkdir(home)
  await mkdir(cwd)
  await writeFile(path, jsonl(claude(cwd).prompt('first prompt')))
})
afterEach(async () => {
  stopActiveAgentDev()
  await running
  running = undefined
  vi.restoreAllMocks()
  await rm(root, {recursive: true, force: true})
})

describe('consent', () => {
  it('does not start a viewer if the person stops while opening storage', async () => {
    const open = activityStore.openActivityStore
    vi.spyOn(activityStore, 'openActivityStore').mockImplementationOnce(async options => {
      const store = await open(options)
      stopActiveAgentDev()
      return store
    })
    const server = vi.spyOn(activityServer, 'startActivityServer')
    const command = run(['--file', path, '--yes'])
    await command.done
    expect(server).not.toHaveBeenCalled()
    expect(command.opened).toEqual([])
    expect(command.links).toEqual([])
  })

  it('closes the server without recording or opening a link if stopped while binding', async () => {
    const start = activityServer.startActivityServer
    const close = vi.fn()
    vi.spyOn(activityServer, 'startActivityServer').mockImplementationOnce(async options => {
      const server = await start(options)
      stopActiveAgentDev()
      return {
        ...server,
        close: async () => {
          close()
          await server.close()
        },
      }
    })
    const command = run(['--file', path, '--yes'])
    await command.done
    expect(close).toHaveBeenCalledOnce()
    expect(command.opened).toEqual([])
    expect(command.links).toEqual([])
  })

  it.each<[string[], AgentDevDeps, string]>([
    [['--file', 'session.jsonl'], {interactive: false}, 'needs your agreement'],
    [[], {interactive: false}, 'needs your agreement'],
    [['--yes'], {}, '--yes needs --file'],
    [['--client', 'cursor'], {}, '--client must be claude or codex'],
    [['--file', ' '], {}, '--file needs a path'],
    [['--upload'], {}, "Unknown option '--upload'"],
  ])('refuses %j before recording anything', async (args, deps, message) => {
    await expect(run(args, deps).done).rejects.toThrow(message)
    expect(await readdir(home)).toEqual([])
  })

  it('says what is copied, where, and that separate hooks can still upload; no records nothing', async () => {
    const confirm = vi.fn(async () => {
      // Nothing is running yet, so Ctrl+C here simply ends the command.
      expect(stopActiveAgentDev()).toBe(false)
      return false
    })
    const command = run(['--file', path], {confirm})
    await command.done
    expect(confirm).toHaveBeenCalledOnce()
    expect(command.said()).toContain(join(home, '.assethub', 'agent-dev'))
    expect(command.said()).toContain('This command uploads nothing.')
    expect(command.said()).toMatch(/Session hooks you set up separately \(assethub hooks\) can still\s+upload this session/)
    expect(command.said()).toContain('masking cannot catch everything')
    expect(command.said()).toContain('Nothing was recorded.')
    expect(command.said()).not.toContain('first prompt')
    expect([command.links, command.opened, await readdir(home)]).toEqual([[], [], []])
  })

  it('asks about the one session that was chosen, and shows no control characters', async () => {
    const older = await put(
      join(home, '.claude/projects', claudeProjectSlug(cwd), 'a.jsonl'),
      jsonl(claude(cwd, 'older\u001b[2J\u202e').prompt('hello')),
    )
    await utimes(older, new Date(1000), new Date(1000))
    await put(join(home, '.codex/sessions/2026/01/01/rollout-b.jsonl'), jsonl(codex(cwd, 'newer').meta()))
    const command = run([], {prompt: async () => '2', confirm: async () => false})
    await command.done
    const [list, question] = command.said().split('Record this one session?')
    expect(list).toMatch(/1\) Codex.*session newer\n.*2\) Claude Code.*session older/)
    expect(question).toContain('session older?[2J?')
    expect(question).not.toContain('newer')
    expect(command.said()).not.toMatch(/[\u001b\u202e]/)
    for (const answer of ['', '0', '3', 'y'])
      await expect(run([], {prompt: async () => answer}).done).rejects.toThrow('No session chosen')
    await expect(run([], {cwd: root}).done).rejects.toThrow('No Claude Code or Codex session was started in this folder')
    expect((await readdir(home)).sort()).toEqual(['.claude', '.codex'])
  })
})

describe('running', () => {
  it('rejects a different session before opening the store', async () => {
    const cmd = run(['--file', path, '--yes'], {env: {ASSETHUB_PREVIEW_SESSION: 'other'}})
    await expect(cmd.done).rejects.toThrow('Session changed')
    expect(cmd.links).toEqual([])
  })

  it('keeps the one-time code out of the browser arguments', async () => {
    const url = 'http://127.0.0.1:4321/#launch=private'
    await openLocalPreview(url, async arg => {
      expect(arg).not.toContain('#launch=')
      const file = fileURLToPath(arg)
      expect(await (await import('node:fs/promises')).readFile(file, 'utf8')).toContain(url)
      await rm(dirname(file), {recursive: true})
    })
  })

  it('opens a single-use link, streams live, stops cleanly and resumes', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch')
    const listeners = process.listenerCount('SIGTERM')
    const command = run(['--file', path], {confirm: async () => true})
    await until(() => command.opened.length === 1, 'the browser launch')
    expect(command.opened[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#launch=/)
    const page = await watch(command.opened[0])
    expect(command.links).toEqual([`${new URL(command.opened[0]).origin}/#token=${page.token}\n`])
    expect(command.said()).not.toContain(String(page.token))
    expect((await watch(command.opened[0])).token).toBeUndefined()

    await until(() => page.texts.length === 1, 'the recorded prompt')
    await appendFile(path, jsonl(claude(cwd).reply(`the key is ${SECRET}`)))
    await until(() => page.texts.length === 2, 'the live reply')
    expect(page.texts).toEqual(['first prompt', 'the key is [REDACTED]'])

    expect(stopActiveAgentDev()).toBe(true)
    await command.done
    await page.done
    expect(page.states).toEqual(['connecting', 'live', 'stopped'])
    expect(command.said()).toContain('Recording stopped. It is saved in ')
    // A second Ctrl+C is not swallowed.
    expect(stopActiveAgentDev()).toBe(false)
    expect(process.listenerCount('SIGTERM')).toBe(listeners)
    for (const [url] of fetched.mock.calls) expect(String(url)).toMatch(/^http:\/\/127\.0\.0\.1:/)

    await appendFile(path, jsonl(claude(cwd).reply('while it was off')))
    const again = run(['--file', path, '--yes', '--no-open'], {interactive: false})
    await until(() => again.links.length === 1, 'the second link')
    const resumed = await watch(again.links[0].trim())
    await until(() => resumed.texts.length === 3, 'the whole recording')
    expect(resumed.texts).toEqual(['first prompt', 'the key is [REDACTED]', 'while it was off'])
    expect(again.opened).toEqual([])
  })

  it('goes on when the browser cannot be opened', async () => {
    const openBrowser = vi.fn(async () => {
      throw new Error('no browser')
    })
    const command = run(['--file', path, '--yes'], {openBrowser})
    await until(() => openBrowser.mock.calls.length === 1, 'the browser launch')
    const page = await watch(command.links[0].trim())
    await until(() => page.texts.length === 1, 'the recorded prompt')
    stopActiveAgentDev()
    await command.done
  })
})

describe('installed command', () => {
  const env = (): NodeJS.ProcessEnv => ({PATH: process.env.PATH, HOME: home, ASSETHUB_CLI_HOME: home, ASSETHUB_NO_UPDATE_CHECK: '1'})
  const cli = (...args: string[]): Promise<{code: number; stdout: string; stderr: string}> =>
    promisify(execFile)(process.execPath, [CLI, ...args], {cwd, env: env()}).then(
      result => ({code: 0, ...result}),
      (error: {code: number; stdout: string; stderr: string}) => error,
    )

  it.each(['SIGINT', 'SIGTERM'] as const)('needs no login, changes nothing else in the home folder, and stops on %s', async signal => {
    const child = spawn(process.execPath, [CLI, 'agent', 'dev', '--file', path, '--yes', '--no-open'], {cwd, env: env()})
    const exited = new Promise<number | null>(resolve => child.once('close', resolve))
    try {
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', chunk => {
        stdout += String(chunk)
      })
      child.stderr.on('data', chunk => {
        stderr += String(chunk)
      })
      await until(() => stdout.endsWith('\n') && linkIn(stdout), 'the link')
      const page = await watch(linkIn(stdout) ?? '')
      await until(() => page.texts.length === 1, 'the recorded prompt')
      child.kill(signal)
      expect(await exited).toBe(0)
      await page.done
      expect(page.states.at(-1)).toBe('stopped')
      // Only the link, so a script can read it.
      expect(stdout).toBe(`${linkIn(stdout)}\n`)
      expect(stderr).toContain('Recording stopped.')
      expect(stderr).not.toContain('Warning')
      expect(await readdir(home)).toEqual(['.assethub'])
      expect(await readdir(join(home, '.assethub'))).toEqual(['agent-dev'])
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('answers only `agent dev`; other agent commands take the usual path', async () => {
    const help = await cli('agent', 'dev', '--help')
    expect(help.code).toBe(0)
    expect(help.stdout).toMatch(/^Usage: assethub agent dev /)
    expect(help.stdout).toContain('session hooks you set up separately can still upload')
    expect(await readdir(home)).toEqual([])
    for (const args of [['agent'], ['agent', 'run'], ['agent', 'bench']]) {
      expect((await cli(...args, '--help')).stdout).toMatch(/^AssetHub CLI/)
      expect((await cli(...args)).stderr).not.toContain('agent dev')
    }
  })
})
