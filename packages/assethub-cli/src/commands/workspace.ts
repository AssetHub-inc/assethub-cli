import {activeExecution} from '../execution.js'
import {AssetHubApiError, createAssetHubClient} from '@assethub/api-client'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {argv, env, stderr} from 'node:process'
import {
  getFlag,
  hasFlag,
  monorepoRootPath,
  parsePositiveIntegerFlag,
  print,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import {isPersonalProfile, workspaceAuth, writeAuthConfig} from '../cli/auth.js'
import type {Flags} from '../cli/types.js'

export const commandWorkspace = async (
  subcommand: string | undefined,
  positionals: string[],
  flags: Flags,
) => {
  const suppliedKey = hasFlag(flags, 'api-key')
    ? requireFlag(flags, 'api-key')
    : hasFlag(flags, 'profile')
      ? undefined
      : env.ASSETHUB_API_KEY?.trim()
  const auth = await workspaceAuth(
    flags,
    ['list', 'get', 'use'].includes(subcommand ?? ''),
  )
  if (
    ['members', 'invite', 'set-role', 'remove-member'].includes(
      subcommand ?? '',
    )
  ) {
    let workspaceId = getFlag(flags, 'workspace') ?? auth.selectedWorkspaceId
    if (!workspaceId)
      workspaceId = (await auth.client.list()).workspaces.find(
        item => item.active,
      )?.id
    if (!workspaceId)
      throw new Error(
        'Specify --workspace <id> or select one with workspace use <id>',
      )
    if (subcommand === 'members') {
      print(await auth.client.listMembers(workspaceId))
      return
    }
    const role =
      subcommand === 'invite'
        ? (getFlag(flags, 'role') ?? 'user')
        : subcommand === 'set-role'
          ? requireFlag(flags, 'role')
          : undefined
    if (role !== undefined && role !== 'user' && role !== 'admin')
      throw new Error('--role must be user or admin')
    stderr.write(`[workspace] ${subcommand} in ${workspaceId}…\n`)
    if (subcommand === 'invite')
      print(
        await auth.client.inviteMember(workspaceId, {
          email: requireFlag(flags, 'email'),
          role: role as 'user' | 'admin',
          ...(hasFlag(flags, 'resend') ? {resend: true} : {}),
        }),
      )
    else if (subcommand === 'set-role')
      print(
        await auth.client.setMemberRole(workspaceId, {
          userId: requirePositional(positionals, 2, 'user-id'),
          role: role as 'user' | 'admin',
        }),
      )
    else
      print(
        await auth.client.removeMember(
          workspaceId,
          requirePositional(positionals, 2, 'user-id'),
        ),
      )
    return
  }
  if (subcommand === 'list') {
    print(
      await auth.client.list({
        query: getFlag(flags, 'query'),
        cursor: getFlag(flags, 'cursor'),
        limit: hasFlag(flags, 'limit')
          ? parsePositiveIntegerFlag(flags, 'limit', 100)
          : undefined,
      }),
    )
    return
  }
  if (subcommand === 'get') {
    if (auth.personal && auth.selectedWorkspaceId) {
      const selected = await auth.client.select(auth.selectedWorkspaceId)
      if (!selected.workspace)
        throw new Error('Workspace API returned no selected workspace')
      print(selected.workspace)
      return
    }
    const account = await auth.client.list()
    const selected = auth.selectedWorkspaceId
    const workspace = account.workspaces.find(item =>
      selected ? item.id === selected : item.active,
    )
    if (!workspace)
      throw new Error('No workspace selected; use workspace use <id>')
    print(workspace)
    return
  }
  if (subcommand === 'create') {
    const name = requireFlag(flags, 'name')
    const operationId = getFlag(flags, 'operation-id') ?? randomUUID()
    activeExecution.operationId = operationId
    // The caller can replay the printed identity after an uncertain HTTP response.
    stderr.write(`[workspace] operation ${operationId}\n`)
    print({
      ...(await auth.client.create({name}, {idempotencyKey: operationId})),
      operationId,
    })
    return
  }
  if (subcommand !== 'use') throw new Error('Use workspace list|get|create|use')
  const workspaceId = requirePositional(positionals, 2, 'workspace-id')
  const selected = await auth.client.select(workspaceId)
  if (selected.workspaceId !== workspaceId)
    throw new Error('Workspace API returned an invalid selection scope')
  if (
    selected.mfa.status === 'setup_required' ||
    selected.mfa.status === 'verify_required'
  )
    throw new Error(
      'Workspace requires MFA. Complete verification in AssetHub, then provide the signed ah_workspace_mfa cookie through ASSETHUB_WORKSPACE_MFA together with your user access token',
    )
  const account = await auth.client.list()
  const workspace =
    selected.workspace ??
    account.workspaces.find(item => item.id === workspaceId)
  if (!workspace)
    throw new Error('Workspace is not available to this authenticated user')
  const profiles = auth.config.profiles ?? {}
  if (auth.personal) {
    if (account.authentication !== 'personal')
      throw new Error('Workspace API did not verify personal authentication')
    profiles[auth.profile] = {
      apiKey: auth.accessToken,
      authentication: 'personal',
      userId: account.userId,
      workspaceId,
      baseUrl: auth.baseUrl,
      updatedAt: new Date().toISOString(),
    }
    await writeAuthConfig(auth.configPath, {
      ...auth.config,
      defaultProfile: auth.profile,
      profiles,
    })
    print({
      workspaceId,
      workspace,
      profile: auth.profile,
      selected: true,
      baseUrl: auth.baseUrl,
    })
    return
  }
  const cached = Object.entries(profiles).find(
    ([, entry]) =>
      entry.userId === account.userId &&
      entry.workspaceId === workspaceId &&
      new URL(entry.baseUrl).origin === new URL(auth.baseUrl).origin &&
      entry.apiKey &&
      !isPersonalProfile(entry),
  )
  let apiKey: string | undefined
  for (const candidate of new Set([cached?.[1].apiKey, suppliedKey])) {
    if (!candidate) continue
    try {
      const capabilities = await createAssetHubClient({
        apiKey: candidate,
        baseUrl: auth.baseUrl,
      }).v2.getCapabilities()
      if (capabilities.ownerId === workspaceId) {
        apiKey = candidate
        break
      }
      if (candidate === cached?.[1].apiKey)
        throw new Error(
          'Saved API key does not belong to the selected workspace',
        )
    } catch (error) {
      if (!(error instanceof AssetHubApiError) || error.status !== 401)
        throw error
    }
  }
  if (!apiKey) {
    const issued = await auth.client.createApiKey(workspaceId, {
      name: 'AssetHub CLI',
    })
    if (issued.workspaceId !== workspaceId || !issued.key)
      throw new Error('Workspace API returned an invalid key scope')
    apiKey = issued.key
  }
  const profile = cached?.[0] ?? `workspace-${account.userId}-${workspaceId}`
  profiles[profile] = {
    apiKey,
    accessToken: auth.accessToken,
    workspaceMfaToken: auth.workspaceMfaToken,
    userId: account.userId,
    workspaceId,
    baseUrl: auth.baseUrl,
    updatedAt: new Date().toISOString(),
  }
  await writeAuthConfig(auth.configPath, {
    ...auth.config,
    defaultProfile: profile,
    profiles,
  })
  print({
    workspaceId,
    workspace,
    profile,
    selected: true,
    baseUrl: auth.baseUrl,
  })
}

export const WORKSPACE_PUBLIC_SUBCOMMANDS: readonly string[] = [
  'list',
  'get',
  'create',
  'use',
  'members',
  'invite',
  'set-role',
  'remove-member',
]

export const commandWorkspaceInternal = async (flags: Flags): Promise<void> => {
  if (!hasFlag(flags, 'internal')) {
    throw new Error(
      'Workspace operations currently require --internal and the AssetHub monorepo with its existing Infisical environment.',
    )
  }
  const root = monorepoRootPath
  const script = join(root, 'apps/frontend/scripts/assethub-workspace.ts')
  await readFile(script).catch(() => {
    throw new Error(
      'Internal workspace, moodboard and context operations require the AssetHub monorepo checkout and its native application dependencies.',
    )
  })
  await new Promise<void>((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        script,
        ...argv.slice(3).filter(arg => arg !== '--internal'),
      ],
      {
        cwd: root,
        env: {
          ...env,
          TSX_TSCONFIG_PATH: join(root, 'apps/frontend/tsconfig.json'),
        },
        stdio: 'inherit',
      },
    )
    child.once('error', reject)
    child.once('exit', code =>
      code === 0
        ? done()
        : reject(
            new Error(
              `Internal workspace operation exited with ${code ?? 'a signal'}`,
            ),
          ),
    )
  })
  return
}
