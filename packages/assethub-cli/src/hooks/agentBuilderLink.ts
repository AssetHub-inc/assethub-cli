// The Agent Builder link: hooks that make Claude Code and Codex read a project's
// Agent Builder knowledge before 3D work and offer to record the result after it. Setup
// turns it on for AssetHub accounts only; everyone else gets nothing.
//
// Unlike session saving it applies to every project, because 3D work happens in
// whatever folder the files are in, and it uploads nothing itself.

import {chmod, mkdir, readFile, rename, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'

import {backupAndWrite, isObject, load, type ClientPaths, type Json} from './install.js'
import {resolveHome} from './paths.js'
import type {HookClient} from './types.js'

const SCRIPT = 'agent-builder-link.mjs'
const TIMEOUT_SECONDS = 15
const EVENTS: Record<string, {matcher?: string}> = {
  UserPromptSubmit: {},
  PostToolUse: {matcher: 'Bash|mcp__.*(maya|blender).*'},
  Stop: {},
}

export const agentBuilderHookPath = (home?: string): string =>
  join(resolveHome(home), '.assethub', 'hooks', SCRIPT)

const packagedScript = (): string =>
  fileURLToPath(new URL(`../../hooks/${SCRIPT}`, import.meta.url))

const isOurs = (hook: unknown): boolean =>
  isObject(hook) && typeof hook.command === 'string' && hook.command.includes(SCRIPT)

const readIfExists = (path: string): Promise<string | undefined> =>
  readFile(path, 'utf8').catch(() => undefined)

/** Whether the installed copy had to change. */
const copyScript = async (home: string | undefined): Promise<boolean> => {
  const path = agentBuilderHookPath(home)
  const source = await readFile(packagedScript(), 'utf8')
  if ((await readIfExists(path)) === source) return false
  await mkdir(dirname(path), {recursive: true})
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, source)
  await chmod(temporary, 0o600)
  await rename(temporary, path)
  return true
}

export const linkAgentBuilder = async (
  options: ClientPaths & {client: HookClient; dryRun?: boolean},
): Promise<{linked: boolean; changed: boolean; detail: string}> => {
  const loaded = await load(options.client, options, {})
  if ('error' in loaded) return {linked: false, changed: false, detail: loaded.error}

  const settings: Json = structuredClone(loaded.settings)
  const hooks: Json = isObject(settings.hooks) ? settings.hooks : {}
  // The Node that runs this CLI: apps started outside a shell may have none on PATH.
  const entry = {
    type: 'command',
    command: `"${process.execPath}" "${agentBuilderHookPath(options.home)}"`,
    timeout: TIMEOUT_SECONDS,
  }
  for (const [event, extra] of Object.entries(EVENTS)) {
    const groups: unknown[] = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : []
    const wanted = {...extra, hooks: [entry]}
    // Replaced in place: Codex remembers an approval by the hook's position.
    const at = groups.findIndex(group => isObject(group) && Array.isArray(group.hooks) && group.hooks.every(isOurs) && group.hooks.length > 0)
    if (at >= 0) groups[at] = wanted
    else groups.push(wanted)
    hooks[event] = groups
  }
  settings.hooks = hooks

  const changed = JSON.stringify(settings) !== JSON.stringify(loaded.settings)
  if (options.dryRun) return {linked: false, changed, detail: `would link 3D work to Agent Builder in ${loaded.path} (dry run)`}
  const updated = await copyScript(options.home)
  if (changed) await backupAndWrite(loaded, settings)
  const approve = options.client === 'codex' ? ' Codex runs a new or changed hook only after you approve it: open /hooks in Codex.' : ''
  return {
    linked: true,
    changed: changed || updated,
    detail: `3D work reads from Agent Builder and offers to record the result there (${loaded.path}; turn off: \`assethub hooks uninstall --client ${options.client} --agent-builder\`).${approve}`,
  }
}

export const unlinkAgentBuilder = async (
  options: ClientPaths & {client: HookClient},
): Promise<{removed: boolean; detail: string}> => {
  const loaded = await load(options.client, options, {})
  if ('error' in loaded) return {removed: false, detail: loaded.error}
  const none = {removed: false, detail: `No Agent Builder link found in ${loaded.path}.`}
  if (!isObject(loaded.settings.hooks)) return none

  const settings: Json = structuredClone(loaded.settings)
  const hooks = settings.hooks as Json
  let removed = false
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue
    const kept = groups.flatMap(group => {
      if (!isObject(group) || !Array.isArray(group.hooks) || !group.hooks.some(isOurs)) return [group]
      removed = true
      const others = group.hooks.filter(hook => !isOurs(hook))
      return others.length > 0 ? [{...group, hooks: others}] : []
    })
    if (kept.length > 0) hooks[event] = kept
    else if (groups.length > 0) delete hooks[event]
  }
  if (!removed) return none
  if (Object.keys(hooks).length === 0) delete settings.hooks
  await backupAndWrite(loaded, settings)
  return {removed: true, detail: `Removed the Agent Builder link from ${loaded.path}.`}
}

/** After a CLI upgrade: update an installed script. Never installs one. */
export const refreshAgentBuilderHook = async (home?: string): Promise<void> => {
  if ((await readIfExists(agentBuilderHookPath(home))) !== undefined) await copyScript(home)
}
