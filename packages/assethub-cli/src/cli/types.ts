import {
  type ProductionAutomationImage,
  type Source,
  createAssetHubClient,
} from '@assethub/api-client'

export type Flags = Record<string, string | boolean | string[]>

export type ParsedArgs = {
  positionals: string[]
  flags: Flags
}

export type AuthProfile = {
  apiKey?: string
  authentication?: 'personal'
  accessToken?: string
  workspaceMfaToken?: string
  userId?: string
  workspaceId?: string
  baseUrl: string
  updatedAt: string
}

export type AuthConfig = {
  defaultProfile?: string
  profiles?: Record<string, AuthProfile>
}

export type ResolvedAuth = {
  apiKey: string
  authentication?: 'personal'
  workspaceId?: string
  baseUrl: string
  profile: string
  source: 'flag' | 'env' | 'profile'
}

export type CommandContext = {
  client: ReturnType<typeof createAssetHubClient>
  flags: Flags
  auth: ResolvedAuth
  /**
   * The raw argument slice, kept alongside the parsed flags because `Flags` is
   * keyed by flag name and so cannot say which of two different flags came
   * first. `production intervene` needs that order: an intervention batch's seq
   * order in the log is the operator's own order of decisions.
   */
  args: string[]
}

export type ProductionAnalyzeSourceInput = ProductionAutomationImage

export type SourceDescriptor =
  | {
      kind: 'source'
      source: Source
    }
  | {
      kind: 'file'
      path: string
      contentType?: string
    }
  | {
      kind: 'blob'
      blob: Blob
      fileName: string
      contentType?: string
    }

export const defaultBaseUrl = 'https://app.assethub.io'

export const defaultMeshModelId = 'meshGen.hunyuan31'

export const defaultProfileName = 'default'

export const defaultPartExtractorName = 'V1.5'

export type PartExtractorOption = {
  publicName: string
  apiValue: string
  aliases: readonly string[]
}

export type ProductionRunMode = 'approval' | 'full_auto'

export type DownloadManifestEntry = {
  url: string
  path: string
  contentType: string | null
  bytes: number
}

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
