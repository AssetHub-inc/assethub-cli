import {buildAssemblyExperiment} from '../assemblyExperiment.js'
import {
  getFlag,
  getFlagValues,
  hasFlag,
  parseBooleanFlag,
  readJsonArgument,
  requireFlag,
} from '../cli/args.js'
import {
  isV4CharacterAssembly,
  resolvePartExtractorForAnalyze,
  resolveProductionBaseBody,
  resolveProductionSkillSelection,
  resolveSkillPlannerModel,
} from '../cli/partExtractor.js'
import {selectedCanvasId} from '../cli/productionWatch.js'
import type {CommandContext, Flags} from '../cli/types.js'

/** V4's default allowed models per quality, as on the canvas start card. */
const V4_DEFAULT_MESH_MODELS = {
  low: 'meshGen.tripo_p2_preview',
  high: 'meshGen.tripo_3_1',
} as const

/**
 * `--mesh-quality` / `--mesh-model`: the V4 start card's Mesh quality and its
 * allowed models, sent as `meshGeneration.preferences`. The run only uses the
 * listed models (fallback stays inside them); the server validates each model
 * for the quality and checks the rollout gate before billing.
 */
const resolveV4MeshPreferences = (flags: Flags, agentVersion: string) => {
  const quality = getFlag(flags, 'mesh-quality')
  const models = getFlagValues(flags, 'mesh-model').map(id =>
    id.startsWith('meshGen.') ? id : `meshGen.${id}`,
  )
  if (quality === undefined && models.length === 0) return undefined
  if (!isV4CharacterAssembly(agentVersion))
    throw new Error('--mesh-quality and --mesh-model require --part-extractor v4')
  if (quality !== undefined && quality !== 'low' && quality !== 'high')
    throw new Error('--mesh-quality must be low or high')
  if (new Set(models).size !== models.length)
    throw new Error('--mesh-model lists the same model twice')
  const selected = quality ?? 'low'
  const chosen = models.length > 0 ? models : [V4_DEFAULT_MESH_MODELS[selected]]
  const preferences = {
    quality: selected,
    low: selected === 'low' ? chosen : [V4_DEFAULT_MESH_MODELS.low],
    high: selected === 'high' ? chosen : [V4_DEFAULT_MESH_MODELS.high],
  }
  return {modelId: chosen[0]!, preferences}
}

export const resolveProductionAssemblyExperiment = async (
  ctx: CommandContext,
  agentVersion: string,
) => {
  if (getFlagValues(ctx.flags, 'part-count').length > 1)
    throw new Error('--part-count must be specified once')
  const assemblyExperimentJson = getFlag(ctx.flags, 'assembly-experiment')
  const assemblyExperiment = buildAssemblyExperiment({
    ...(assemblyExperimentJson === undefined
      ? {}
      : {
          json: await readJsonArgument(
            assemblyExperimentJson,
            '--assembly-experiment',
          ),
        }),
    garmentFit: getFlag(ctx.flags, 'garment-fit'),
    partCount: getFlag(ctx.flags, 'part-count'),
    ...(hasFlag(ctx.flags, 'whole-guide') ? {wholeGuide: true} : {}),
    wholeGuideMesh: getFlag(ctx.flags, 'whole-guide-mesh'),
  })
  if (assemblyExperiment !== undefined && !isV4CharacterAssembly(agentVersion))
    throw new Error(
      '--assembly-experiment, --garment-fit, --part-count and --whole-guide require a V4 or V5 Character Assembly --part-extractor',
    )
  return assemblyExperiment
}

/**
 * Everything `production analyze` sends besides the image source; shared with
 * `production batch` so a batch item is the same request.
 */
export const resolveProductionAnalyzeOptions = async (ctx: CommandContext) => {
    const agentVersion = resolvePartExtractorForAnalyze(ctx.flags)
    const baseBodyAssetId = resolveProductionBaseBody(ctx.flags)
    const bodyConstruction = getFlag(ctx.flags, 'body-construction')
    if (bodyConstruction !== undefined && bodyConstruction !== 'clothed-scaffold-v1')
      throw new Error('--body-construction must be clothed-scaffold-v1')
    if (bodyConstruction !== undefined && !isV4CharacterAssembly(agentVersion))
      throw new Error('--body-construction requires a V4 or V5 Character Assembly --part-extractor')
    const assemblyExperiment = await resolveProductionAssemblyExperiment(ctx, agentVersion)
    const skillPlannerModel = resolveSkillPlannerModel(ctx.flags)
    const autoRepair = parseBooleanFlag(ctx.flags, 'auto-repair')
    const skillSelection = resolveProductionSkillSelection(
      ctx.flags,
      agentVersion,
    )
    if (skillPlannerModel !== undefined && !['auto', 'manual'].includes(skillSelection?.mode ?? ''))
      throw new Error('--skill-planner-model requires --skill-mode auto or manual')
  const projectContext =
    hasFlag(ctx.flags, 'context') || hasFlag(ctx.flags, 'context-version')
      ? {
          canvasId: Number(requireFlag(ctx.flags, 'context')),
          version: Number(requireFlag(ctx.flags, 'context-version')),
        }
      : undefined
  if (projectContext) {
    if (
      Object.values(projectContext).some(
        value => !Number.isSafeInteger(value) || value <= 0,
      )
    )
      throw new Error(
        '--context and --context-version must be positive integers',
      )
    const canvasId = selectedCanvasId(ctx.flags)
    if (canvasId != null && canvasId !== projectContext.canvasId)
      throw new Error('--context must match --canvas')
  }
  const pipelineDepth = getFlag(ctx.flags, 'pipeline-depth')
  if (
    pipelineDepth !== undefined &&
    pipelineDepth !== 'parts' &&
    pipelineDepth !== 'mesh' &&
    pipelineDepth !== 'composition'
  )
    throw new Error('--pipeline-depth must be parts, mesh or composition')
  const assemblyPolicy = getFlag(ctx.flags, 'assembly-policy')
  const meshGenerationInput = getFlag(ctx.flags, 'mesh-generation-json')
  const meshPreferences = resolveV4MeshPreferences(ctx.flags, agentVersion)
  if (meshPreferences && meshGenerationInput !== undefined)
    throw new Error(
      '--mesh-quality / --mesh-model cannot be combined with --mesh-generation-json',
    )
  const meshGeneration =
    meshPreferences ??
    (meshGenerationInput === undefined
      ? undefined
      : await readJsonArgument(meshGenerationInput, '--mesh-generation-json'))
  if (
    assemblyPolicy !== undefined &&
    assemblyPolicy !== 'concept-to-character-v1'
  )
    throw new Error('--assembly-policy must be concept-to-character-v1')
  if (assemblyPolicy && pipelineDepth !== 'composition')
    throw new Error('--assembly-policy requires --pipeline-depth composition')
  return {
    projectContext,
    options: {
      agentVersion,
      name: getFlag(ctx.flags, 'name'),
      ...(baseBodyAssetId === undefined ? {} : {baseBodyAssetId}),
      ...(bodyConstruction === undefined ? {} : {bodyConstruction}),
      ...(assemblyExperiment === undefined ? {} : {assemblyExperiment}),
      ...(skillPlannerModel === undefined ? {} : {skillPlannerModel}),
      ...(autoRepair === undefined ? {} : {autoRepair}),
      ...(skillSelection == null ? {} : {skillSelection}),
      ...(projectContext == null ? {} : {projectContext}),
      ...(pipelineDepth === undefined ? {} : {pipelineDepth}),
      ...(assemblyPolicy === undefined ? {} : {assemblyPolicy}),
      ...(meshGeneration === undefined ? {} : {meshGeneration}),
    },
  }
}
