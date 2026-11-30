import {
  executeRecorded,
  hasRecordedOperation,
  openExecutionSession,
  resumeRecorded,
} from '../execution.js'
import {resumeNodeMeshBatch} from '../nodeMeshBatch.js'
import type {MeshComposeRequest} from '@assethub/api-client'
import {
  getFlag,
  getFlagValues,
  hasFlag,
  print,
  readJsonArgument,
  requireFlag,
} from '../cli/args.js'
import {
  canvasNodeFlag,
  executionOptions,
  printRecorded,
  selectedCanvasId,
  stateOptions,
} from '../cli/productionWatch.js'
import type {CommandContext} from '../cli/types.js'
import {
  COMPOSER_SKILL_ASSEMBLY_MODEL,
  COMPOSER_STAGED_FIT_MODEL,
  COMPOSER_STAGED_FIT_PLUS_MODEL,
  COMPOSER_V6_MODEL,
  composerInputFromRun,
  composerPartFlag,
  defaultComposerWaitTimeout,
  resolveComposerModel,
  selectComposerAgentModel,
} from './composerHelpers.js'
import {commandComposerRefine} from './composerRefine.js'

/**
 * The Part Composer node's "Optimize output" presets: the share of geometry the full-resolution bake keeps
 * (textures become WebP). Assembly always uses its own shrunk parts; this only sizes the delivered mesh.
 */
const COMPOSER_OPTIMIZE_RATIOS = {
  light: 0.75,
  medium: 0.5,
  heavy: 0.25,
} as const

const composerOptimizePresets = ['off', 'light', 'medium', 'heavy'] as const

export const commandComposer = async (
  subcommand: string | undefined,
  ctx: CommandContext,
) => {
  if (subcommand === 'models') {
    print(await ctx.client.v2.getMeshComposers())
    return
  }
  if (subcommand === 'refine') {
    await commandComposerRefine(ctx)
    return
  }
  if (subcommand !== 'run') throw new Error('Use composer models|refine|run')
  const model = resolveComposerModel(getFlag(ctx.flags, 'model'))
  if (model === COMPOSER_SKILL_ASSEMBLY_MODEL) {
    // V5.1 is not a compose model: the server runs it as a codex refinement.
    if (hasFlag(ctx.flags, 'node'))
      throw new Error(
        'Skill assembly (V5.1) takes --part and --reference, not --node',
      )
    if (hasFlag(ctx.flags, 'mode'))
      throw new Error('Skill assembly (V5.1) has no quick/quality mode')
    if (hasFlag(ctx.flags, 'optimize'))
      throw new Error(
        '--optimize applies to composition, not Skill assembly (V5.1)',
      )
    await commandComposerRefine(ctx, {skillAssembly: true})
    return
  }
  if (hasFlag(ctx.flags, 'reasoning'))
    throw new Error('--reasoning applies only to Skill assembly (V5.1)')
  const optimizeFlag = getFlag(ctx.flags, 'optimize')
  if (
    optimizeFlag != null &&
    !(composerOptimizePresets as readonly string[]).includes(optimizeFlag)
  )
    throw new Error('--optimize must be off, light, medium or heavy')
  const optimize = optimizeFlag as
    | (typeof composerOptimizePresets)[number]
    | undefined
  const nodeId = canvasNodeFlag(ctx.flags)
  if (optimize && nodeId)
    throw new Error(
      "--optimize is not available with --node; set the node's Optimize output instead",
    )
  const fromRun = getFlag(ctx.flags, 'from-run')
  const json = getFlag(ctx.flags, 'input-json')
  const parts = getFlagValues(ctx.flags, 'part')
  if (
    (fromRun && (json || parts.length || getFlag(ctx.flags, 'reference'))) ||
    (json && (parts.length || getFlag(ctx.flags, 'reference')))
  )
    throw new Error(
      'Choose --from-run, --input-json, or --part with --reference',
    )
  const previous = fromRun ? await ctx.client.v2.getRun(fromRun) : undefined
  if (previous && previous.operation !== 'mesh.compose')
    throw new Error('--from-run must identify a mesh.compose execution')
  const input: Record<string, unknown> = nodeId
    ? {}
    : previous
      ? composerInputFromRun(previous, 'mesh.compose')
      : json
        ? await readJsonArgument(json, '--input-json')
        : {
            parts: parts.map(composerPartFlag),
            fullBodyImageAssetId: requireFlag(ctx.flags, 'reference'),
          }
  delete input.executionContext
  const baseBody = getFlag(ctx.flags, 'base-body')
  if (baseBody) {
    if (nodeId)
      throw new Error('--base-body applies to explicit parts, not --node')
    input.baseBodyAssetId = baseBody
    if (
      Array.isArray(input.parts) &&
      !input.parts.some((part: {assetId?: string}) => part.assetId === baseBody)
    )
      input.parts.unshift({assetId: baseBody, canonicalKey: 'base_body'})
  }
  const wholeGuideMesh = getFlag(ctx.flags, 'whole-guide-mesh')
  if (wholeGuideMesh != null) {
    if (!/^mesh_[1-9]\d*$/.test(wholeGuideMesh))
      throw new Error(
        '--whole-guide-mesh must be a mesh asset id such as mesh_42',
      )
    input.wholeGuide = {enabled: true, guideMeshAssetId: wholeGuideMesh}
  } else if (hasFlag(ctx.flags, 'whole-guide')) {
    input.wholeGuide = {enabled: true}
  }
  if (
    !nodeId &&
    (!Array.isArray(input.parts) ||
      !input.parts.length ||
      !input.fullBodyImageAssetId)
  )
    throw new Error('Composer requires parts[] and fullBodyImageAssetId')
  const mode = getFlag(ctx.flags, 'mode')
  if (mode != null && mode !== 'quick' && mode !== 'quality')
    throw new Error('--mode must be quick or quality')
  if (mode) input.mode = mode
  if (model) input.agentVersion = model
  if (input.agentVersion === COMPOSER_STAGED_FIT_MODEL)
    defaultComposerWaitTimeout(ctx.flags, 45 * 60 * 1000)
  // V5.3 adds recovery regenerations and modular fit repair on top of V5.2.
  if (input.agentVersion === COMPOSER_STAGED_FIT_PLUS_MODEL)
    defaultComposerWaitTimeout(ctx.flags, 95 * 60_000)
  if (input.agentVersion === COMPOSER_V6_MODEL) {
    // V6 re-plans every part from its own drawing; ml fails the run without one.
    const missing = (Array.isArray(input.parts) ? input.parts : [])
      .filter(
        (part: {
          assetId?: string
          partImageAssetId?: string
          partTaskId?: string
        }) => !part.partImageAssetId && !part.partTaskId,
      )
      .map((part: {assetId?: string}) => part.assetId)
    if (missing.length)
      throw new Error(
        `Auto assemble (V6) needs each part's drawing; pass --part <mesh-id>=<part-image-id> for: ${missing.join(', ')}`,
      )
    defaultComposerWaitTimeout(ctx.flags, 95 * 60_000)
  }
  const agentModel = getFlag(ctx.flags, 'agent-model')
  if (agentModel) {
    const capabilities = await ctx.client.v2.getMeshRefinementModes()
    const selected = selectComposerAgentModel(
      capabilities.agentModels,
      agentModel,
    )!
    input.agentRuntime = {provider: selected.provider, model: selected.id}
  }
  if (optimize) {
    // --from-run rebuilds its input without the base body, so the previous run is asked too.
    const previousSource =
      previous?.resolvedInput ?? previous?.input ?? previous?.requestedInput
    if (
      optimize !== 'off' &&
      (input.baseBodyAssetId || previousSource?.baseBodyAssetId)
    )
      throw new Error(
        '--optimize cannot be combined with a base body (baseBodyAssetId)',
      )
    if (optimize === 'off') delete input.decimateRatio
    else input.decimateRatio = COMPOSER_OPTIMIZE_RATIOS[optimize]
  }
  const name = getFlag(ctx.flags, 'name')
  if (name) input.projectName = name
  const transforms = getFlag(ctx.flags, 'transforms-json')
  if (transforms)
    input.transforms = await readJsonArgument(transforms, '--transforms-json')
  if (previous && input.transforms) {
    delete input.quickRunId
    delete input.quickScene
  }
  const canvasId = selectedCanvasId(ctx.flags) ?? previous?.canvas.id
  if (previous && canvasId !== previous.canvas.id)
    throw new Error(
      'Recomposition must use the original canvas to retain lineage',
    )
  const operationId = getFlag(ctx.flags, 'operation-id')
  if (nodeId && operationId) {
    const resumeOptions = {
      ...stateOptions(ctx),
      operationId,
      expectedCanvasId: canvasId,
      expectedCanvasNodeId: nodeId,
      expectedOperation: 'mesh.compose' as const,
      expectedBody: input,
    }
    // A mesh batch reserves its root key even though its paid requests have child keys.
    await resumeNodeMeshBatch(resumeOptions)
    if (await hasRecordedOperation(resumeOptions.stateDir, operationId)) {
      await printRecorded(ctx, await resumeRecorded(resumeOptions))
      return
    }
  }
  const session = await openExecutionSession({
    ...stateOptions(ctx),
    canvasId,
    operation: 'mesh.compose',
    ...(nodeId ? {create: false} : {}),
  })
  if (nodeId) {
    const {items} = await ctx.client.v2.listCanvasNodes(session.canvas.id)
    const target = items.find(item => item.nodeId === nodeId)
    if (
      !target ||
      !['production-3d', 'part-composer'].includes(target.type) ||
      !target.actions.includes('mesh.compose')
    )
      throw new Error('Composition is unavailable for this canvas node')
  }
  const queued = await executeRecorded(
    session,
    'mesh.compose',
    input as Omit<MeshComposeRequest, 'executionContext'>,
    {
      ...executionOptions(ctx.flags),
      ...(previous ? {parentRunId: previous.runId} : {}),
      ...(nodeId ? {canvasNode: {nodeId}} : {}),
    },
  )
  await printRecorded(ctx, queued)
}
