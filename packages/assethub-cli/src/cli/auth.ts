import {
  WorkspaceClientError,
  createAssetHubClient,
  createWorkspaceClient,
} from '@assethub/api-client'
import {randomUUID} from 'node:crypto'
import {chmod, mkdir, readFile, rename, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname, join} from 'node:path'
import {env} from 'node:process'
import {getFlag, hasFlag, requireFlag} from './args.js'
import {
  type AuthConfig,
  type AuthProfile,
  type CommandContext,
  type Flags,
  type ResolvedAuth,
  defaultBaseUrl,
  defaultProfileName,
} from './types.js'

export const getProfileName = (flags: Flags): string =>
  hasFlag(flags, 'profile') ? requireFlag(flags, 'profile') : defaultProfileName

export const getConfigPath = (flags: Flags): string =>
  getFlag(flags, 'config') ??
  env.ASSETHUB_CLI_CONFIG ??
  join(homedir(), '.assethub', 'config.json')

export const readAuthConfig = async (configPath: string): Promise<AuthConfig> => {
  try {
    const raw = await readFile(configPath, 'utf8')
    const parsed = JSON.parse(raw) as AuthConfig
    return {
      defaultProfile: parsed.defaultProfile,
      profiles: parsed.profiles ?? {},
    }
  } catch (error) {
    if (
      error != null &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return {profiles: {}}
    }
    throw error
  }
}

export const writeAuthConfig = async (
  configPath: string,
  config: AuthConfig,
): Promise<void> => {
  await mkdir(dirname(configPath), {recursive: true, mode: 0o700})
  const temporary = `${configPath}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600,
    flag: 'wx',
  })
  await rename(temporary, configPath)
  await chmod(configPath, 0o600)
}

export const isPersonalProfile = (
  profile?: Pick<AuthProfile, 'apiKey' | 'authentication'>,
) =>
  profile?.authentication === 'personal' ||
  Boolean(profile?.apiKey?.startsWith('ah_pat_'))

export const personalProfileAuthentication = (
  apiKey: string,
  baseUrl: string,
  profile?: AuthProfile,
) =>
  profile?.apiKey === apiKey &&
  new URL(profile.baseUrl).origin === new URL(baseUrl).origin
    ? profile.authentication
    : undefined

export const canDiscoverPersonalKey = (key?: string) =>
  Boolean(key && (key.startsWith('ah_pat_') || /^sk_[a-f0-9]{64}$/i.test(key)))

export const preferredApiKey = (flags: Flags, stored?: AuthProfile) =>
  getFlag(flags, 'api-key') ??
  (hasFlag(flags, 'profile') || stored?.workspaceId || isPersonalProfile(stored)
    ? stored?.apiKey
    : env.ASSETHUB_API_KEY?.trim() || stored?.apiKey)

export const personalAccount = async (
  auth: Pick<
    ResolvedAuth,
    'apiKey' | 'baseUrl' | 'workspaceId' | 'authentication'
  >,
) => {
  const knownPersonal = isPersonalProfile(auth)
  if (!knownPersonal && !canDiscoverPersonalKey(auth.apiKey)) return undefined
  try {
    const account = await createWorkspaceClient({
      accessToken: auth.apiKey,
      baseUrl: auth.baseUrl,
      workspaceId: auth.workspaceId,
    }).list()
    if (account.authentication !== 'personal')
      throw new Error('Workspace API did not verify personal authentication')
    return account
  } catch (error) {
    if (
      !knownPersonal &&
      error instanceof WorkspaceClientError &&
      error.status === 401 &&
      error.code === 'PERSONAL_KEY_NOT_REGISTERED'
    )
      return undefined
    throw error
  }
}

export const rememberPersonalProfile = async (
  auth: ResolvedAuth,
  configPath: string,
  config: AuthConfig,
  userId: string,
) => {
  if (auth.source !== 'profile') return
  config.profiles = {
    ...config.profiles,
    [auth.profile]: {
      apiKey: auth.apiKey,
      authentication: 'personal',
      userId,
      workspaceId: config.profiles?.[auth.profile]?.workspaceId,
      baseUrl: auth.baseUrl,
      updatedAt: new Date().toISOString(),
    },
  }
  await writeAuthConfig(configPath, config)
}

export const resolveAuth = async (flags: Flags): Promise<ResolvedAuth> => {
  const explicitProfile = hasFlag(flags, 'profile')
    ? requireFlag(flags, 'profile')
    : undefined
  const overrideKey = hasFlag(flags, 'api-key')
    ? requireFlag(flags, 'api-key')
    : undefined
  const config =
    !overrideKey || explicitProfile
      ? await readAuthConfig(getConfigPath(flags))
      : undefined
  const profile =
    explicitProfile ?? config?.defaultProfile ?? defaultProfileName
  const storedProfile = config?.profiles?.[profile]
  const selected = Boolean(
    explicitProfile ||
    storedProfile?.workspaceId ||
    isPersonalProfile(storedProfile),
  )
  if (selected && (!storedProfile || (!storedProfile.apiKey && !overrideKey)))
    throw new Error(
      'Selected profile has no workspace API key. Use workspace use <id> or auth login --api-key-stdin --profile <name>.',
    )
  const baseUrl =
    getFlag(flags, 'base-url') ??
    (selected
      ? storedProfile!.baseUrl
      : (env.ASSETHUB_API_BASE_URL ?? storedProfile?.baseUrl ?? defaultBaseUrl))
  if (overrideKey)
    return {
      apiKey: overrideKey,
      baseUrl,
      profile,
      source: 'flag',
      workspaceId: getFlag(flags, 'workspace'),
    }
  if (selected && storedProfile?.apiKey) {
    if (
      (storedProfile.workspaceId ||
        isPersonalProfile(storedProfile) ||
        canDiscoverPersonalKey(storedProfile.apiKey)) &&
      new URL(baseUrl).origin !== new URL(storedProfile.baseUrl).origin
    )
      throw new Error(
        'Selected workspace belongs to another API origin; select a workspace for this origin or supply an explicit API key',
      )
    return {
      apiKey: storedProfile.apiKey,
      authentication: storedProfile.authentication,
      baseUrl,
      profile,
      source: 'profile',
      workspaceId: getFlag(flags, 'workspace') ?? storedProfile.workspaceId,
    }
  }
  if (env.ASSETHUB_API_KEY?.trim())
    return {
      apiKey: env.ASSETHUB_API_KEY,
      baseUrl,
      profile,
      source: 'env',
      workspaceId: getFlag(flags, 'workspace'),
    }
  if (storedProfile?.apiKey) {
    if (
      canDiscoverPersonalKey(storedProfile.apiKey) &&
      new URL(baseUrl).origin !== new URL(storedProfile.baseUrl).origin
    )
      throw new Error(
        'Saved API key belongs to another API origin; supply an explicit API key for this origin',
      )
    return {
      apiKey: storedProfile.apiKey,
      baseUrl,
      profile,
      source: 'profile',
      workspaceId: getFlag(flags, 'workspace') ?? storedProfile.workspaceId,
    }
  }
  throw new Error(
    'Missing workspace API key. Use "workspace use <id>" after user login, "auth login --api-key-stdin", or ASSETHUB_API_KEY.',
  )
}

export const createContext = async (
  flags: Flags,
  args: string[],
): Promise<CommandContext> => {
  const auth = await resolveAuth(flags)
  return {
    args,
    auth,
    flags,
    client: createAssetHubClient({
      apiKey: auth.apiKey,
      baseUrl: auth.baseUrl,
      workspaceId: auth.workspaceId,
    }),
  }
}

export const workspaceAuth = async (flags: Flags, allowPersonal = false) => {
  const configPath = getConfigPath(flags)
  const config = await readAuthConfig(configPath)
  const explicitProfile = hasFlag(flags, 'profile')
    ? requireFlag(flags, 'profile')
    : undefined
  const profile = explicitProfile ?? config.defaultProfile ?? defaultProfileName
  const stored = config.profiles?.[profile]
  const preferredKey = preferredApiKey(flags, stored)
  if (
    allowPersonal &&
    (canDiscoverPersonalKey(preferredKey) ||
      (preferredKey === stored?.apiKey && isPersonalProfile(stored)))
  ) {
    const auth = await resolveAuth(flags)
    auth.authentication = personalProfileAuthentication(
      auth.apiKey,
      auth.baseUrl,
      stored,
    )
    const knownPersonal = isPersonalProfile(auth)
    const account = knownPersonal ? undefined : await personalAccount(auth)
    if (knownPersonal || account) {
      if (account)
        await rememberPersonalProfile(auth, configPath, config, account.userId)
      return {
        configPath,
        config,
        profile,
        accessToken: auth.apiKey,
        workspaceMfaToken: undefined,
        baseUrl: auth.baseUrl,
        selectedWorkspaceId: auth.workspaceId,
        personal: true,
        client: createWorkspaceClient({
          accessToken: auth.apiKey,
          baseUrl: auth.baseUrl,
          workspaceId: auth.workspaceId,
        }),
      }
    }
  }
  const environmentToken = explicitProfile
    ? undefined
    : env.ASSETHUB_ACCESS_TOKEN?.trim()
  const accessToken = environmentToken || stored?.accessToken
  if (!accessToken)
    throw new Error(
      'Workspace management requires user authentication: auth login --access-token-stdin or ASSETHUB_ACCESS_TOKEN',
    )
  const baseUrl =
    getFlag(flags, 'base-url') ??
    (explicitProfile
      ? stored?.baseUrl
      : (env.ASSETHUB_API_BASE_URL ?? stored?.baseUrl)) ??
    defaultBaseUrl
  if (
    !environmentToken &&
    stored &&
    new URL(baseUrl).origin !== new URL(stored.baseUrl).origin
  )
    throw new Error(
      'Saved user authentication belongs to another API origin; log in for this origin',
    )
  const workspaceMfaToken =
    (!explicitProfile && env.ASSETHUB_WORKSPACE_MFA?.trim()) ||
    (stored && new URL(baseUrl).origin === new URL(stored.baseUrl).origin
      ? stored.workspaceMfaToken
      : undefined)
  return {
    configPath,
    config,
    profile,
    accessToken,
    workspaceMfaToken,
    baseUrl,
    selectedWorkspaceId: environmentToken ? undefined : stored?.workspaceId,
    personal: false,
    client: createWorkspaceClient({accessToken, workspaceMfaToken, baseUrl}),
  }
}

/** Base URL and workspace an MCP entry should target: explicit flags, then the selected profile, then defaults. */
export const resolveMcpTarget = async (
  flags: Flags,
): Promise<{baseUrl: string; workspaceId?: string}> => {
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
  return {baseUrl, workspaceId}
}
