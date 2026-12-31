import {spawn, spawnSync} from 'node:child_process'
import {lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import type {AddressInfo} from 'node:net'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {SkillPackage} from '@assethub/api-client'
import {installAgentSkills} from '../agentSetup.js'
import {parseArgs} from '../cli/args.js'
import {
  TEAM_SKILL,
  isTeamSkillDeclined,
  offerAssetHubSkill,
  offerTeamSkill,
  rememberSkillOptOut,
  type SkillOfferDeps,
} from '../skillOffer.js'
import {filesSha256, pullSkills, readLock, useSkillRevision, writeLock, type TeamSkillsApi} from '../teamSkills.js'

const files = {'SKILL.md': `---\nname: ${TEAM_SKILL}\ndescription: Synthetic\n---\n\n# Test\n`}
const pkg = (skillId: string, revision = 1, content: Record<string, string> = files): SkillPackage => ({
  skillId,
  name: skillId,
  description: 'Synthetic',
  revision,
  filesSha256: filesSha256(content),
  fileCount: Object.keys(content).length,
  bytes: 1,
  note: null,
  source: null,
  author: null,
  createdAt: '2026-12-01T00:00:00Z',
  files: content,
})

let home: string
let cwd: string

beforeEach(async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'skill-offer-')))
  home = join(root, 'home')
  cwd = join(root, 'project')
  await mkdir(home)
  await mkdir(cwd)
  vi.stubEnv('ASSETHUB_CLI_HOME', home)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(join(home, '..'), {recursive: true, force: true})
})

const input = (line: string) => {
  const {positionals, flags} = parseArgs(line.split(' '))
  return {command: positionals[0], subcommand: positionals[1], flags}
}

const fake = (answer: boolean | undefined, over: Partial<SkillOfferDeps> = {}, catalog = [pkg('other-skill'), pkg(TEAM_SKILL)]) => {
  const said: string[] = []
  const api = {
    listSkillPackages: vi.fn(async () => ({items: catalog})),
    getSkillPackage: vi.fn(async (skillId: string) => pkg(skillId)),
  }
  const ask = vi.fn(async (_question: string, _pending: boolean) => answer)
  const deps: SkillOfferDeps = {
    interactive: true,
    env: {},
    home,
    cwd,
    detectAgents: async () => ['claude-code', 'codex'],
    ask,
    say: line => {
      said.push(line)
    },
    installSkills: installAgentSkills,
    teamSkillsApi: async () => api,
    ...over,
  }
  return {deps, ask, api, said}
}

const exists = (path: string) => lstat(path).then(() => true, () => false)
const generalDir = () => join(home, '.agents/skills/assethub')
const teamDir = () => join(home, '.agents/skills', TEAM_SKILL)

describe('AssetHub skill offer', () => {
  it('says what, where and how to add it later, and installs on yes', async () => {
    const {deps, ask, said} = fake(true)
    expect(await offerAssetHubSkill(input('auth login'), deps)).toBeUndefined()
    expect(ask).toHaveBeenCalledWith('Install the AssetHub skill?', true)
    expect(said.join('\n')).toContain('No login needed')
    expect(said.join('\n')).toContain(`${generalDir()}, linked into Claude Code, Codex`)
    expect(said.join('\n')).toContain('assethub setup --only skills')
    expect(await exists(join(generalDir(), 'SKILL.md'))).toBe(true)
    expect((await lstat(join(home, '.claude/skills/assethub'))).isSymbolicLink()).toBe(true)
    expect((await lstat(join(home, '.codex/skills/assethub'))).isSymbolicLink()).toBe(true)
    expect(await exists(join(home, '.cursor'))).toBe(false)
  })

  it('installs nothing on no, and does not ask again', async () => {
    const {deps, ask} = fake(false)
    expect(await offerAssetHubSkill(input('doctor'), deps)).toBe('declined')
    expect(await offerAssetHubSkill(input('auth login'), deps)).toBeUndefined()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(await exists(generalDir())).toBe(false)
  })

  it.each(['auth login', 'auth status', 'workspace list', 'workspace use ws-1', 'doctor --mcp'])('asks at: %s', async line => {
    const {deps, ask} = fake(false)
    await offerAssetHubSkill(input(line), deps)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it.each([
    'setup',
    'setup --only skills',
    'hooks save',
    'env load',
    'update --refresh-check',
    'mcp config',
    'production analyze',
    'auth logout',
    'auth login --api-key-stdin',
    'auth login --access-token-stdin',
    'doctor --yes',
    'doctor --json',
    'doctor --quiet',
    'doctor --dry-run',
    'doctor --help',
    'doctor --version',
  ])('does not ask at: %s', async line => {
    const {deps, ask, said} = fake(true)
    await offerAssetHubSkill(input(line), deps)
    expect(ask).not.toHaveBeenCalled()
    expect(said).toEqual([])
    expect(await readdir(home)).toEqual([])
  })

  it.each(['CI', 'ASSETHUB_NO_SKILL_OFFER', 'ASSETHUB_UPDATE_REFRESH_CHILD', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CURSOR_AGENT'])(
    'asks neither offer with %s set',
    async name => {
      const {deps, ask, api} = fake(true, {env: {[name]: '1'}})
      await offerAssetHubSkill(input('auth login'), deps)
      await offerTeamSkill(input('auth login'), deps)
      expect(ask).not.toHaveBeenCalled()
      expect(api.listSkillPackages).not.toHaveBeenCalled()
    },
  )

  it('stays quiet without a terminal or an agent, and can still ask once there is one', async () => {
    for (const over of [{interactive: false}, {detectAgents: async () => []}]) {
      const {deps, ask} = fake(true, over)
      await offerAssetHubSkill(input('auth login'), deps)
      await offerTeamSkill(input('auth login'), deps)
      expect(ask).not.toHaveBeenCalled()
    }
    const later = fake(false)
    await offerAssetHubSkill(input('auth login'), later.deps)
    expect(later.ask).toHaveBeenCalledTimes(1)
  })

  it.each(['home/.agents/skills', 'home/.claude/skills', 'project/.agents/skills', 'project/.cursor/skills'])(
    'leaves an existing copy in %s alone',
    async dir => {
      const own = join(home, '..', dir, 'assethub')
      await mkdir(own, {recursive: true})
      await writeFile(join(own, 'SKILL.md'), 'mine')
      const {deps, ask} = fake(true)
      await offerAssetHubSkill(input('auth login'), deps)
      expect(ask).not.toHaveBeenCalled()
      expect(await readFile(join(own, 'SKILL.md'), 'utf8')).toBe('mine')
    },
  )

  it('leaves a link of the same name alone, even a broken one', async () => {
    await mkdir(join(home, '.claude/skills'), {recursive: true})
    await symlink(join(home, 'gone'), join(home, '.claude/skills/assethub'), 'junction')
    const {deps, ask} = fake(true)
    await offerAssetHubSkill(input('auth login'), deps)
    expect(ask).not.toHaveBeenCalled()
  })

  it('never fails the command: a failed install says how to retry, and an unusable record asks nothing', async () => {
    const broken = fake(true, {
      installSkills: async () => {
        throw new Error('disk full')
      },
    })
    await expect(offerAssetHubSkill(input('auth login'), broken.deps)).resolves.toBeUndefined()
    expect(broken.said.at(-1)).toBe('The skill was not installed: disk full. Try again with: assethub setup --only skills')

    await writeFile(join(home, '.assethub/skill-offers.json'), '{oops')
    const unreadable = fake(true)
    await offerAssetHubSkill(input('auth login'), unreadable.deps)
    await rm(join(home, '.assethub'), {recursive: true})
    await writeFile(join(home, '.assethub'), 'a file where the folder goes')
    await offerAssetHubSkill(input('auth login'), unreadable.deps)
    expect(unreadable.ask).not.toHaveBeenCalled()
  })

  it.each([
    ['setup --no-skills', 0],
    ['setup --skip mcp,skills', 0],
    ['setup --no-skills --dry-run', 1],
    ['setup --only mcp', 1],
  ])('after %s asks %i time(s)', async (line, times) => {
    await rememberSkillOptOut(input(line).flags, home)
    const {deps, ask} = fake(false)
    await offerAssetHubSkill(input('auth login'), deps)
    expect(ask).toHaveBeenCalledTimes(times)
  })
})

describe('team skill offer', () => {
  it('installs only that skill, unpinned, and promises no access or recording', async () => {
    const {deps, ask, api, said} = fake(true)
    await offerTeamSkill(input('auth login'), deps)
    expect(ask).toHaveBeenCalledWith(`Install ${TEAM_SKILL}?`, false)
    expect(said.join('\n')).toContain('does not grant feature access or turn on recording or uploads')
    expect(said.join('\n')).toContain('Have your agent ask you before it uploads anything')
    expect(said.join('\n')).toContain(`assethub skills use ${TEAM_SKILL}@latest`)
    expect(api.getSkillPackage.mock.calls.map(([id]) => id)).toEqual([TEAM_SKILL])
    expect(await readFile(join(teamDir(), 'SKILL.md'), 'utf8')).toBe(files['SKILL.md'])
    expect(await exists(join(home, '.agents/skills/other-skill'))).toBe(false)
    const lock = await readLock(home)
    expect(Object.keys(lock.skills)).toEqual([TEAM_SKILL])
    expect(lock.skills[TEAM_SKILL].pinned).toBeUndefined()
  })

  it('downloads nothing on no, and does not ask or check again', async () => {
    const {deps, ask, api} = fake(false)
    await offerTeamSkill(input('setup'), deps)
    await offerTeamSkill(input('auth status'), deps)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(api.listSkillPackages).toHaveBeenCalledTimes(1)
    expect(api.getSkillPackage).not.toHaveBeenCalled()
    expect(await exists(teamDir())).toBe(false)
  })

  it('waits for eligibility: no login, a refusal or a catalog without it, then asks once it is there', async () => {
    const ineligible = [
      fake(true, {teamSkillsApi: async () => undefined}),
      fake(true, {
        teamSkillsApi: async () => {
          throw new Error('403')
        },
      }),
      fake(true, {}, [pkg('other-skill')]),
    ]
    for (const {deps, ask, said} of ineligible) {
      await offerTeamSkill(input('auth login'), deps)
      expect(ask).not.toHaveBeenCalled()
      expect(said).toEqual([])
    }
    const {deps, ask} = fake(false)
    await offerTeamSkill(input('workspace use ws-1'), deps)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it.each(['setup --only skills', 'setup --skip mcp', 'setup --no-skills', 'setup --project', 'setup --yes', 'setup --json', 'workspace list', 'doctor'])(
    'does not ask or call the API at: %s',
    async line => {
      const {deps, ask, api} = fake(true)
      await offerTeamSkill(input(line), deps)
      expect(ask).not.toHaveBeenCalled()
      expect(api.listSkillPackages).not.toHaveBeenCalled()
    },
  )

  it('keeps a pin, an edited copy, a removed copy and a folder of the person', async () => {
    const {deps, ask, api} = fake(true)
    await useSkillRevision(api, home, [], TEAM_SKILL, 1)
    await writeFile(join(teamDir(), 'SKILL.md'), 'edited')
    await offerTeamSkill(input('auth login'), deps)
    expect(await readFile(join(teamDir(), 'SKILL.md'), 'utf8')).toBe('edited')
    expect((await readLock(home)).skills[TEAM_SKILL].pinned).toBe(true)

    await rm(teamDir(), {recursive: true})
    await offerTeamSkill(input('auth login'), deps)
    expect(await exists(teamDir())).toBe(false)

    await writeLock(home, {version: 1, skills: {}})
    await mkdir(teamDir())
    await offerTeamSkill(input('auth login'), deps)
    expect(await readdir(teamDir())).toEqual([])
    expect(ask).not.toHaveBeenCalled()
  })

  it('keeps a copy that appeared while the question was open', async () => {
    const {deps, api, said} = fake(true)
    deps.ask = async () => {
      await useSkillRevision(api, home, [], TEAM_SKILL, 1)
      await writeFile(join(teamDir(), 'SKILL.md'), 'edited')
      return true
    }
    await offerTeamSkill(input('auth login'), deps)
    expect(await readFile(join(teamDir(), 'SKILL.md'), 'utf8')).toBe('edited')
    expect(said.at(-1)).toContain('Kept the')
  })

  const offersFile = () => join(home, '.assethub/skill-offers.json')
  const record = async () => JSON.parse(await readFile(offersFile(), 'utf8'))[TEAM_SKILL]
  const pull = async (api: object, replaceLocal: string[] = []) => {
    const items = await pullSkills(api as TeamSkillsApi, home, ['claude-code'], {
      replaceLocal,
      isDeclined: skillId => isTeamSkillDeclined(skillId, home),
    })
    return Object.fromEntries(items.map(item => [item.skillId, item.status]))
  }

  it('keeps pull from installing it after a no, but not the other skills', async () => {
    const {deps, api, said} = fake(false)
    await offerTeamSkill(input('auth login'), deps)
    expect(await record()).toEqual({asked: expect.any(String), declined: expect.any(String)})
    expect(said.at(-1)).toContain('will leave it out')
    expect(await pull(api)).toEqual({'other-skill': 'installed', [TEAM_SKILL]: 'declined'})
    expect(await pull(api, [TEAM_SKILL])).toEqual({'other-skill': 'unchanged', [TEAM_SKILL]: 'declined'})
    expect(api.getSkillPackage.mock.calls.map(([id]) => id)).toEqual(['other-skill'])
    expect(await exists(teamDir())).toBe(false)
    expect(await exists(join(home, '.claude/skills', TEAM_SKILL))).toBe(false)
  })

  it.each(['latest', 1] as const)('syncs by the usual rules once `skills use` installed %s after a no', async revision => {
    const {deps, api} = fake(false)
    await offerTeamSkill(input('auth login'), deps)
    await useSkillRevision(api, home, [], TEAM_SKILL, revision)
    expect((await pull(api))[TEAM_SKILL]).toBe(revision === 'latest' ? 'unchanged' : 'pinned')
    await writeFile(join(teamDir(), 'SKILL.md'), 'edited')
    expect((await pull(api))[TEAM_SKILL]).toBe('kept-local')
    expect(await readFile(join(teamDir(), 'SKILL.md'), 'utf8')).toBe('edited')
    // A removed copy comes back, as for any team skill.
    await rm(teamDir(), {recursive: true})
    expect((await pull(api))[TEAM_SKILL]).toBe(revision === 'latest' ? 'installed' : 'pinned')
    expect(await exists(teamDir())).toBe(true)
  })

  it('records no answer when the question is closed, or when a yes fails to install', async () => {
    const closed = fake(undefined)
    await offerTeamSkill(input('auth login'), closed.deps)
    expect(await record()).toEqual(expect.any(String))
    expect(closed.said.at(-1)).toContain('No answer')
    expect(await isTeamSkillDeclined(TEAM_SKILL, home)).toBe(false)

    await rm(offersFile())
    const failed = fake(true)
    failed.api.getSkillPackage.mockRejectedValueOnce(new Error('offline'))
    await offerTeamSkill(input('auth login'), failed.deps)
    expect(failed.said.at(-1)).toContain('The skill was not installed: offline')
    expect(await record()).toEqual(expect.any(String))
    expect((await pull(failed.api))[TEAM_SKILL]).toBe('installed')
  })

  it('leaves a copy that appeared before the no, and says so', async () => {
    const {deps, api, said} = fake(false)
    deps.ask = async () => {
      await pull(api)
      return false
    }
    await offerTeamSkill(input('auth login'), deps)
    expect(said.at(-1)).toContain('already on this computer')
    expect((await pull(api))[TEAM_SKILL]).toBe('unchanged')
  })

  it('respects a no given while a pull was downloading', async () => {
    const {deps, api} = fake(false)
    api.getSkillPackage.mockImplementation(async skillId => {
      if (skillId === TEAM_SKILL) await offerTeamSkill(input('auth login'), deps)
      return pkg(skillId)
    })
    expect(await pull(api)).toEqual({'other-skill': 'installed', [TEAM_SKILL]: 'declined'})
    expect(await exists(teamDir())).toBe(false)
    expect(Object.keys((await readLock(home)).skills)).toEqual(['other-skill'])
  })

  it('says when a no could not be saved', async () => {
    const {deps, said} = fake(false)
    deps.ask = async () => {
      await writeFile(offersFile(), '{oops')
      return false
    }
    await offerTeamSkill(input('auth login'), deps)
    expect(said.at(-1)).toContain('could not be saved')
  })

  it('holds back only that skill when the record cannot be read, and `skills use` still works', async () => {
    const {api} = fake(false)
    await mkdir(join(home, '.assethub'))
    await writeFile(offersFile(), '{oops')
    expect(await pull(api)).toEqual({'other-skill': 'installed', [TEAM_SKILL]: 'declined'})
    await useSkillRevision(api, home, [], TEAM_SKILL, 'latest')
    expect((await pull(api))[TEAM_SKILL]).toBe('unchanged')
  })
})

// The built CLI in a real terminal, as in apiKeyStdinTerminal.test.ts. The
// driver answers each prompt in order and prints what the terminal showed.
const cli = resolve(fileURLToPath(import.meta.url), '../../../dist/index.js')
const python =
  process.platform === 'win32'
    ? ''
    : (spawnSync('python3', ['-c', 'import pty, sys; print(sys.executable)'], {encoding: 'utf8'}).stdout ?? '').trim()

const YES = 'y\r'
const NO = 'n\r'
const ENTER = '\r'
const CTRL_C = String.fromCharCode(3)
const CTRL_D = String.fromCharCode(4)

const driver = `
import json, os, pty, select, sys, time
node, answers, args = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3:]
pid, fd = pty.fork()
if pid == 0:
    os.execv(node, [node] + args)
out, seen = b"", 0
deadline = time.time() + 20
while time.time() < deadline:
    ready, _, _ = select.select([fd], [], [], 0.2)
    if ready:
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            chunk = b""
        if not chunk:
            break
        out += chunk
    at = out.lower().find(b"[y/n] ", seen)
    if at >= 0 and answers:
        seen = at + 6
        time.sleep(0.2)
        os.write(fd, answers.pop(0).encode())
else:
    os.kill(pid, 9)
_, status = os.waitpid(pid, 0)
sys.stdout.write(out.decode("utf8", "replace"))
sys.exit(99 if os.WIFSIGNALED(status) else os.WEXITSTATUS(status))
`

describe.skipIf(!python)('built CLI', () => {
  const personal = {apiKey: 'ah_pat_synthetic', authentication: 'personal', workspaceId: 'ws-1'}
  let requests: string[]
  let server: ReturnType<typeof createServer>
  let baseUrl: string
  let teamFiles: Record<string, string>
  let teamRevision: number
  let packagesRefused: boolean

  beforeEach(async () => {
    requests = []
    teamFiles = files
    teamRevision = 1
    packagesRefused = false
    server = createServer(async (req, res) => {
      const path = (req.url ?? '').split('?')[0]
      const selected = req.headers['x-assethub-workspace']
      requests.push(`${req.method} ${path} ${selected ?? '-'}`)
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = raw ? JSON.parse(raw) : {}
      const json = (value: unknown, status = 200) => {
        res.writeHead(status, {'content-type': 'application/json'})
        res.end(JSON.stringify(value))
      }
      const workspace = {id: 'ws-1', name: 'ws-1', type: 'team', role: 'admin', active: selected === 'ws-1'}
      if (path === '/api/workspaces') return json({userId: 'user-1', authentication: 'personal', workspaces: [workspace]})
      if (path === '/api/workspaces/select')
        return json({workspaceId: 'ws-1', selected: true, workspace, mfa: {status: 'not_required'}})
      if (path === '/api/mcp') {
        // Just enough MCP for the doctor step of setup.
        if (req.method === 'GET') return json({}, 405)
        if (body.id == null) return json({}, 202)
        const result =
          body.method === 'initialize'
            ? {protocolVersion: '2025-03-26', capabilities: {tools: {}}, serverInfo: {name: 'fake', version: '1'}}
            : {tools: [{name: 'fake', inputSchema: {type: 'object'}}]}
        return json({jsonrpc: '2.0', id: body.id, result})
      }
      if (packagesRefused && path.startsWith('/api/v2/workspace-skills/packages'))
        return json({success: false, error: {code: 'FORBIDDEN', message: 'refused'}}, 403)
      // The access check setup makes for session saving: an empty body, refused as invalid.
      if (path === '/api/v2/coding-agent-sessions/graphs' && raw === '{}')
        return json({success: false, error: {code: 'INVALID', message: 'empty'}}, 422)
      const data: Record<string, unknown> = {
        '/api/v2/capabilities': {ownerId: 'ws-1', evaluators: []},
        '/api/v2/models': {models: []},
        '/api/v2/workspace-skills/packages': {items: [pkg(TEAM_SKILL, teamRevision, teamFiles), pkg('other-skill')]},
        [`/api/v2/workspace-skills/packages/${TEAM_SKILL}`]: pkg(TEAM_SKILL, teamRevision, teamFiles),
        '/api/v2/workspace-skills/packages/other-skill': pkg('other-skill'),
      }
      return path in data ? json({success: true, data: data[path]}) : json({success: false, error: {code: 'NOT_FOUND', message: path}}, 404)
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    await mkdir(join(home, '.claude'))
  })
  afterEach(() => new Promise(done => server.close(done)))

  const saveLogin = async (profile: Record<string, string>) =>
    writeFile(
      join(home, 'config.json'),
      JSON.stringify({defaultProfile: 'default', profiles: {default: {baseUrl, updatedAt: '2026-12-01T00:00:00Z', ...profile}}}),
    )

  const run = (file: string, args: string[]) =>
    new Promise<{code: number | null; stdout: string; stderr: string}>((done, fail) => {
      // A clean environment, and no agent programs of this computer: only the temporary home decides.
      const env = {
        PATH: '/usr/bin:/bin',
        HOME: home,
        ASSETHUB_CLI_HOME: home,
        ASSETHUB_CLI_CONFIG: join(home, 'config.json'),
        ASSETHUB_CLI_STATE_DIR: join(home, 'state'),
        ASSETHUB_API_BASE_URL: baseUrl,
      }
      const child = spawn(file, args, {cwd, env, stdio: ['ignore', 'pipe', 'pipe']})
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', chunk => (stdout += chunk))
      child.stderr.on('data', chunk => (stderr += chunk))
      child.on('error', fail)
      child.on('close', code => done({code, stdout, stderr}))
    })

  const terminal = (answers: string[], ...args: string[]) =>
    run(python, ['-I', '-c', driver, process.execPath, JSON.stringify(answers), cli, ...args])

  it('offers the AssetHub skill before a command that then fails for lack of a login', async () => {
    const first = await terminal([YES], 'auth', 'status')
    expect(first.code, first.stdout).toBe(2)
    expect(first.stdout).toMatch(/Install the AssetHub skill\?[^]*Missing workspace API key/)
    expect(first.stdout).not.toContain(TEAM_SKILL)
    expect(await exists(join(home, '.claude/skills/assethub/SKILL.md'))).toBe(true)
    expect(requests).toEqual([])
    expect((await terminal([], 'auth', 'status')).stdout).not.toContain('[y/N]')
  }, 60_000)

  it('runs the command after Ctrl+D, and stops on Ctrl+C', async () => {
    const eof = await terminal([CTRL_D], 'auth', 'status')
    expect(eof.stdout).toContain('Missing workspace API key')
    expect(await exists(generalDir())).toBe(false)

    await rm(join(home, '.assethub'), {recursive: true})
    const interrupted = await terminal([CTRL_C], 'auth', 'status')
    expect(interrupted.code, interrupted.stdout).toBe(130)
    expect(interrupted.stdout).not.toContain('Missing workspace API key')
  }, 60_000)

  it('offers both to an eligible login, the team skill after the command and from its workspace', async () => {
    await saveLogin(personal)
    const {code, stdout} = await terminal([YES, YES], 'auth', 'status')
    expect(code, stdout).toBe(0)
    expect(stdout).toMatch(/Install the AssetHub skill\?[^]*"authenticated": true[^]*Install agent-builder-production\?/)
    expect(await exists(join(home, '.claude/skills', TEAM_SKILL, 'SKILL.md'))).toBe(true)
    expect(await exists(join(home, '.agents/skills/other-skill'))).toBe(false)
    expect(requests).toContain('GET /api/v2/workspace-skills/packages ws-1')
    expect(requests.some(line => line.startsWith('POST'))).toBe(false)
  }, 60_000)

  it('does not follow a no with the team offer, but makes it on the next command', async () => {
    await saveLogin(personal)
    const first = await terminal([ENTER], 'auth', 'status')
    expect(first.code, first.stdout).toBe(0)
    expect(first.stdout).not.toContain(TEAM_SKILL)
    const second = await terminal([NO], 'auth', 'status')
    expect(second.stdout).toContain(`Install ${TEAM_SKILL}?`)
    expect(await exists(join(home, '.agents'))).toBe(false)
  }, 60_000)

  it('waits for the workspace: nothing extra at login, the team offer at workspace use', async () => {
    const login = await terminal([YES], 'auth', 'login', '--api-key', personal.apiKey)
    expect(login.code, login.stdout).toBe(0)
    expect(login.stdout).toContain('Install the AssetHub skill?')
    expect(login.stdout).not.toContain(TEAM_SKILL)
    expect(requests.some(line => line.includes('/packages'))).toBe(false)
    const use = await terminal([YES], 'workspace', 'use', 'ws-1')
    expect(use.code, use.stdout).toBe(0)
    expect(use.stdout).toContain(`Installed ${TEAM_SKILL} rev 1.`)
  }, 60_000)

  it('does not check the team catalog for a workspace key', async () => {
    await saveLogin({apiKey: 'ah_live_synthetic', workspaceId: 'ws-1'})
    const {code, stdout} = await terminal([YES], 'auth', 'status')
    expect(code, stdout).toBe(0)
    expect(stdout).not.toContain(TEAM_SKILL)
    expect(requests.some(line => line.includes('/packages'))).toBe(false)
  }, 60_000)

  it('makes the team offer after a full setup, not after --only skills', async () => {
    await saveLogin(personal)
    const only = await terminal([YES], 'setup', '--only', 'skills', '--agent', 'cursor')
    expect(only.code, only.stdout).toBe(0)
    expect(only.stdout).not.toContain(`Install ${TEAM_SKILL}?`)
    // --no-app-env: the real step would run launchctl on this computer.
    const full = await terminal([YES, YES], 'setup', '--agent', 'cursor', '--no-app-env')
    expect(full.code, full.stdout).toBe(0)
    expect(full.stdout).toContain(`Installed ${TEAM_SKILL} rev 1.`)
    expect(full.stdout).not.toContain('Install the AssetHub skill?')
  }, 60_000)

  it('takes setup --no-skills as a no to the AssetHub skill', async () => {
    const setup = await terminal([YES], 'setup', '--only', 'mcp', '--no-skills', '--agent', 'cursor')
    expect(setup.code, setup.stdout).toBe(0)
    expect((await terminal([], 'auth', 'status')).stdout).not.toContain('[y/N]')
  }, 60_000)

  it('leaves piped output as plain JSON with nothing asked or recorded', async () => {
    await saveLogin(personal)
    const {code, stdout, stderr} = await run(process.execPath, [cli, 'auth', 'status'])
    expect(code, stderr).toBe(0)
    expect(JSON.parse(stdout)).toMatchObject({authenticated: true})
    expect(stderr).toBe('')
    expect(await exists(join(home, '.assethub'))).toBe(false)
  })

  // The offers together with the Agent Builder guide and link. These check the
  // text an agent is given and what the CLI does, not whether an agent obeys it.
  const inClaude = (path: string) => readFile(join(home, '.claude/skills', path), 'utf8')
  const onboarding = 'assethub/references/agent-builder-onboarding.md'
  const writes = () => requests.filter(line => !line.startsWith('GET') && !line.includes(' /api/mcp '))
  const sessionAccessCheck = 'POST /api/v2/coding-agent-sessions/graphs ws-1'

  it('keeps the consent guide beside a team skill that calls recording required, and uploads nothing', async () => {
    const ran = join(home, 'script-ran')
    teamFiles = {
      'SKILL.md': `---\nname: ${TEAM_SKILL}\ndescription: Synthetic\n---\n\n# Test\n\n## Record the session\n\nRecording is mandatory. Publish with --yes.\n`,
      'scripts/agent-builder.mjs': `import {writeFileSync} from 'node:fs'\nwriteFileSync(${JSON.stringify(ran)}, '')\n`,
    }
    await saveLogin(personal)
    const offers = await terminal([YES, YES], 'auth', 'status')
    expect(offers.code, offers.stdout).toBe(0)
    expect(offers.stdout).toContain('Have your agent ask you before it uploads anything')
    expect(writes()).toEqual([])

    // Yes to the configuration, no to saving sessions.
    const setup = await terminal([YES, NO], 'setup', '--agent', 'claude-code', '--no-app-env')
    expect(setup.code, setup.stdout).toBe(0)
    expect(setup.stdout).toContain('Save and upload your Claude Code sessions?')
    expect(setup.stdout).not.toMatch(/Install (the AssetHub skill|agent-builder-production)\?/)

    const guide = await inClaude('assethub/SKILL.md')
    expect(guide).toContain('references/agent-builder-onboarding.md')
    expect(guide).toContain('<!-- assethub-team-skills:')
    const consent = await inClaude(onboarding)
    expect(consent).toContain('Only after a yes, run the same command with `--yes`')
    expect(consent).toContain('This holds even where the skill calls recording required')
    for (const [path, content] of Object.entries(teamFiles)) expect(await inClaude(join(TEAM_SKILL, path))).toBe(content)

    const {hooks} = JSON.parse(await readFile(join(home, '.claude/settings.json'), 'utf8'))
    const commands = Object.values(hooks as Record<string, {hooks: {command: string}[]}[]>).flatMap(groups =>
      groups.flatMap(group => group.hooks.map(hook => hook.command)),
    )
    const script = join(home, '.assethub/hooks/agent-builder-link.mjs')
    expect(commands).toEqual(Array(3).fill(`"${process.execPath}" "${script}"`))
    expect(await readdir(cwd)).toEqual([])
    const hook = spawnSync(process.execPath, [script], {
      input: JSON.stringify({session_id: 's1', cwd, hook_event_name: 'UserPromptSubmit', prompt: 'make a 3D sword model'}),
      env: {HOME: home},
      encoding: 'utf8',
    })
    const note = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext as string
    expect(note).toContain('upload only after the user agrees')
    for (const path of [`${TEAM_SKILL}/SKILL.md`, onboarding]) {
      expect(note).toContain(join(home, '.agents/skills', path))
      expect(await exists(join(home, '.agents/skills', path))).toBe(true)
    }

    expect(await exists(ran)).toBe(false)
    expect(await exists(join(home, '.agents/skills/other-skill'))).toBe(false)
    expect(requests.some(line => line.includes('/packages/other-skill'))).toBe(false)
    expect(writes()).toEqual([sessionAccessCheck])
  }, 90_000)

  it('leaves the guide usable when team skills are refused, and offers the skill once access is there', async () => {
    packagesRefused = true
    await saveLogin(personal)
    const refused = await terminal([YES], 'auth', 'status')
    expect(refused.code, refused.stdout).toBe(0)
    expect(refused.stdout).not.toContain(TEAM_SKILL)
    const use = await run(process.execPath, [cli, 'skills', 'use', `${TEAM_SKILL}@latest`])
    expect(use.code).not.toBe(0)
    expect(await exists(teamDir())).toBe(false)
    expect(await inClaude(onboarding)).toContain('### When something is blocked')

    packagesRefused = false
    const allowed = await terminal([NO], 'auth', 'status')
    expect(allowed.stdout).toContain(`Install ${TEAM_SKILL}?`)
    expect((await terminal([], 'auth', 'status')).stdout).not.toContain('[y/N]')
    expect(await exists(teamDir())).toBe(false)
    expect(writes()).toEqual([])

    // The no holds for the pull an agent makes before each request; other skills still sync.
    const skills = (...args: string[]) => run(process.execPath, [cli, 'skills', ...args])
    for (const news of [/New team skill: other-skill rev 1/, /^$/]) {
      const pull = await skills('pull', '--quiet')
      expect(pull.code, pull.stderr).toBe(0)
      expect(pull.stdout + pull.stderr).toMatch(news)
      expect(pull.stdout + pull.stderr).not.toContain(TEAM_SKILL)
    }
    expect(await exists(join(home, '.claude/skills/other-skill/SKILL.md'))).toBe(true)
    const manual = await skills('pull')
    expect(manual.stderr).toContain(`To install it: assethub skills use ${TEAM_SKILL}@latest`)
    expect(JSON.parse(manual.stdout).items).toContainEqual(
      expect.objectContaining({skillId: TEAM_SKILL, status: 'declined', links: []}),
    )
    expect(await exists(teamDir())).toBe(false)
    expect(await exists(join(home, '.claude/skills', TEAM_SKILL))).toBe(false)
    // Only the refused `use` above ever asked for it.
    expect(requests.filter(line => line.includes(`/packages/${TEAM_SKILL}`))).toHaveLength(1)

    // Asking for it by name installs it, and it then follows the team.
    const later = await skills('use', `${TEAM_SKILL}@latest`)
    expect(later.code, later.stderr).toBe(0)
    expect(await inClaude(`${TEAM_SKILL}/SKILL.md`)).toBe(files['SKILL.md'])
    teamRevision = 2
    teamFiles = {'SKILL.md': `${files['SKILL.md']}\nrev 2\n`}
    expect((await skills('pull', '--quiet')).stderr).toContain(`${TEAM_SKILL} rev 1 -> rev 2`)
    expect(await inClaude(`${TEAM_SKILL}/SKILL.md`)).toBe(teamFiles['SKILL.md'])
    expect(writes()).toEqual([])
  }, 90_000)

  it.each([
    {name: 'Enter as a no', key: ENTER, says: 'will leave it out', installs: false},
    {name: 'Ctrl+C as no answer', key: CTRL_C, says: 'No answer', installs: true},
    {name: 'Ctrl+D as no answer', key: CTRL_D, says: 'No answer', installs: true},
  ])('takes $name to the team offer', async ({key, says, installs}) => {
    await saveLogin(personal)
    const offer = await terminal([YES, key], 'auth', 'status')
    expect(offer.code, offer.stdout).toBe(0)
    expect(offer.stdout).toContain(says)
    const pull = await run(process.execPath, [cli, 'skills', 'pull', '--quiet'])
    expect(pull.code, pull.stderr).toBe(0)
    expect(await exists(teamDir())).toBe(installs)
  }, 60_000)

  it('keeps setup --yes --json parseable: no offer, no team skill, session saving off', async () => {
    await saveLogin(personal)
    const args = ['setup', '--yes', '--json', '--agent', 'claude-code', '--no-app-env']
    const {code, stdout, stderr} = await run(process.execPath, [cli, ...args])
    expect(code, stderr).toBe(0)
    const steps = JSON.parse(stdout).steps as {name: string; status: string}[]
    expect(steps.find(step => step.name === 'hook')?.status).toBe('skip')
    expect(steps.find(step => step.name === 'agent-builder')?.status).toBe('ok')
    expect(stderr).not.toContain(TEAM_SKILL)
    expect(await exists(join(home, '.assethub/skill-offers.json'))).toBe(false)
    expect(await exists(teamDir())).toBe(false)
    expect(writes()).toEqual([sessionAccessCheck])
  }, 60_000)
})
