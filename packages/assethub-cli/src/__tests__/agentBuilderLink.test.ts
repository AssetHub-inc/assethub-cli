import {spawnSync} from 'node:child_process'
import {mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {installSkill} from '../agentSetup.js'
import {
  agentBuilderHookPath,
  linkAgentBuilder,
  refreshAgentBuilderHook,
  unlinkAgentBuilder,
} from '../hooks/agentBuilderLink.js'
import {runHooksCommand} from '../hooks/command.js'

const packaged = fileURLToPath(new URL('../../hooks/agent-builder-link.mjs', import.meta.url))

let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'ab-link-'))
})
afterEach(async () => {
  await rm(home, {recursive: true, force: true})
})

const claudeSettings = () => join(home, '.claude', 'settings.json')
const readJson = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
const ours = (settings: {hooks?: Record<string, {hooks: {command: string}[]}[]>}, event: string) =>
  (settings.hooks?.[event] ?? []).flatMap(group => group.hooks).filter(hook => hook.command.includes('agent-builder-link'))

describe('installing the Agent Builder link', () => {
  it('copies the script and registers three events for every project, next to existing hooks', async () => {
    await mkdir(join(home, '.claude'), {recursive: true})
    const mine = {hooks: [{type: 'command', command: 'say done'}]}
    await writeFile(claudeSettings(), JSON.stringify({model: 'opus', hooks: {Stop: [mine]}}))
    const result = await linkAgentBuilder({client: 'claude', home})
    expect(result).toMatchObject({linked: true, changed: true})
    expect(await readFile(agentBuilderHookPath(home), 'utf8')).toBe(await readFile(packaged, 'utf8'))
    const settings = await readJson(claudeSettings())
    expect(settings.model).toBe('opus')
    expect(settings.hooks.Stop[0]).toEqual(mine)
    for (const event of ['UserPromptSubmit', 'PostToolUse', 'Stop']) expect(ours(settings, event)).toHaveLength(1)
    expect(settings.hooks.PostToolUse[0].matcher).toMatch(/Bash/)
  })

  it('is safe to repeat and replaces an earlier hand-made entry instead of adding another', async () => {
    await mkdir(join(home, '.claude'), {recursive: true})
    await writeFile(
      claudeSettings(),
      JSON.stringify({hooks: {Stop: [{hooks: [{type: 'command', command: '"/old/node" "/x/.agents/hooks/agent-builder-link.mjs"'}]}]}}),
    )
    await linkAgentBuilder({client: 'claude', home})
    const once = await readFile(claudeSettings(), 'utf8')
    expect(await linkAgentBuilder({client: 'claude', home})).toMatchObject({linked: true, changed: false})
    expect(await readFile(claudeSettings(), 'utf8')).toBe(once)
    expect(once).not.toContain('/old/node')
    expect(ours(JSON.parse(once), 'Stop')).toHaveLength(1)
  })

  it('writes Codex hooks to CODEX_HOME and says they need approval', async () => {
    const codexHome = join(home, 'codex')
    const result = await linkAgentBuilder({client: 'codex', home, codexHome})
    expect(result.detail).toContain('/hooks')
    expect(ours(await readJson(join(codexHome, 'hooks.json')), 'Stop')).toHaveLength(1)
  })

  it('leaves a broken settings file untouched', async () => {
    await mkdir(join(home, '.claude'), {recursive: true})
    await writeFile(claudeSettings(), '{oops')
    expect(await linkAgentBuilder({client: 'claude', home})).toMatchObject({linked: false})
    expect(await readFile(claudeSettings(), 'utf8')).toBe('{oops')
  })

  it('a dry run writes nothing', async () => {
    expect(await linkAgentBuilder({client: 'claude', home, dryRun: true})).toMatchObject({linked: false, changed: true})
    await expect(stat(claudeSettings())).rejects.toThrow()
    await expect(stat(agentBuilderHookPath(home))).rejects.toThrow()
  })

  it('unlinks only its own entries', async () => {
    await mkdir(join(home, '.claude'), {recursive: true})
    const before = {hooks: {Stop: [{hooks: [{type: 'command', command: 'say done'}]}]}}
    await writeFile(claudeSettings(), JSON.stringify(before))
    await linkAgentBuilder({client: 'claude', home})
    expect(await unlinkAgentBuilder({client: 'claude', home})).toMatchObject({removed: true})
    expect(await readJson(claudeSettings())).toEqual(before)
    expect(await unlinkAgentBuilder({client: 'claude', home})).toMatchObject({removed: false})
  })

  it('refreshes an installed script after an upgrade, and never installs one', async () => {
    await refreshAgentBuilderHook(home)
    await expect(stat(agentBuilderHookPath(home))).rejects.toThrow()
    await linkAgentBuilder({client: 'claude', home})
    await writeFile(agentBuilderHookPath(home), 'old')
    await refreshAgentBuilderHook(home)
    expect(await readFile(agentBuilderHookPath(home), 'utf8')).toBe(await readFile(packaged, 'utf8'))
  })

  it('`hooks uninstall --agent-builder` removes the link and needs no login', async () => {
    await linkAgentBuilder({client: 'claude', home})
    const lines: string[] = []
    const code = await runHooksCommand(['uninstall', '--client', 'claude', '--agent-builder'], {home, env: {}, write: text => void lines.push(text)})
    expect(code).toBe(0)
    expect((await readJson(claudeSettings())).hooks).toBeUndefined()
    expect(lines.join('')).toContain('Removed')
  })
})

describe('the hook script', () => {
  const session = async () => {
    const work = join(home, 'work')
    await mkdir(join(work, 'delivery'), {recursive: true})
    const send = (event: string, extra: object = {}, env: Record<string, string> = {}) => {
      const run = spawnSync(process.execPath, [packaged], {
        input: JSON.stringify({session_id: 's1', cwd: home, hook_event_name: event, ...extra}),
        env: {...process.env, AGENT_BUILDER_LINK: '', AGENT_BUILDER_LINK_STATE: join(home, 'state'), ...env},
        encoding: 'utf8',
      })
      expect(run.status).toBe(0)
      return run.stdout ? JSON.parse(run.stdout) : null
    }
    return {
      work,
      send,
      prompt: (text: string) => send('UserPromptSubmit', {prompt: text}),
      bash: (command: string, response: unknown = '') =>
        send('PostToolUse', {tool_name: 'Bash', tool_input: {command}, tool_response: response}),
      model: async (name: string, secondsAgo = -1) => {
        await writeFile(join(work, name), 'x')
        const at = Date.now() / 1000 - secondsAgo
        await utimes(join(work, name), at, at)
      },
    }
  }
  const context = (out: {hookSpecificOutput?: {additionalContext?: string}} | null) => out?.hookSpecificOutput?.additionalContext ?? ''
  const published = JSON.stringify({url: 'https://app.assethub.io/production-agents#account/a/b/agents/@library/agents/saved-c', verified: true}, null, 2)

  it.each([
    'インプット画像を使って３Dモデル作ってくれない？ スーツ着た男の人',
    '盾アセットの再制作させたい。',
    '同じように斧とかも改善して欲しい',
    'Please model a new sword from this concept',
  ])('asks for the Agent Builder knowledge first, once: %s', async text => {
    const s = await session()
    expect(context(s.prompt(text))).toContain('agent-builder-production')
    expect(s.prompt(text)).toBeNull()
  })

  it.each([
    'マージリリースしていいよ',
    'このキャラクター等、サンプルとして渡されたやつってどれ？',
    '3Dモデル生成APIのバグを直して実装して',
    `斧のモデルを作り直して。${'x'.repeat(3000)}`,
  ])('stays silent for other requests: %s', async text => {
    expect((await session()).prompt(text)).toBeNull()
  })

  it('reminds once when modelling starts before a pull, and not after one', async () => {
    const s = await session()
    expect(context(s.bash(`blender --factory-startup -b -P ${s.work}/build.py`))).toContain('agent-builder-production')
    expect(s.bash(`blender -b -P ${s.work}/build.py`)).toBeNull()
    await rm(join(home, 'state'), {recursive: true})
    s.bash('node $S/agent-builder.mjs pull --project axe --out k', '{"files": []}')
    expect(s.bash(`blender -b -P ${s.work}/build.py`)).toBeNull()
  })

  it('does not take a search for the word blender as modelling', async () => {
    const s = await session()
    expect(s.bash(`grep -rn blender ${s.work}`)).toBeNull()
    await s.model('delivery/axe.glb')
    expect(s.send('Stop')).toBeNull()
  })

  it('holds the stop once per batch of unrecorded models', async () => {
    const s = await session()
    s.bash(`blender -b -P ${s.work}/build.py`)
    await s.model('delivery/axe.glb')
    const out = s.send('Stop')
    expect(out.decision).toBe('block')
    expect(out.reason).toMatch(/axe\.glb[\s\S]*needs_review/)
    await s.model('delivery/axe.glb', 60)
    expect(s.send('Stop')).toBeNull()
    await s.model('delivery/axe.fbx', -30)
    expect(s.send('Stop').decision).toBe('block')
  })

  it('points to the onboarding steps where setup installs them', async () => {
    await installSkill({root: home, version: '9.9.9', dryRun: false})
    const s = await session()
    const text = context(s.send('UserPromptSubmit', {prompt: 'Set up Agent Builder so I can capture how I model a sword'}, {HOME: home}))
    const path = /follow (\S+agent-builder-onboarding\.md)/.exec(text)?.[1]
    expect(await readFile(path!, 'utf8')).toContain('Set up Agent Builder')
    expect(text).toContain('upload only after the user agrees')
  })

  it('offers only the missing skill, and a way on when the onboarding steps are missing too', async () => {
    const s = await session()
    const text = context(s.prompt('Please model a new sword from this concept'))
    expect(text).toMatch(/ask before installing only that skill with `assethub skills use agent-builder-production@latest`; never run that over an existing folder/)
    expect(text).not.toContain('skills pull')
    expect(text).toMatch(/If that file is missing too[\s\S]*`assethub setup --only skills`[\s\S]*carry on with the 3D work/)
  })

  it('has the agent ask before it publishes, and lets a blocked setup finish', async () => {
    const s = await session()
    s.bash(`blender -b -P ${s.work}/build.py`)
    await s.model('axe.glb', 0)
    const {reason} = s.send('Stop')
    expect(reason).toMatch(/--dry-run[\s\S]*ask the user whether to save it, and publish only after they agree/)
    expect(reason).toMatch(/every file to upload, pictures and GLB models included/)
    expect(reason).toMatch(/Finish without recording[\s\S]*the user said not to record[\s\S]*login or project access is missing/)
    // The question itself ends the turn; it is not held a second time.
    expect(s.send('Stop')).toBeNull()
  })

  it('counts a verified publish as recorded, but not a dry run', async () => {
    const s = await session()
    s.bash(`blender -b -P ${s.work}/build.py`)
    await s.model('axe.glb', 0)
    s.bash('bash publish.sh', {stdout: published})
    expect(s.send('Stop')).toBeNull()
    await s.model('axe.glb', -5)
    s.bash('node agent-builder.mjs publish --session s.json --dry-run', '{"dryRun": true}')
    expect(s.send('Stop').decision).toBe('block')
  })

  it('ignores older models, never loops, can be turned off and survives broken input', async () => {
    const s = await session()
    await s.model('old.glb', 3600)
    s.bash(`blender -b -P ${s.work}/build.py`)
    await s.model('axe.blend1')
    expect(s.send('Stop')).toBeNull()
    await s.model('axe.glb')
    expect(s.send('Stop', {stop_hook_active: true})).toBeNull()
    expect(s.send('Stop', {}, {AGENT_BUILDER_LINK: 'off'})).toBeNull()
    const broken = spawnSync(process.execPath, [packaged], {input: '{oops', encoding: 'utf8'})
    expect([broken.status, broken.stdout]).toEqual([0, ''])
  })
})
