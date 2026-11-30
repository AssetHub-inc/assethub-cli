import {print, requireFlag, requirePositional} from '../cli/args.js'
import {internalV2Request, runInternalCommand} from '../cli/internalApi.js'
import type {CommandContext} from '../cli/types.js'
import type {CanvasExportStatus} from './graphExport.js'

type OrgSearchResponse = {
  orgs: {orgId: string; name: string; type: string; memberEmails: string[]}[]
}

type OrgWorkflowCanvasesResponse = {
  canvases: {
    projectId: number
    name: string
    updatedAt: string
    lastExport: {
      jobId: string
      status: CanvasExportStatus
      graphId: string | null
      rev: number | null
      sizeBytes: number | null
      error: string | null
      createdAt: string
    } | null
  }[]
}

/**
 * `assethub org search <query>` and `assethub org canvases --org <orgId>`:
 * the two reads an operator needs before `graph export-canvas`. Internal-only
 * on the server — a non-internal key gets 404, printed as-is with exit 2.
 */
export const commandOrg = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  if (subcommand === 'search') {
    const query = requirePositional(positionals, 2, 'query')
    await runInternalCommand(async () => {
      print(
        await internalV2Request<OrgSearchResponse>(
          ctx,
          'GET',
          `/orgs/search?q=${encodeURIComponent(query)}`,
        ),
      )
    })
    return
  }
  if (subcommand === 'canvases') {
    const orgId = requireFlag(ctx.flags, 'org')
    await runInternalCommand(async () => {
      print(
        await internalV2Request<OrgWorkflowCanvasesResponse>(
          ctx,
          'GET',
          `/orgs/${encodeURIComponent(orgId)}/workflow-canvases`,
        ),
      )
    })
    return
  }
  throw new Error('Unknown org command. Use "org search" or "org canvases".')
}
