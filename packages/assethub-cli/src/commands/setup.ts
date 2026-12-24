import {
  type AgentId,
  cliHome,
  parseAgentIds,
  refreshTeamSkillsGuide,
} from '../agentSetup.js'
import {launchAgentProgram} from '../appEnv.js'
import {
  canUploadSessions,
  installHooks as installSessionHooks,
  linkAgentBuilder,
  unlinkAgentBuilder,
} from '../hooks/index.js'
import {diagnose} from '../setup.js'
import {
  SETUP_STEPS,
  type SetupDeps,
  type SetupOptions,
  type SetupStepName,
  confirmNo,
  confirmYes,
  defaultFileDeps,
  formatSetupSummary,
  pickFromList,
  promptHidden,
  runSetup,
} from '../setupCommand.js'
import {type InstallHooks, defaultInstallHooks} from '../setupHooksBridge.js'
import {
  autoUpdateEnabled,
  isInstalledPackage,
  readAutoUpdateSetting,
  settingsPath,
  writeAutoUpdateSetting,
} from '../updateNotice.js'
import {createAssetHubClient} from '@assethub/api-client'
import {realpathSync} from 'node:fs'
import {argv, env, stderr, stdin, stdout} from 'node:process'
import {
  assertFlagHasValue,
  cliEntryFile,
  getFlag,
  getFlagValues,
  hasFlag,
  parsePositiveIntegerFlag,
  print,
  requireFlag,
  withSuppressedPrint,
} from '../cli/args.js'
import {
  getConfigPath,
  personalAccount,
  readAuthConfig,
  resolveAuth,
  resolveMcpTarget,
  workspaceAuth,
} from '../cli/auth.js'
import {type Flags, defaultProfileName} from '../cli/types.js'
import {commandAuth} from './auth.js'
import {commandWorkspace} from './workspace.js'

// One-command onboarding. Login and workspace selection reuse commandAuth and
// commandWorkspace (their JSON output is suppressed); setupCommand.ts owns the
// steps, the agent configuration and the summary.
const parseSetupSelection = (
  flags: Flags,
): {agents?: AgentId[]; skip: SetupStepName[]} => {
  const agentValues = getFlagValues(flags, 'agent').map(value =>
    assertFlagHasValue(value, '--agent <name>'),
  )
  let agents: AgentId[] | undefined =
    agentValues.length > 0 ? parseAgentIds(agentValues) : undefined
  if (!agents && hasFlag(flags, 'client')) {
    // Older spelling: --client claude|codex|both.
    const client = getFlag(flags, 'client')
    if (client !== 'claude' && client !== 'codex' && client !== 'both')
      throw new Error(
        '--client must be claude, codex or both (use --agent claude-code|codex|cursor)',
      )
    agents =
      client === 'both' ? ['claude-code', 'codex'] : parseAgentIds([client])
  }
  const stepValues = (name: string) =>
    getFlagValues(flags, name)
      .map(value => assertFlagHasValue(value, `--${name} <step>`))
      .flatMap(value => value.split(','))
      .map(value => value.trim())
      .filter(Boolean)
  const known = (name: string, values: string[]) => {
    const unknown = values.filter(
      value => !(SETUP_STEPS as readonly string[]).includes(value),
    )
    if (unknown.length > 0)
      throw new Error(
        `Unknown setup step for --${name}: ${unknown.join(', ')}. Steps: login, workspace, mcp, skills, auto-update, app-env, doctor.`,
      )
    return values as SetupStepName[]
  }
  const only = known('only', stepValues('only'))
  const skip = new Set(known('skip', stepValues('skip')))
  if (only.length > 0)
    for (const step of SETUP_STEPS) if (!only.includes(step)) skip.add(step)
  if (hasFlag(flags, 'no-skills')) skip.add('skills')
  return {agents, skip: SETUP_STEPS.filter(step => skip.has(step))}
}

/** The `runSetup` options and real dependencies for these flags; `setup`, `init` and `doctor --setup` share them. */
const setupRun = async (
  flags: Flags,
  installHooks: InstallHooks,
  overrides: {
    skip?: SetupStepName[]
    dryRun?: boolean
    quietLog?: boolean
  } = {},
): Promise<{options: SetupOptions; deps: SetupDeps}> => {
  const selection = parseSetupSelection(flags)
  const config = await readAuthConfig(getConfigPath(flags))
  // Only name a profile the user chose or one that is saved: a synthetic profile
  // would make resolveAuth reject a fresh machine before its ASSETHUB_API_KEY fallback.
  const base: Flags = {...flags}
  const chosenProfile = hasFlag(flags, 'profile')
    ? requireFlag(flags, 'profile')
    : config.defaultProfile
  if (chosenProfile) base.profile = chosenProfile
  else delete base.profile
  delete base.workspace
  const apiKeyStdin = hasFlag(flags, 'api-key-stdin')
  const flagKey = hasFlag(flags, 'api-key')
    ? requireFlag(flags, 'api-key')
    : undefined
  const envKey = env.ASSETHUB_API_KEY?.trim() || undefined
  const quiet = withSuppressedPrint
  const options: SetupOptions = {
    agents: selection.agents,
    project: hasFlag(flags, 'project'),
    skip: [...new Set([...selection.skip, ...(overrides.skip ?? [])])],
    workspace: getFlag(flags, 'workspace'),
    apiKeyStdin,
    apiKey: flagKey ?? envKey,
    apiKeySource: flagKey ? 'flag' : envKey ? 'env' : undefined,
    noHook: hasFlag(flags, 'no-hook'),
    noAppEnv: hasFlag(flags, 'no-app-env'),
    ...(hasFlag(flags, 'no-auto-update')
      ? {autoUpdate: false}
      : hasFlag(flags, 'auto-update')
        ? {autoUpdate: true}
        : {}),
    saveSessions: hasFlag(flags, 'save-sessions'),
    dryRun: overrides.dryRun ?? hasFlag(flags, 'dry-run'),
    yes: hasFlag(flags, 'yes'),
    printEnv: hasFlag(flags, 'print-env'),
  }
  const deps: SetupDeps = {
    ...defaultFileDeps(),
    launchAgentProgram: launchAgentProgram(
      process.execPath,
      realpathSync(argv[1] ?? cliEntryFile),
      [
        'env',
        'load',
        ...(hasFlag(flags, 'profile')
          ? ['--profile', requireFlag(flags, 'profile')]
          : []),
      ],
    ),
    interactive: Boolean(stdin.isTTY && stderr.isTTY) && !apiKeyStdin,
    installHooks,
    log: overrides.quietLog
      ? () => {}
      : line => {
          stderr.write(`${line}\n`)
        },
    hasWorkingKey: async () => {
      try {
        const auth = await resolveAuth(base)
        if (auth.source !== 'profile') return false
        if (await personalAccount(auth)) return true
        await createAssetHubClient({
          apiKey: auth.apiKey,
          baseUrl: auth.baseUrl,
        }).v2.listModels()
        return true
      } catch {
        return false
      }
    },
    promptApiKey: () => promptHidden('AssetHub API key (input hidden): '),
    login: ({apiKey}) =>
      quiet(() => {
        const loginFlags: Flags = {
          ...base,
          profile:
            typeof base.profile === 'string'
              ? base.profile
              : defaultProfileName,
        }
        if (apiKey) {
          delete loginFlags['api-key-stdin']
          loginFlags['api-key'] = apiKey
        }
        return commandAuth('login', loginFlags)
      }),
    resolveTarget: () => resolveMcpTarget(flags),
    readAutoUpdate: () =>
      readAutoUpdateSetting(settingsPath(getConfigPath(flags))),
    writeAutoUpdate: on =>
      writeAutoUpdateSetting(settingsPath(getConfigPath(flags)), on),
    canSelfUpdate: async () =>
      isInstalledPackage(
        realpathSync(argv[1] ?? cliEntryFile),
      ),
    autoUpdateBlockedByEnv: !autoUpdateEnabled(undefined, env),
    resolveAuth: async () => {
      const auth = await resolveAuth(base)
      return {
        apiKey: auth.apiKey,
        baseUrl: auth.baseUrl,
        profile: auth.profile,
        workspaceId: auth.workspaceId,
      }
    },
    discoverWorkspace: async auth => {
      try {
        const capabilities = await createAssetHubClient({
          apiKey: auth.apiKey,
          baseUrl: auth.baseUrl,
        }).v2.getCapabilities()
        return typeof capabilities.ownerId === 'string' && capabilities.ownerId
          ? capabilities.ownerId
          : undefined
      } catch {
        return undefined
      }
    },
    useWorkspace: async id => {
      await quiet(() => commandWorkspace('use', ['workspace', 'use', id], base))
      // A non-personal `workspace use` stores its key under a new default profile.
      const saved = await readAuthConfig(getConfigPath(flags))
      if (saved.defaultProfile) base.profile = saved.defaultProfile
    },
    listWorkspaces: async () =>
      (await (await workspaceAuth(base, true)).client.list()).workspaces.map(
        item => ({id: item.id, name: item.name}),
      ),
    pickWorkspace: pickFromList,
    confirm: confirmYes,
    confirmOptIn: confirmNo,
    canSaveSessions: auth => canUploadSessions(auth),
    teamSkillsAvailable: async auth => {
      try {
        const response = await fetch(`${auth.baseUrl.replace(/\/$/, '')}/api/v2/workspace-skills/packages`, {
          headers: {
            authorization: `Bearer ${auth.apiKey}`,
            ...(auth.workspaceId ? {'x-assethub-workspace': auth.workspaceId} : {}),
          },
          signal: AbortSignal.timeout(10_000),
        })
        if (response.ok) return true
        // Only a refusal says the account has no team skills; anything else
        // (a server error) says nothing, so the guide stays as it was.
        return response.status === 403 || response.status === 404 ? false : undefined
      } catch {
        return undefined
      }
    },
    refreshTeamSkillsGuide: enabled => refreshTeamSkillsGuide(cliHome(), enabled),
    linkAgentBuilder,
    unlinkAgentBuilder,
    diagnose: () =>
      diagnose({
        resolveAuth: () => resolveAuth(base),
        includeMcp: true,
        timeoutMs: parsePositiveIntegerFlag(flags, 'timeout-ms', 15000),
      }),
  }
  return {options, deps}
}

export const commandSetup = async (
  flags: Flags,
  installHooks: InstallHooks = defaultInstallHooks,
  overrides: {skip?: SetupStepName[]} = {},
): Promise<void> => {
  const {options, deps} = await setupRun(flags, installHooks, overrides)
  if (hasFlag(flags, 'client') && !hasFlag(flags, 'agent'))
    stderr.write(
      '--client is deprecated; use --agent claude-code|codex|cursor.\n',
    )
  const result = await runSetup(options, deps)
  if (hasFlag(flags, 'json')) print(result)
  else {
    stdout.write(formatSetupSummary(result))
    if (result.exportLine) stdout.write(`${result.exportLine}\n`)
  }
  if (!result.ok) process.exitCode = 2
}

/**
 * `doctor --setup`: the setup steps as a dry run that changes nothing, needs no
 * network, and fails when MCP config or the skill is missing or out of date.
 */
export const setupCheck = async (flags: Flags) => {
  const {options, deps} = await setupRun(flags, installSessionHooks, {
    skip: ['login', 'workspace', 'auto-update', 'app-env', 'hook', 'agent-builder', 'doctor'],
    dryRun: true,
    quietLog: true,
  })
  const result = await runSetup(options, deps)
  const outdated = result.steps.filter(
    step => step.status === 'fail' || step.change === 'would-update',
  )
  return {
    name: 'setup' as const,
    status: outdated.length === 0 ? ('pass' as const) : ('fail' as const),
    ...(outdated.length > 0
      ? {
          message: outdated
            .map(
              step =>
                `${step.name}: ${step.detail.replace(/ \(dry run\)$/, '')}`,
            )
            .join('; '),
          hint: `Run \`assethub setup${options.project ? ' --project' : ''}\` to fix it.`,
        }
      : {
          message: `${result.agents.join(', ')}: MCP config and skill are up to date`,
        }),
  }
}
