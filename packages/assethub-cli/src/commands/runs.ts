import {resumeRecorded, waitForExecution} from '../execution.js'
import {resumeNodeMeshBatch} from '../nodeMeshBatch.js'
import {formatExecutionSummaryLines} from '../productionOneShot.js'
import {buildRunUploadPlan, formatBytes} from '../runsUpload/buildRunUpload.js'
import {readGraphFolder} from '../runsUpload/graphFolder.js'
import {uploadRun} from '../runsUpload/uploadRun.js'
import {resolve} from 'node:path'
import {stderr, stdout} from 'node:process'
import {
  getFlag,
  getFlagValues,
  hasFlag,
  pageOptions,
  parseNonNegativeIntegerFlag,
  print,
  requirePositional,
} from '../cli/args.js'
import {maybeDownloadUrls} from '../cli/downloads.js'
import {
  canvasForRead,
  executionExitCode,
  printNodeMeshBatch,
  printRecorded,
  stateOptions,
  watchOptions,
} from '../cli/productionWatch.js'
import type {CommandContext, Flags} from '../cli/types.js'

/**
 * `assethub runs upload <path>` — push a local artifact-graph run folder to
 * Production Control.
 *
 * The wire format is `ag.registry.v1`, identical to what the Cloudflare
 * ag-registry accepts, so the same folder can go to either destination without
 * conversion. See src/runsUpload/ for the plan/transport split, and
 * src/runsUpload/controlEndpoints.ts for every path and size limit.
 */
export const commandRuns = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  if (subcommand === 'list') {
    const {canvas} = await canvasForRead(ctx)
    print(await ctx.client.v2.listCanvasRuns(canvas.id, pageOptions(ctx.flags)))
    return
  }
  if (subcommand === 'get' || subcommand === 'watch' || subcommand === 'wait') {
    const id = requirePositional(positionals, 2, 'run-id')
    // `wait` is `watch` under a name that matches how long-running waits are
    // asked for elsewhere in the CLI; both poll the same way (429s are
    // retried inside the client's own request layer, same as every other
    // poll loop in this file) and accept the same --interval-ms/--timeout-ms.
    const execution =
      subcommand === 'get'
        ? await ctx.client.v2.getRun(id)
        : await waitForExecution(ctx.client, id, watchOptions(ctx.flags))
    if (subcommand === 'get' && hasFlag(ctx.flags, 'summary')) {
      stdout.write(`${formatExecutionSummaryLines(execution).join('\n')}\n`)
    } else {
      const downloads = await maybeDownloadUrls(ctx.flags, execution.outputs)
      print({execution, ...(downloads ? {downloads} : {})})
    }
    process.exitCode = executionExitCode(execution)
    return
  }
  if (subcommand === 'resume') {
    const batch = await resumeNodeMeshBatch({
      ...stateOptions(ctx),
      operationId: requirePositional(positionals, 2, 'operation-id'),
    })
    if (batch) {
      await printNodeMeshBatch(ctx, batch)
      return
    }
    const result = await resumeRecorded({
      ...stateOptions(ctx),
      operationId: requirePositional(positionals, 2, 'operation-id'),
    })
    await printRecorded(ctx, result)
    return
  }
  const args = parseRunsUploadArgs(subcommand, positionals, ctx.flags)

  const folder = await readGraphFolder(resolve(args.folderPath))
  const plan = await buildRunUploadPlan({
    folder,
    graphId: args.graphId,
    streamId: args.streamId,
    rev: args.rev,
    description: args.description,
    tags: args.tags,
  })
  for (const warning of plan.warnings) {
    stderr.write(`[warn] ${warning}\n`)
  }

  const summary = runsUploadSummary(folder.path, plan)

  // --dry-run stops here on purpose: everything above is the validation a
  // corrupt run folder fails, so this is how you find out before production
  // sees it.
  if (args.dryRun) {
    print(runsUploadDryRunReport(summary, plan, ctx.auth.baseUrl))
    return
  }

  const result = await uploadRun({
    plan,
    baseUrl: ctx.auth.baseUrl,
    apiKey: ctx.auth.apiKey,
    workspaceId: ctx.auth.workspaceId,
    skipRegister: args.skipRegister,
    onProgress: event => {
      if (event.kind === 'register') {
        stderr.write(`[upload] register graph=${event.graphId}\n`)
        return
      }
      if (event.kind === 'blob') {
        stderr.write(
          `[upload] blob ${event.index + 1}/${event.total} ${event.status} ` +
            `${event.blob.name} (${formatBytes(event.blob.size)})\n`,
        )
        return
      }
      stderr.write(
        `[upload] snapshot graph=${event.graphId} rev=${event.rev}\n`,
      )
    },
  })

  print({...summary, ...result})
}

export type RunsUploadArgs = {
  folderPath: string
  graphId: string | undefined
  streamId: string | undefined
  rev: number | undefined
  description: string
  tags: string[]
  dryRun: boolean
  skipRegister: boolean
}

/**
 * Everything `runs upload` decides from argv, split out from the command so the
 * subcommand routing and flag handling are testable without a filesystem, an
 * API key, or a network.
 */
export const parseRunsUploadArgs = (
  subcommand: string | undefined,
  positionals: string[],
  flags: Flags,
): RunsUploadArgs => {
  if (subcommand !== 'upload') {
    throw new Error('Unknown runs command. Use "runs upload <path>".')
  }
  const folderPath = positionals[2]
  if (folderPath == null || folderPath.trim().length === 0) {
    throw new Error(
      'assethub runs upload needs the path to a run folder (the directory holding manifest.json, nodes.jsonl and edges.jsonl).',
    )
  }
  return {
    folderPath,
    graphId: getFlag(flags, 'graph-id'),
    streamId: getFlag(flags, 'stream-id'),
    rev: parseNonNegativeIntegerFlag(flags, 'rev'),
    description: getFlag(flags, 'description') ?? '',
    tags: getFlagValues(flags, 'tag'),
    dryRun: hasFlag(flags, 'dry-run'),
    skipRegister: hasFlag(flags, 'skip-register'),
  }
}

type RunUploadPlanLike = Pick<
  Awaited<ReturnType<typeof buildRunUploadPlan>>,
  | 'graphId'
  | 'streamId'
  | 'rev'
  | 'graphHash'
  | 'counts'
  | 'sizes'
  | 'blobs'
  | 'warnings'
>

export const runsUploadSummary = (
  runFolder: string,
  plan: RunUploadPlanLike,
) => ({
  runFolder,
  graphId: plan.graphId,
  streamId: plan.streamId,
  rev: plan.rev,
  graphHash: plan.graphHash,
  counts: plan.counts,
  snapshotSize: formatBytes(plan.sizes.pushBytes),
  blobBytes: formatBytes(plan.counts.blobBytes),
})

export const runsUploadDryRunReport = (
  summary: ReturnType<typeof runsUploadSummary>,
  plan: RunUploadPlanLike,
  baseUrl: string,
) => ({
  dryRun: true,
  ...summary,
  warnings: plan.warnings,
  blobs: plan.blobs.map(blob => ({
    blobKey: blob.blobKey,
    name: blob.name,
    mime: blob.mime,
    size: blob.size,
  })),
  wouldUpload: `${plan.blobs.length} blob(s) then 1 snapshot to ${baseUrl}`,
})
