import {
  executeRecorded,
  hasRecordedOperation,
  openExecutionSession,
  resumeRecorded,
} from '../execution.js'
import {executeNodeMeshBatch, resumeNodeMeshBatch} from '../nodeMeshBatch.js'
import {
  type MeshGenerationRequest,
  type Source,
  planProductionNodeMeshes,
} from '@assethub/api-client'
import {randomUUID} from 'node:crypto'
import {stderr} from 'node:process'
import {
  getFlag,
  hasFlag,
  pageOptions,
  parseBooleanFlag,
  parsePositiveIntegerFlag,
  print,
  readJsonArgument,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import {maybeDownloadUrls, withOptionalDownloads} from '../cli/downloads.js'
import {
  canvasNodeFlag,
  executionOptions,
  pollIfRequested,
  printNodeMeshBatch,
  printRecorded,
  selectedCanvasId,
  stateOptions,
} from '../cli/productionWatch.js'
import {
  graphSourceInput,
  recordedSource,
  requireSource,
  resolveSource,
} from '../cli/source.js'
import {missingSourceMessage} from '../cli/sourceJson.js'
import {type CommandContext, defaultMeshModelId} from '../cli/types.js'

const commandNodeMesh = async (ctx: CommandContext, nodeId: string) => {
  const body: Record<string, unknown> = {}
  const modelId = getFlag(ctx.flags, 'model-id')
  if (modelId) body.modelId = modelId
  const name = getFlag(ctx.flags, 'name')
  if (name) body.name = name
  if (hasFlag(ctx.flags, 'face-limit'))
    body.faceLimit = parsePositiveIntegerFlag(ctx.flags, 'face-limit', 1)
  if (hasFlag(ctx.flags, 'low-poly'))
    body.isLowPoly = parseBooleanFlag(ctx.flags, 'low-poly')
  if (hasFlag(ctx.flags, 'params-json')) {
    const params = await readJsonArgument(
      requireFlag(ctx.flags, 'params-json'),
      '--params-json',
    )
    if (
      Object.values(params).some(
        value =>
          typeof value !== 'string' &&
          typeof value !== 'boolean' &&
          !(typeof value === 'number' && Number.isFinite(value)),
      )
    )
      throw new Error(
        '--params-json values must be strings, booleans, or finite numbers',
      )
    body.params = params
  }
  const operationId = getFlag(ctx.flags, 'operation-id')
  const canvasId = selectedCanvasId(ctx.flags)
  const resumeOptions = {
    ...stateOptions(ctx),
    expectedCanvasId: canvasId,
    expectedCanvasNodeId: nodeId,
    expectedBody: body,
  }
  if (operationId) {
    const batch = await resumeNodeMeshBatch({...resumeOptions, operationId})
    if (batch) {
      await printNodeMeshBatch(ctx, batch)
      return
    }
    if (await hasRecordedOperation(resumeOptions.stateDir, operationId)) {
      await printRecorded(
        ctx,
        await resumeRecorded({
          ...resumeOptions,
          operationId,
          expectedOperation: 'mesh.generate',
        }),
      )
      return
    }
  }
  const session = await openExecutionSession({
    ...stateOptions(ctx),
    canvasId,
    operation: 'mesh.generate',
    create: false,
  })
  const {items} = await ctx.client.v2.listCanvasNodes(session.canvas.id)
  const target = items.find(item => item.nodeId === nodeId)
  if (!target)
    throw new Error('Canvas node is unavailable; read canvas nodes again')
  const finishedOrBusy = (status?: string) =>
    ['complete', 'completed', 'generating'].includes(status ?? '')
  if (target.type === 'production-3d') {
    const plan = planProductionNodeMeshes(items, nodeId)
    const batchId = operationId ?? randomUUID()
    stderr.write(`[nodes] batch ${batchId}\n`)
    await printNodeMeshBatch(
      ctx,
      await executeNodeMeshBatch(session, {
        ...executionOptions(ctx.flags),
        operationId: batchId,
        nodeId,
        body,
        ...plan,
      }),
    )
    return
  }
  if (!['mesh-gen', 'preview-asset', 'part-group'].includes(target.type))
    throw new Error('This canvas node cannot generate a mesh')
  if (
    target.meshStatus === 'generating' ||
    (target.type !== 'mesh-gen' && finishedOrBusy(target.meshStatus))
  ) {
    print({nodeId, skipped: true, meshStatus: target.meshStatus})
    return
  }
  if (!target.actions.includes('mesh.generate'))
    throw new Error('Mesh generation is unavailable for this node')
  await printRecorded(
    ctx,
    await executeRecorded(
      session,
      'mesh.generate',
      body as MeshGenerationRequest,
      {
        ...executionOptions(ctx.flags),
        canvasNode: {nodeId},
      },
    ),
  )
}

export const commandMesh = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  if (subcommand === 'list') {
    print(
      await ctx.client.v2.listMeshes({
        query: getFlag(ctx.flags, 'query'),
        ...pageOptions(ctx.flags),
      }),
    )
    return
  }

  if (subcommand === 'get') {
    print(
      await ctx.client.v2.getAsset(
        requirePositional(positionals, 2, 'mesh-asset-id'),
      ),
    )
    return
  }

  if (subcommand === 'download') {
    const assetId = requirePositional(positionals, 2, 'mesh-asset-id')
    const asset = await ctx.client.v2.getAsset(assetId)
    const downloads = await maybeDownloadUrls(
      {...ctx.flags, download: true},
      asset,
    )
    print({asset, downloads})
    return
  }

  if (subcommand === 'generate') {
    const nodeId = canvasNodeFlag(ctx.flags)
    if (nodeId) {
      await commandNodeMesh(ctx, nodeId)
      return
    }
    const inputJson = getFlag(ctx.flags, 'input-json')
    const input = inputJson
      ? await readJsonArgument(inputJson, '--input-json')
      : {
          modelId: getFlag(ctx.flags, 'model-id') ?? defaultMeshModelId,
          name: getFlag(ctx.flags, 'name'),
          faceLimit:
            getFlag(ctx.flags, 'face-limit') == null
              ? undefined
              : parsePositiveIntegerFlag(ctx.flags, 'face-limit', 1),
          isLowPoly: parseBooleanFlag(ctx.flags, 'low-poly'),
        }
    const session = await openExecutionSession({
      ...stateOptions(ctx),
      canvasId: selectedCanvasId(ctx.flags),
      operation: 'mesh.generate',
    })
    const graphInput = await graphSourceInput(ctx, session.canvas.id)
    const source =
      graphInput?.source ??
      (await recordedSource(
        ctx,
        inputJson
          ? (input.source as Source | undefined)
          : await resolveSource({
              flags: ctx.flags,
              client: ctx.client,
              fileMediaType: 'image',
              preferUploadId: true,
            }),
      ))
    if (source) input.source = source
    if (Array.isArray(input.sources))
      input.sources = await Promise.all(
        input.sources.map(source => recordedSource(ctx, source as Source)),
      )
    if (!input.source && !input.sources) throw new Error(missingSourceMessage)
    await printRecorded(
      ctx,
      await executeRecorded(
        session,
        'mesh.generate',
        input as MeshGenerationRequest,
        {...executionOptions(ctx.flags), graphSource: graphInput?.graphSource},
      ),
    )
    return
  }

  if (subcommand === 'retopo') {
    const queued = await ctx.client.v2.retopo({
      source: await requireSource({
        flags: ctx.flags,
        client: ctx.client,
        fileMediaType: 'mesh',
      }),
      modelId: requireFlag(ctx.flags, 'model-id'),
      name: getFlag(ctx.flags, 'name'),
      faceLevel: getFlag(ctx.flags, 'face-level'),
      polygonType: getFlag(ctx.flags, 'polygon-type'),
    })
    const job = await pollIfRequested({ctx, jobId: queued.jobId})
    print(await withOptionalDownloads(ctx.flags, {queued, job}))
    return
  }

  throw new Error(
    'Unknown mesh command. Use "mesh list|get|download|generate|retopo".',
  )
}
