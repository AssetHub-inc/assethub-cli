import {ingestProjectSources} from '../projectSources.js'
import {cliVersion, diagnose, mcpConfig} from '../setup.js'
import {createNodeUpdateDeps, runUpdate} from '../update.js'
import {
  REFRESH_CHILD_ENV,
  autoUpdateEnabled,
  claimRefreshAttempt,
  decideUpdateNotice,
  isInstalledPackage,
  patchUpdateCheck,
  readAutoUpdateSetting,
  readUpdateCheck,
  refreshInBackground,
  refreshUpdateCheck,
  settingsPath,
  takeLock,
  updateCheckDisabled,
  updateCheckPath,
  writeUpdateCheck,
} from '../updateNotice.js'
import {realpathSync} from 'node:fs'
import {rm} from 'node:fs/promises'
import {argv, env, stderr, stdout} from 'node:process'
import {
  assertFlagHasValue,
  cliEntryFile,
  getFlag,
  getFlagValues,
  hasFlag,
  parsePositiveIntegerFlag,
  print,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import {
  getConfigPath,
  isPersonalProfile,
  readAuthConfig,
  resolveAuth,
  workspaceAuth,
} from '../cli/auth.js'
import {type Flags, defaultBaseUrl, defaultProfileName} from '../cli/types.js'
import {setupCheck} from './setup.js'

// A stderr line when a newer CLI is known or was just installed, from a cache
// refreshed (and, with auto-update on, acted on) at most once a day in the background.
export const noticeUpdate = async (flags: Flags): Promise<void> => {
  if (updateCheckDisabled(env) || env[REFRESH_CHILD_ENV]) return
  try {
    const cli = realpathSync(argv[1] ?? cliEntryFile)
    if (!isInstalledPackage(cli)) return
    const cachePath = updateCheckPath(getConfigPath(flags))
    const cache = await readUpdateCheck(cachePath)
    const now = new Date()
    const decision = decideUpdateNotice(await cliVersion(), cache, now)
    for (const notice of decision.notices) stderr.write(`${notice}\n`)
    if (cache && (decision.markAnnounced || decision.markNoticed))
      await patchUpdateCheck(cachePath, cache, {
        ...(decision.markAnnounced && cache.autoUpdate
          ? {autoUpdate: {...cache.autoUpdate, announced: true}}
          : {}),
        ...(decision.markNoticed ? {noticedAt: now.toISOString()} : {}),
      })
    if (decision.refresh && (await claimRefreshAttempt(cachePath, now)))
      refreshInBackground(process.execPath, cli, getConfigPath(flags))
  } catch {
    // best effort
  }
}

export const commandMcp = async (
  subcommand: string | undefined,
  positionals: string[],
  flags: Flags,
): Promise<void> => {
  if (subcommand === 'tools') {
    stderr.write('Discovering AssetHub MCP tools…\n')
    const report = await diagnose({
      resolveAuth: async () => {
        if (!hasFlag(flags, 'account')) return resolveAuth(flags)
        const auth = await workspaceAuth(flags)
        return {
          apiKey: auth.accessToken,
          workspaceMfaToken: auth.workspaceMfaToken,
          baseUrl: auth.baseUrl,
          profile: auth.profile,
          source: 'user',
        }
      },
      account: hasFlag(flags, 'account'),
      includeMcp: true,
      includeTools: true,
      timeoutMs: parsePositiveIntegerFlag(flags, 'timeout-ms', 15000),
    })
    if (!report.ok) {
      print(report)
      process.exitCode = 2
      return
    }
    const check = report.checks.find(check => check.name === 'mcp')
    const tools = check && 'tools' in check ? (check.tools ?? []) : []
    const name = positionals[2]
    if (name) {
      const tool = tools.find(tool => tool.name === name)
      if (!tool)
        throw new Error(
          `Unknown MCP tool: ${name}. Use mcp tools to list available names.`,
        )
      print({tool})
    } else {
      print({
        total: tools.length,
        tools: tools.map(({name, title, annotations}) => ({
          name,
          title,
          annotations,
        })),
      })
    }
    return
  }
  if (subcommand !== 'config')
    throw new Error(
      'Use mcp tools [tool-name] or mcp config --client cursor|codex',
    )
  const config = await readAuthConfig(getConfigPath(flags))
  const explicitProfile = getFlag(flags, 'profile')
  const stored =
    config.profiles?.[
      explicitProfile ?? config.defaultProfile ?? defaultProfileName
    ]
  if (explicitProfile && !stored)
    throw new Error('Selected profile does not exist')
  const selected =
    explicitProfile || stored?.workspaceId || isPersonalProfile(stored)
  const baseUrl =
    getFlag(flags, 'base-url') ??
    (selected
      ? stored?.baseUrl
      : (env.ASSETHUB_API_BASE_URL ?? stored?.baseUrl)) ??
    defaultBaseUrl
  const workspaceId =
    getFlag(flags, 'workspace') ??
    (stored && new URL(baseUrl).origin === new URL(stored.baseUrl).origin
      ? stored.workspaceId
      : undefined)
  stdout.write(
    mcpConfig(
      requireFlag(flags, 'client'),
      baseUrl,
      hasFlag(flags, 'account'),
      workspaceId,
    ),
  )
  return
}

export const commandUpdate = async (flags: Flags): Promise<void> => {
  const cachePath = updateCheckPath(getConfigPath(flags))
  if (hasFlag(flags, 'refresh-check')) {
    // The detached daily check started by noticeUpdate: record the latest
    // version and, with auto-update on, install it. Prints nothing.
    const configPath = getConfigPath(flags)
    await refreshUpdateCheck({
      cachePath,
      lockPath: `${cachePath}.lock`,
      autoUpdate: autoUpdateEnabled(
        await readAutoUpdateSetting(settingsPath(configPath)),
        env,
      ),
      deps: createNodeUpdateDeps(['--config', configPath]),
    })
    return
  }
  // The verifying doctor checks the same login this command was given.
  const forwardFlags = (['profile', 'config', 'base-url', 'workspace'] as const).flatMap(name => {
    const value = getFlag(flags, name)
    return value ? [`--${name}`, value] : []
  })
  const apiKey = getFlag(flags, 'api-key')
  const installs = !hasFlag(flags, 'check') && !hasFlag(flags, 'dry-run')
  // Never install alongside a background auto-update.
  if (installs && !(await takeLock(`${cachePath}.lock`)))
    throw new Error(
      'A background update of the CLI is running; try again in a minute.',
    )
  const report = await runUpdate(
    {check: hasFlag(flags, 'check'), dryRun: hasFlag(flags, 'dry-run'), yes: hasFlag(flags, 'yes')},
    createNodeUpdateDeps(forwardFlags, apiKey ? {ASSETHUB_API_KEY: apiKey} : {}),
  ).finally(async () => {
    if (installs) await rm(`${cachePath}.lock`, {force: true})
  })
  // Every answer from the registry refreshes the daily hint, so it never nags about an installed version.
  await writeUpdateCheck(
    cachePath,
    report.status === 'updated' ? report.to : report.latest,
  ).catch(() => undefined)
  print(report)
  return
}

export const commandDoctor = async (flags: Flags): Promise<void> => {
  stderr.write('Checking AssetHub connection…\n')
  const diagnosed = await diagnose({
    resolveAuth: () => resolveAuth(flags),
    includeMcp: hasFlag(flags, 'mcp'),
    timeoutMs: parsePositiveIntegerFlag(flags, 'timeout-ms', 15000),
  })
  const setup = hasFlag(flags, 'setup')
    ? await setupCheck(flags)
    : undefined
  const report = setup
    ? {
        ...diagnosed,
        ok: diagnosed.ok && setup.status === 'pass',
        checks: [...diagnosed.checks, setup],
      }
    : diagnosed
  print(report)
  if (!report.ok) process.exitCode = 2
  return
}

export const commandProject = async (
  subcommand: string | undefined,
  positionals: string[],
  flags: Flags,
): Promise<void> => {
  if (subcommand !== 'ingest')
    throw new Error('Use project ingest <source-dir> --out-dir <directory>')
  const result = await ingestProjectSources({
    sourceDir: requirePositional(positionals, 2, 'source-dir'),
    outDir: requireFlag(flags, 'out-dir'),
    excludedDirectories: getFlagValues(flags, 'exclude-dir').map(
      value => assertFlagHasValue(value, '--exclude-dir <relative-path>'),
    ),
    onProgress: message => {
      stderr.write(`[ingest] ${message}\n`)
    },
  })
  print(result)
  if (result.status !== 'complete') process.exitCode = 3
  return
}
