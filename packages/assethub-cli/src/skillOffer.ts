/**
 * One-time offers to install an agent skill, made in a person's first
 * interactive commands. Installing the CLI wires no agent, so without these
 * only people who run `assethub setup` get the skill.
 *
 * - `assethub`, the bundled guide: before the command, no login needed.
 * - `agent-builder-production`, a team skill: after the command, only for a
 *   personal login whose selected workspace lists it.
 *
 * Each is asked at most once per computer and defaults to no. A no to the team
 * skill also keeps `skills pull` from installing it; `skills use` still does.
 * Nothing here may fail or change the command the person ran.
 */
import {lstat, mkdir, readFile, rename, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {pid, stderr, stdin, stdout} from 'node:process'
import {createInterface} from 'node:readline'
import {createAssetHubClient} from '@assethub/api-client'
import {AGENT_SPECS, agentSpec, canonicalSkillDir, cliHome, installAgentSkills, type AgentId} from './agentSetup.js'
import {getFlagValues, hasFlag} from './cli/args.js'
import {isPersonalProfile, resolveAuth} from './cli/auth.js'
import type {Flags} from './cli/types.js'
import {defaultFileDeps} from './setupCommand.js'
import {readLock, teamSkillsDir, useSkillRevision, type TeamSkillsApi} from './teamSkills.js'
import {REFRESH_CHILD_ENV} from './updateNotice.js'

const GENERAL_SKILL = 'assethub'
export const TEAM_SKILL = 'agent-builder-production'

// Short account and status commands only: never in front of paid or long work.
const GENERAL_TRIGGERS = ['auth login', 'auth status', 'workspace list', 'workspace use', 'doctor']
// Where a login or workspace, and so eligibility, may just have changed.
const TEAM_TRIGGERS = ['auth login', 'auth status', 'workspace use', 'setup']

/** Automation, previews, and a stdin that carries a credential. */
const QUIET_FLAGS = ['yes', 'json', 'quiet', 'dry-run', 'help', 'version', 'api-key-stdin', 'access-token-stdin']
/** CI, the background update, and coding agents, which may run commands in a terminal nobody answers. */
const QUIET_ENV = ['CI', 'ASSETHUB_NO_SKILL_OFFER', REFRESH_CHILD_ENV, 'CLAUDECODE', 'CODEX_THREAD_ID', 'CURSOR_AGENT']

export type SkillOfferCommand = {command?: string; subcommand?: string; flags: Flags}

export type SkillOfferDeps = {
  interactive: boolean
  env: NodeJS.ProcessEnv
  home: string
  cwd: string
  detectAgents: () => Promise<AgentId[]>
  /**
   * False on any answer but yes, Enter included; undefined when closed without one (Ctrl+C, Ctrl+D).
   * Ctrl+C stops the CLI only when the command has not run yet.
   */
  ask: (question: string, commandPending: boolean) => Promise<boolean | undefined>
  say: (line: string) => void
  installSkills: typeof installAgentSkills
  /** The selected workspace's team skills, or undefined without a saved personal login and a workspace. */
  teamSkillsApi: (flags: Flags) => Promise<Pick<TeamSkillsApi, 'listSkillPackages' | 'getSkillPackage'> | undefined>
}

const isEnoent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

const mayAsk = (triggers: string[], {command, subcommand, flags}: SkillOfferCommand, deps: SkillOfferDeps): boolean =>
  deps.interactive &&
  triggers.includes([command, subcommand].filter(Boolean).join(' ')) &&
  !QUIET_FLAGS.some(flag => hasFlag(flags, flag)) &&
  !QUIET_ENV.some(name => deps.env[name])

/** Any copy or link of that name, for any agent, here or in this project. Broken links count: they are the person's. */
const isPresent = async (name: string, deps: SkillOfferDeps): Promise<boolean> => {
  for (const root of new Set([deps.home, deps.cwd]))
    for (const dir of ['.agents/skills', ...AGENT_SPECS.map(agent => agent.skillDir)]) {
      try {
        await lstat(join(root, dir, name))
        return true
      } catch (error) {
        if (!isEnoent(error)) throw error
      }
    }
  return false
}

const askedPath = (home: string) => join(home, '.assethub', 'skill-offers.json')

/** A plain time says only that the skill was offered, never what the answer was. */
type Offered = string | {asked: string; declined: string}

/** Skill name to its offer. A file that cannot be read throws, so nothing is asked. */
const readAsked = async (home: string): Promise<Record<string, Offered>> => {
  try {
    return JSON.parse(await readFile(askedPath(home), 'utf8')) as Record<string, Offered>
  } catch (error) {
    if (isEnoent(error)) return {}
    throw error
  }
}

const markAsked = async (name: string, home: string, offered: Offered = new Date().toISOString()): Promise<void> => {
  const asked = await readAsked(home)
  await mkdir(dirname(askedPath(home)), {recursive: true})
  // Swapped in whole: a pull may read it at any moment.
  const temporary = `${askedPath(home)}.${pid}`
  await writeFile(temporary, `${JSON.stringify({...asked, [name]: offered}, null, 2)}\n`)
  await rename(temporary, askedPath(home))
}

/** Whether the person said no to this team skill. A record that cannot be read may hold a no, so it counts as one. */
export const isTeamSkillDeclined = async (skillId: string, home: string): Promise<boolean> => {
  if (skillId !== TEAM_SKILL) return false
  try {
    const offered = (await readAsked(home))[TEAM_SKILL]
    return typeof offered === 'object' && Boolean(offered.declined)
  } catch {
    return true
  }
}

const agentNames = (agents: AgentId[]) => agents.map(agent => agentSpec(agent).name).join(', ')

const install = async (deps: SkillOfferDeps, later: string, run: () => Promise<string>): Promise<void> => {
  try {
    deps.say(`${await run()} Restart your coding agent to load it.`)
  } catch (error) {
    deps.say(`The skill was not installed: ${error instanceof Error ? error.message : String(error)}. Try again with: ${later}`)
  }
}

/** Before the command. Returns 'declined' when the person just said no, so the same run does not ask again. */
export const offerAssetHubSkill = async (
  input: SkillOfferCommand,
  given?: SkillOfferDeps,
): Promise<'declined' | undefined> => {
  try {
    const deps = given ?? nodeDeps()
    if (!mayAsk(GENERAL_TRIGGERS, input, deps)) return
    if ((await readAsked(deps.home))[GENERAL_SKILL] || (await isPresent(GENERAL_SKILL, deps))) return
    const agents = await deps.detectAgents()
    if (agents.length === 0) return
    const later = 'assethub setup --only skills'
    // Recorded first: if it cannot be saved, asking would repeat on every command.
    await markAsked(GENERAL_SKILL, deps.home)
    deps.say('AssetHub has a skill that teaches your coding agents its commands, cost rules and recovery steps. No login needed.')
    deps.say(`It goes in ${canonicalSkillDir(deps.home)}, linked into ${agentNames(agents)}. You are asked once; add it later with: ${later}`)
    if (!(await deps.ask('Install the AssetHub skill?', true))) return 'declined'
    await install(deps, later, async () => {
      const {path, status} = await deps.installSkills({root: deps.home, agents, dryRun: false})
      return status === 'kept-existing' ? `Kept your own skill in ${path}.` : `Installed the AssetHub skill in ${path}.`
    })
  } catch {
    // best effort: an offer never fails the person's command
  }
  return undefined
}

/** After a command that succeeded. Installs that one team skill, never the rest of the catalog. */
export const offerTeamSkill = async (input: SkillOfferCommand, given?: SkillOfferDeps): Promise<void> => {
  try {
    const deps = given ?? nodeDeps()
    if (!mayAsk(TEAM_TRIGGERS, input, deps)) return
    // A setup that names its steps or a project asked for exactly that.
    if (input.command === 'setup' && ['only', 'skip', 'no-skills', 'project'].some(flag => hasFlag(input.flags, flag))) return
    // A lock entry is a pin, or a copy the person removed: both are their choice.
    const taken = async () => (await isPresent(TEAM_SKILL, deps)) || Boolean((await readLock(deps.home)).skills[TEAM_SKILL])
    if ((await readAsked(deps.home))[TEAM_SKILL] || (await taken())) return
    const agents = await deps.detectAgents()
    if (agents.length === 0) return
    const api = await deps.teamSkillsApi(input.flags)
    const found = (await api?.listSkillPackages())?.items.find(item => item.skillId === TEAM_SKILL)
    if (!api || !found) return
    const later = `assethub skills use ${TEAM_SKILL}@latest`
    const asked = new Date().toISOString()
    await markAsked(TEAM_SKILL, deps.home, asked)
    deps.say(`Your workspace has a team skill, ${TEAM_SKILL} (rev ${found.revision}): your team's instructions for production work with Agent Builder.`)
    deps.say('It installs instructions only: it does not grant feature access or turn on recording or uploads. Using it needs your personal login and a workspace.')
    deps.say('The instructions include saving a record of the work to Agent Builder. Have your agent ask you before it uploads anything.')
    deps.say(`It goes in ${join(teamSkillsDir(deps.home), TEAM_SKILL)}, linked into ${agentNames(agents)}. You are asked once; add it later with: ${later}`)
    const answer = await deps.ask(`Install ${TEAM_SKILL}?`, false)
    if (answer === undefined) {
      deps.say('No answer, so nothing was installed now. `assethub skills pull` can still install it with the other team skills.')
      return
    }
    if (!answer) {
      try {
        await markAsked(TEAM_SKILL, deps.home, {asked, declined: new Date().toISOString()})
      } catch {
        deps.say('Not installed, but your no could not be saved, so `assethub skills pull` may still install it.')
        return
      }
      deps.say(
        (await taken())
          ? `Kept the ${TEAM_SKILL} already on this computer; your no does not remove it.`
          : 'Not installed. `assethub skills pull` will leave it out too.',
      )
      return
    }
    await install(deps, later, async () => {
      // `skills use` replaces an edited team copy, so look again after the wait for an answer.
      if (await taken()) return `Kept the ${TEAM_SKILL} already on this computer.`
      const {revision} = await useSkillRevision(api, deps.home, agents, TEAM_SKILL, 'latest')
      return `Installed ${TEAM_SKILL} rev ${revision}.`
    })
  } catch {
    // best effort: offline, no login, or no team skills on this account
  }
}

/** `setup --no-skills` or `--skip skills` is already a no to the AssetHub skill. */
export const rememberSkillOptOut = async (flags: Flags, home: string = cliHome()): Promise<void> => {
  const skipped = getFlagValues(flags, 'skip').flatMap(value => value.split(',')).map(value => value.trim())
  if (hasFlag(flags, 'dry-run') || !(hasFlag(flags, 'no-skills') || skipped.includes('skills'))) return
  await markAsked(GENERAL_SKILL, home).catch(() => undefined)
}

// Unlike confirmNo, this settles on Ctrl+D: a prompt left pending would end the
// process without running the command.
const ask = (question: string, commandPending: boolean): Promise<boolean | undefined> =>
  new Promise(done => {
    const rl = createInterface({input: stdin, output: stderr})
    let answer = ''
    rl.once('close', () => {
      if (!answer) stderr.write('\n')
      done(answer ? /^y(es)?$/i.test(answer.trim()) : undefined)
    })
    rl.once('SIGINT', () => {
      if (commandPending) process.emit('SIGINT')
      rl.close()
    })
    rl.question(`${question} [y/N] `, text => {
      answer = text || 'n'
      rl.close()
    })
  })

const CHECK_TIMEOUT_MS = 5_000
const DOWNLOAD_TIMEOUT_MS = 30_000

const nodeDeps = (): SkillOfferDeps => {
  const {home, cwd, detectAgents, installSkills} = defaultFileDeps()
  return {
    interactive: Boolean(stdin.isTTY && stdout.isTTY && stderr.isTTY),
    env: process.env,
    home,
    cwd,
    detectAgents,
    installSkills,
    ask,
    say: line => {
      stderr.write(`${line}\n`)
    },
    teamSkillsApi: async flags => {
      const auth = await resolveAuth(flags)
      if (auth.source !== 'profile' || !isPersonalProfile(auth) || !auth.workspaceId) return undefined
      // Bounded, and a 429 is an error here: the SDK would otherwise wait and retry.
      const client = (timeoutMs: number) =>
        createAssetHubClient({
          apiKey: auth.apiKey,
          baseUrl: auth.baseUrl,
          workspaceId: auth.workspaceId,
          fetch: async (url, init) => {
            const response = await fetch(url, {...init, signal: AbortSignal.timeout(timeoutMs)})
            if (response.status === 429) throw new Error('AssetHub is busy (HTTP 429)')
            return response
          },
        }).v2
      return {
        listSkillPackages: () => client(CHECK_TIMEOUT_MS).listSkillPackages(),
        getSkillPackage: (skillId, options) => client(DOWNLOAD_TIMEOUT_MS).getSkillPackage(skillId, options),
      }
    },
  }
}
