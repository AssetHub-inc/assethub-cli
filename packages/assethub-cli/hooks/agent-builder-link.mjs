#!/usr/bin/env node
/**
 * Links 3D work in Claude Code and Codex to AssetHub Agent Builder.
 *
 * UserPromptSubmit  a 3D request: read the project's knowledge first.
 * PostToolUse       note Blender/Maya use, pulls, publishes and work folders;
 *                   remind once when modelling starts before a pull.
 * Stop              hold the turn once when new models are not recorded yet.
 *
 * While an `assethub agent run` is open in this folder the two "read first"
 * reminders are skipped: the run already carries its steps.
 *
 * `assethub setup` copies this file to ~/.assethub/hooks for AssetHub accounts.
 * It runs after every shell command, so it stays a dependency-free script
 * instead of a CLI command. It never uploads anything itself: the agent records
 * the session with the agent-builder-production skill (private, needs_review)
 * after the user agrees.
 * Turn off with AGENT_BUILDER_LINK=off.
 */
import {appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync} from 'node:fs'
import {homedir} from 'node:os'
import {basename, dirname, join, resolve} from 'node:path'

const HOME = homedir()
const STATE = process.env.AGENT_BUILDER_LINK_STATE || join(HOME, '.assethub/state/agent-builder-link')
const SKILL = join(HOME, '.agents/skills/agent-builder-production')
const ONBOARDING = join(HOME, '.agents/skills/assethub/references/agent-builder-onboarding.md')
const KEEP_DAYS = 14
const MAX_PROMPT = 2000
const MAX_DEPTH = 3
const MAX_ENTRIES = 5000
const RUN_OPEN_MS = 24 * 3600_000

const ASSET = /3D|３D|モデル|モデリング|メッシュ|キャラ|衣装|服|鎧|武器|剣|斧|盾|槍|小物|アセット|\b(character|outfit|armou?r|prop|weapon|sword|axe|shield|mesh|3d model)\b/i
const MAKE = /作って|作り直|作成|制作|再制作|モデリングして|改善|直して|やり直|仕上げ|リトポ|\b(model|remake|sculpt|retopo\w*|build|make|create)\b/i
const SOFTWARE = /フック|実装|バグ|API|PR\b|プルリク|リリース|デプロイ|\b(hook|bug|implement|deploy|typecheck|refactor)\b/i

// An actual run of the tool, not a search for its name.
const MODELLING = /(blender["']?\s+[^\n|;]*(-b\b|--background|-P\b|--python)|--factory-startup\b|\b(mayapy|mayabatch)\b)/i
const MODELLING_TOOL = /^mcp__.*(maya|blender)/i
const MODEL_FILE = /\.(glb|fbx|blend|ma|mb)$/i
const SKIP_DIR = /^(\..*|node_modules|__pycache__)$/

const readFirst =
  `This may be 3D production. If it is, read the agent-builder-production skill (${SKILL}/SKILL.md) before modelling, `
  + 'then use its agent-builder.mjs `projects` and `pull` commands, with the same --profile on each, to read the project\'s knowledge, workflows and past sessions from Agent Builder. '
  + 'If the skill folder is missing, ask before installing only that skill with `assethub skills use agent-builder-production@latest`; never run that over an existing folder. '
  + `If the user is asking to set Agent Builder up, or the skill, login or project access fails, follow ${ONBOARDING} instead. `
  + 'If that file is missing too, say what failed, offer `assethub setup --only skills` to install it, and carry on with the 3D work. '
  + 'At the end, offer to record the result with the same skill; upload only after the user agrees. '
  + 'If this is not 3D production, ignore this note.'

const recordNow = files =>
  `These 3D models are not recorded in Agent Builder yet: ${files.join(', ')}\n`
  + `Follow "Record the session" in the agent-builder-production skill (${SKILL}/SKILL.md) up to a publish with --dry-run, which uploads nothing. Use the same --profile as for projects and pull. `
  + 'Then ask the user whether to save it, and publish only after they agree, even where the skill calls recording required. '
  + 'Name the project, the workspace and every file to upload, pictures and GLB models included. Do not ask again if they already agreed to save these files there. '
  + 'Keep the record private with the verdict needs_review, add to the existing agent for the same asset when there is one, and save client material only in that client\'s workspace. Put the link in your report, in the user\'s language.\n'
  + 'Finish without recording, and say why in one line, when: the work is still in progress with nothing to show; the files are for product code or tests; other work made them; the user said not to record; the skill, login or project access is missing (keep the notes on this computer and say which one); or it is unclear which project they belong to (then ask the user).'

const stateFile = id => join(STATE, `${String(id).replace(/[^\w-]/g, '_')}.jsonl`)

// Append-only, so parallel tool calls cannot overwrite each other's notes.
function note(id, entry) {
  mkdirSync(STATE, {recursive: true, mode: 0o700})
  appendFileSync(stateFile(id), JSON.stringify({at: Date.now(), ...entry}) + '\n', {mode: 0o600})
}

function load(id) {
  let lines = []
  try {
    lines = readFileSync(stateFile(id), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
  } catch {}
  return {
    has: kind => lines.some(line => line.kind === kind),
    first: lines[0]?.at,
    last: (...kinds) => Math.max(0, ...lines.filter(line => kinds.includes(line.kind)).map(line => line.at)),
    dirs: [...new Set(lines.flatMap(line => line.dirs ?? []).reverse())], // latest first
  }
}

function dropOldState() {
  try {
    for (const name of readdirSync(STATE)) {
      const file = join(STATE, name)
      if (Date.now() - statSync(file).mtimeMs > KEEP_DAYS * 864e5) rmSync(file, {force: true})
    }
  } catch {}
}

// Folders shared with unrelated work are too broad to watch.
const tooBroad = dir =>
  dir === HOME || HOME.startsWith(dir + '/') || dir === '/' ||
  /^\/(tmp|private\/tmp|usr|bin|opt|dev|etc|System|Library|Applications)(\/|$)/.test(dir.replace(/^\/private\/tmp\/claude-[^/]+\/.+/, '/work')) ||
  (dirname(dir) === HOME && /^(\..*|Downloads|Desktop|Documents|Movies|develop|Library)$/.test(basename(dir))) ||
  /\/(\.claude|\.agents|\.assethub|\.codex|\.nvm|node_modules|Library)(\/|$)/.test(dir.replace(/\/\.claude\/worktrees\//, '/'))

function foldersIn(text) {
  const found = new Set()
  const paths = text.replace(/\$\{?HOME\}?/g, HOME).match(/(?:~|\/)[^\s"'`;|&<>()=:,{}\\]*/g) ?? []
  for (const raw of paths.slice(0, 200)) {
    if (raw.length < 4) continue
    let path = resolve(raw.replace(/^~(?=\/|$)/, HOME))
    try {
      if (!statSync(path).isDirectory()) path = dirname(path)
    } catch {
      path = dirname(path)
    }
    if (!tooBroad(path)) found.add(path)
  }
  return [...found].slice(0, 40)
}

function newModels(dirs, since) {
  const found = new Map()
  let budget = MAX_ENTRIES
  const seen = new Set()
  const walk = (dir, depth) => {
    if (seen.has(dir) || budget <= 0) return
    seen.add(dir)
    let entries
    try {
      entries = readdirSync(dir, {withFileTypes: true})
    } catch {
      return
    }
    for (const entry of entries) {
      if (budget-- <= 0) return
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH && !SKIP_DIR.test(entry.name)) walk(path, depth + 1)
      } else if (MODEL_FILE.test(entry.name)) {
        try {
          const {mtimeMs} = statSync(path)
          if (mtimeMs > since) found.set(path, mtimeMs)
        } catch {}
      }
    }
  }
  for (const dir of dirs) walk(dir, 0)
  return [...found].sort((a, b) => b[1] - a[1]).map(([path]) => path)
}

function inOpenRun(cwd) {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const runs = join(dir, '.assethub', 'runs')
    let names = []
    try {
      names = readdirSync(runs)
    } catch {}
    for (const name of names) {
      try {
        const run = JSON.parse(readFileSync(join(runs, name, 'run.json'), 'utf8'))
        if ((run.status === 'running' || run.status === 'waiting') && Date.now() - Date.parse(run.updatedAt) < RUN_OPEN_MS) return true
      } catch {}
    }
    if (dirname(dir) === dir) return false
  }
}

const reply = output => process.stdout.write(JSON.stringify(output))
const remind = (event, text) => reply({hookSpecificOutput: {hookEventName: event, additionalContext: text}})

function onPrompt(id, data) {
  const state = load(id)
  if (!state.first) {
    dropOldState()
    note(id, {kind: 'start'})
  }
  const text = String(data.prompt ?? '')
  if (state.has('reminded') || state.has('read')) return
  if (text.length > MAX_PROMPT || !ASSET.test(text) || !MAKE.test(text) || SOFTWARE.test(text)) return
  if (inOpenRun(data.cwd || process.cwd())) return
  note(id, {kind: 'reminded'})
  remind('UserPromptSubmit', readFirst)
}

function onTool(id, data) {
  const input = data.tool_input ?? {}
  const text = Object.values(input).filter(value => typeof value === 'string').join('\n')
  const response = data.tool_response
  const output = typeof response === 'string' ? response : JSON.stringify(response ?? '').replace(/\\+"/g, '"')
  if (/agent-builder\.mjs["']?\s+pull\b/.test(text)) note(id, {kind: 'read'})
  if (/"verified":\s*true/.test(output) && /production-agents[^"\s]*saved-/.test(output)) note(id, {kind: 'recorded'})

  const modelling = MODELLING.test(text) || MODELLING_TOOL.test(data.tool_name ?? '')
  const dirs = foldersIn(text)
  if (modelling || dirs.length) note(id, {kind: modelling ? 'modelling' : 'folders', dirs})
  if (!modelling) return
  const state = load(id)
  if (state.has('read') || state.has('reminded') || inOpenRun(data.cwd || process.cwd())) return
  note(id, {kind: 'reminded'})
  remind('PostToolUse', readFirst)
}

function onStop(id, data) {
  if (data.stop_hook_active) return
  const state = load(id)
  if (!state.has('modelling')) return
  const since = Math.max(state.first, state.last('recorded', 'asked'))
  const models = newModels(state.dirs, since)
  if (!models.length) return
  note(id, {kind: 'asked'})
  const names = models.slice(0, 5).map(path => path.replace(HOME, '~'))
  if (models.length > 5) names.push(`and ${models.length - 5} more`)
  reply({decision: 'block', reason: recordNow(names)})
}

try {
  const data = JSON.parse(readFileSync(0, 'utf8'))
  const id = data.session_id
  const run = {UserPromptSubmit: onPrompt, PostToolUse: onTool, Stop: onStop}[data.hook_event_name]
  if (id && run && process.env.AGENT_BUILDER_LINK !== 'off') run(id, data)
} catch {
  // A reminder must never stop the agent from working.
}
