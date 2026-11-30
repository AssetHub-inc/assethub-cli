import {type BrowserLoginResult, runBrowserLogin} from '../browserLogin.js'
import {assignWorkspaceProfileNames} from '../browserLoginProfiles.js'
import {promptHidden} from '../setupCommand.js'
import {createAssetHubClient, createWorkspaceClient} from '@assethub/api-client'
import {env, stderr, stdin} from 'node:process'
import {getFlag, hasFlag, print, readStdin} from '../cli/args.js'
import {
  canDiscoverPersonalKey,
  getConfigPath,
  getProfileName,
  isPersonalProfile,
  personalAccount,
  personalProfileAuthentication,
  preferredApiKey,
  readAuthConfig,
  rememberPersonalProfile,
  resolveAuth,
  workspaceAuth,
  writeAuthConfig,
} from '../cli/auth.js'
import {
  type AuthProfile,
  type Flags,
  type ResolvedAuth,
  defaultBaseUrl,
} from '../cli/types.js'

// `--api-key-stdin` / `--access-token-stdin` typed into a terminal used to wait
// for end-of-input (Ctrl+D / Ctrl+Z) with no prompt, so pressing Enter after a
// paste looked like it did nothing and the key was never saved. A terminal now
// gets a hidden one-line prompt; piped input is read to the end as before.
const readSecretFromStdin = async (label: string): Promise<string> =>
  stdin.isTTY
    ? await promptHidden(`Paste your ${label} and press Enter: `)
    : (await readStdin()).trim()

export const commandAuth = async (
  subcommand: string | undefined,
  flags: Flags,
): Promise<void> => {
  const profile = getProfileName(flags)
  const configPath = getConfigPath(flags)

  if (subcommand === 'login') {
    if (hasFlag(flags, 'access-token-stdin')) {
      if (hasFlag(flags, 'api-key-stdin') || getFlag(flags, 'api-key'))
        throw new Error('Choose user access-token login or API-key login')
      const accessToken = await readSecretFromStdin('AssetHub access token')
      const baseUrl =
        getFlag(flags, 'base-url') ??
        env.ASSETHUB_API_BASE_URL ??
        defaultBaseUrl
      const workspaceMfaToken = env.ASSETHUB_WORKSPACE_MFA?.trim() || undefined
      const account = await createWorkspaceClient({
        accessToken,
        workspaceMfaToken,
        baseUrl,
      }).list()
      const config = await readAuthConfig(configPath)
      await writeAuthConfig(configPath, {
        ...config,
        defaultProfile: profile,
        profiles: {
          ...config.profiles,
          [profile]: {
            accessToken,
            workspaceMfaToken,
            baseUrl,
            userId: account.userId,
            updatedAt: new Date().toISOString(),
          },
        },
      })
      print({
        success: true,
        authentication: 'user',
        userId: account.userId,
        profile,
        baseUrl,
        configPath,
        verified: true,
      })
      return
    }
    // Browser login only when no credential is supplied any other way, so the
    // flag/stdin/env paths below stay exactly as they were.
    // ASSETHUB_BROWSER_LOGIN_NO_OPEN=1 is the env form of --no-browser (SSH, tests).
    const noBrowser =
      hasFlag(flags, 'no-browser') ||
      env.ASSETHUB_BROWSER_LOGIN_NO_OPEN === '1'
    // Without a TTY (agent shells, `!` prompts) a bare login used to fail with
    // "API key is empty", so it starts the browser flow too; CI keeps the error.
    const ci = Boolean((env.CI ?? '').trim()) && env.CI !== 'false'
    if (
      !hasFlag(flags, 'api-key-stdin') &&
      !getFlag(flags, 'api-key') &&
      !(env.ASSETHUB_API_KEY ?? '').trim() &&
      (noBrowser || Boolean(stdin.isTTY && stderr.isTTY) || !ci)
    ) {
      const baseUrl =
        getFlag(flags, 'base-url') ??
        env.ASSETHUB_API_BASE_URL ??
        defaultBaseUrl
      const controller = new AbortController()
      const onSigint = () => controller.abort()
      process.once('SIGINT', onSigint)
      let login: BrowserLoginResult
      try {
        login = await runBrowserLogin({
          baseUrl,
          noBrowser,
          signal: controller.signal,
          write: text => stderr.write(text),
        })
      } finally {
        process.removeListener('SIGINT', onSigint)
      }
      if (login.personal) {
        const {key, userId, startWorkspace} = login.personal
        const updatedAt = new Date().toISOString()
        const config = await readAuthConfig(configPath)
        const saved: AuthProfile = {
          apiKey: key.secret,
          authentication: 'personal',
          userId,
          baseUrl,
          updatedAt,
        }
        let selected: {id: string; name: string} | null = null
        let warning: string | undefined
        if (startWorkspace) {
          try {
            const client = createWorkspaceClient({
              accessToken: key.secret,
              baseUrl,
            })
            const result = await client.select(startWorkspace.id)
            if (
              result.workspaceId !== startWorkspace.id ||
              result.mfa.status === 'setup_required' ||
              result.mfa.status === 'verify_required'
            )
              throw new Error('Workspace selection needs more verification')
            saved.workspaceId = startWorkspace.id
            selected = startWorkspace
          } catch (error) {
            warning = `Could not select workspace "${startWorkspace.name}" (${error instanceof Error ? error.message : 'unknown error'}). Run: assethub workspace use ${startWorkspace.id}`
          }
        }
        await writeAuthConfig(configPath, {
          ...config,
          defaultProfile: profile,
          profiles: {...config.profiles, [profile]: saved},
        })
        stderr.write(
          `Logged in with a personal API key (...${key.lastFour}) for all your workspaces. Profile: ${profile}. Switch workspace with: assethub workspace use <id> (see: assethub workspace list)\n`,
        )
        if (warning) stderr.write(`Warning: ${warning}\n`)
        print({
          success: true,
          authentication: 'personal',
          mode: 'personal',
          profile,
          baseUrl,
          configPath,
          verified: true,
          userId,
          apiKey: {
            id: key.id,
            name: key.name,
            lastFour: key.lastFour,
            expiresAt: key.expiresAt,
          },
          workspace: selected,
        })
        return
      }
      const names = assignWorkspaceProfileNames(
        login.workspaces,
        hasFlag(flags, 'profile') ? profile : undefined,
      )
      const updatedAt = new Date().toISOString()
      const config = await readAuthConfig(configPath)
      const savedProfiles = {...config.profiles}
      login.workspaces.forEach((workspace, index) => {
        savedProfiles[names[index]!] = {
          apiKey: workspace.apiKey.secret,
          baseUrl,
          updatedAt,
        }
      })
      const defaultProfile = names[0]!
      await writeAuthConfig(configPath, {
        ...config,
        defaultProfile,
        profiles: savedProfiles,
      })
      const count = login.workspaces.length
      const lines = [
        `Logged in to ${count} workspace${count === 1 ? '' : 's'}:`,
        ...login.workspaces.map(
          (workspace, index) =>
            `  ${index === 0 ? '*' : ' '} ${names[index]}   ${workspace.name}   key ...${workspace.apiKey.lastFour}`,
        ),
      ]
      if (login.failed.length > 0) {
        lines.push(
          `Could not authorize ${login.failed.length} workspace${login.failed.length === 1 ? '' : 's'}:`,
          ...login.failed.map(item => `    ${item.id}  ${item.reason}`),
        )
      }
      lines.push(
        `Default profile: ${defaultProfile}. Use another with: assethub <command> --profile <name>`,
      )
      stderr.write(`${lines.join('\n')}\n`)
      const first = login.workspaces[0]!
      const summary = (
        workspace: BrowserLoginResult['workspaces'][number],
      ) => ({
        id: workspace.apiKey.id,
        name: workspace.apiKey.name,
        lastFour: workspace.apiKey.lastFour,
      })
      print({
        success: true,
        authentication: 'browser',
        baseUrl,
        configPath,
        verified: true,
        defaultProfile,
        profile: defaultProfile,
        workspace: {id: first.id, name: first.name},
        apiKey: summary(first),
        profiles: login.workspaces.map((workspace, index) => ({
          profile: names[index],
          workspace: {id: workspace.id, name: workspace.name},
          apiKey: summary(workspace),
        })),
        failed: login.failed,
      })
      return
    }
    const apiKey = hasFlag(flags, 'api-key-stdin')
      ? await readSecretFromStdin('AssetHub API key')
      : (getFlag(flags, 'api-key') ?? env.ASSETHUB_API_KEY ?? '').trim()
    if (apiKey.length === 0) {
      throw new Error(
        'API key is empty. Pass --api-key, use --api-key-stdin, or set ASSETHUB_API_KEY.',
      )
    }

    const baseUrl =
      getFlag(flags, 'base-url') ?? env.ASSETHUB_API_BASE_URL ?? defaultBaseUrl
    const config = await readAuthConfig(configPath)
    const authentication = personalProfileAuthentication(
      apiKey,
      baseUrl,
      config.profiles?.[profile],
    )
    const account = await personalAccount({apiKey, baseUrl, authentication})
    const personal = account !== undefined
    if (!personal && !hasFlag(flags, 'skip-verify')) {
      const client = createAssetHubClient({apiKey, baseUrl})
      await client.v2.listModels()
    }

    const profiles = config.profiles ?? {}
    profiles[profile] = {
      apiKey,
      baseUrl,
      ...(account
        ? {authentication: 'personal' as const, userId: account.userId}
        : {}),
      updatedAt: new Date().toISOString(),
    }
    await writeAuthConfig(configPath, {
      ...config,
      defaultProfile: profile,
      profiles,
    })

    print({
      success: true,
      profile,
      baseUrl,
      configPath,
      verified: personal || !hasFlag(flags, 'skip-verify'),
      ...(account ? {authentication: 'personal', userId: account.userId} : {}),
    })
    return
  }

  if (subcommand === 'status') {
    const config = await readAuthConfig(configPath)
    const current =
      config.profiles?.[
        getFlag(flags, 'profile') ?? config.defaultProfile ?? profile
      ]
    let apiAuth: ResolvedAuth | undefined
    const preferredKey = preferredApiKey(flags, current)
    if (
      canDiscoverPersonalKey(preferredKey) ||
      (preferredKey === current?.apiKey && isPersonalProfile(current))
    ) {
      apiAuth = await resolveAuth(flags)
      apiAuth.authentication = personalProfileAuthentication(
        apiAuth.apiKey,
        apiAuth.baseUrl,
        current,
      )
      const account = await personalAccount(apiAuth)
      if (account) {
        if (apiAuth.workspaceId)
          await createAssetHubClient(apiAuth).v2.getCapabilities()
        await rememberPersonalProfile(
          apiAuth,
          configPath,
          config,
          account.userId,
        )
        print({
          authenticated: true,
          authentication: 'personal',
          userId: account.userId,
          workspaceId: apiAuth.workspaceId,
          profile: apiAuth.profile,
          source: apiAuth.source,
          baseUrl: apiAuth.baseUrl,
        })
        return
      }
    }
    if (
      !hasFlag(flags, 'api-key') &&
      ((!hasFlag(flags, 'profile') && env.ASSETHUB_ACCESS_TOKEN?.trim()) ||
        (current?.accessToken && !current.apiKey))
    ) {
      const auth = await workspaceAuth(flags)
      const account = await auth.client.list()
      print({
        authenticated: true,
        authentication: 'user',
        userId: account.userId,
        workspaceCount: account.workspaces.length,
        profile: auth.profile,
        baseUrl: auth.baseUrl,
      })
      return
    }
    const auth = apiAuth ?? (await resolveAuth(flags))
    const client = createAssetHubClient({
      apiKey: auth.apiKey,
      baseUrl: auth.baseUrl,
      workspaceId: auth.workspaceId,
    })
    const models = await client.v2.listModels()
    print({
      authenticated: true,
      profile: auth.profile,
      source: auth.source,
      baseUrl: auth.baseUrl,
      modelCount: models.length,
    })
    return
  }

  if (subcommand === 'logout') {
    const config = await readAuthConfig(configPath)
    const selectedProfile =
      getFlag(flags, 'profile') ?? config.defaultProfile ?? profile
    const profiles = config.profiles ?? {}
    const existed = profiles[selectedProfile] != null
    delete profiles[selectedProfile]
    await writeAuthConfig(configPath, {
      defaultProfile:
        config.defaultProfile === selectedProfile
          ? undefined
          : config.defaultProfile,
      profiles,
    })
    print({
      success: true,
      profile: selectedProfile,
      removed: existed,
      configPath,
    })
    return
  }

  throw new Error(
    'Unknown auth command. Use "auth login", "auth status", or "auth logout".',
  )
}
