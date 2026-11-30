import {executeRecorded, openExecutionSession} from '../execution.js'
import type {MeshRefineRequest, MeshRefinementMode} from '@assethub/api-client'
import {
  getFlag,
  getFlagValues,
  hasFlag,
  parseEnumFlag,
  parsePositiveIntegerFlag,
  print,
  readJsonArgument,
  requireFlag,
} from '../cli/args.js'
import {
  executionOptions,
  printRecorded,
  selectedCanvasId,
  stateOptions,
} from '../cli/productionWatch.js'
import type {CommandContext} from '../cli/types.js'
import {
  COMPOSER_SKILL_ASSEMBLY_INSTRUCTION,
  IDENTITY_TRANSFORM,
  composerInputFromRun,
  composerPartFlag,
  defaultComposerWaitTimeout,
  meshRefinementModes,
  refinementContinuationFields,
  refinementModeInfo,
  refinementTransform,
  refinementTransforms,
  selectComposerAgentModel,
} from './composerHelpers.js'

export const commandComposerRefine = async (
  ctx: CommandContext,
  options: {skillAssembly?: boolean} = {},
) => {
  const capabilities = await ctx.client.v2.getMeshRefinementModes()
  if (hasFlag(ctx.flags, 'list-modes')) {
    print(capabilities)
    return
  }
  const fromRun = getFlag(ctx.flags, 'from-run')
  const json = getFlag(ctx.flags, 'input-json')
  const parts = getFlagValues(ctx.flags, 'part')
  const reference = getFlag(ctx.flags, 'reference')
  if (
    (fromRun && (json || parts.length || reference)) ||
    (json && (parts.length || reference))
  )
    throw new Error(
      'Choose --from-run, --input-json, or --part with --reference',
    )
  const previous = fromRun ? await ctx.client.v2.getRun(fromRun) : undefined
  if (
    previous &&
    previous.operation !== 'mesh.compose' &&
    previous.operation !== 'mesh.refine'
  )
    throw new Error(
      '--from-run must identify a mesh.compose or mesh.refine execution',
    )
  if (previous && ['queued', 'running'].includes(previous.status))
    throw new Error(
      '--from-run must identify a finished mesh.compose or mesh.refine checkpoint',
    )

  const input = json
    ? await readJsonArgument(json, '--input-json')
    : previous
      ? composerInputFromRun(previous, 'mesh.refine')
      : {
          // Refinement reads meshes and the concept only; a paired part image is not sent.
          parts: parts.map(value => ({
            assetId: composerPartFlag(value).assetId,
          })),
          fullBodyImageAssetId: requireFlag(ctx.flags, 'reference'),
        }
  delete input.executionContext
  const skillAssembly =
    options.skillAssembly ||
    hasFlag(ctx.flags, 'skill-assembly') ||
    input.skillAssembly === 'assemble-character'
  const reasoning = parseEnumFlag(ctx.flags, 'reasoning', [
    'low',
    'medium',
    'high',
  ] as const)
  if (reasoning && !skillAssembly)
    throw new Error('--reasoning applies only to Skill assembly (V5.1)')
  if (skillAssembly) {
    // The bundled skill runs alone in the codex sandbox; the server refuses anything else.
    input.skillAssembly = 'assemble-character'
    if (reasoning) input.skillAssemblyReasoning = reasoning
    input.mode = 'codex'
    input.instruction ??= COMPOSER_SKILL_ASSEMBLY_INSTRUCTION
    if (previous?.operation === 'mesh.compose') delete input.agentRuntime
    defaultComposerWaitTimeout(ctx.flags, 125 * 60_000)
  }
  if (!Array.isArray(input.parts) || input.parts.length === 0)
    throw new Error('Composer refinement requires parts[]')
  const refinementParts = input.parts.map((part, index) => {
    if (
      !part ||
      typeof part !== 'object' ||
      typeof (part as {assetId?: unknown}).assetId !== 'string' ||
      !(part as {assetId: string}).assetId
    )
      throw new Error(`Composer refinement part ${index + 1} requires assetId`)
    return part as MeshRefineRequest['parts'][number]
  })
  if (
    typeof input.fullBodyImageAssetId !== 'string' ||
    input.fullBodyImageAssetId.length === 0
  )
    throw new Error('Composer refinement requires fullBodyImageAssetId')
  const instruction = getFlag(ctx.flags, 'instruction') ?? input.instruction
  if (typeof instruction !== 'string' || !instruction.trim())
    throw new Error('Composer refinement requires --instruction')
  const mode =
    parseEnumFlag(ctx.flags, 'mode', meshRefinementModes) ??
    (input.mode as MeshRefinementMode | undefined) ??
    capabilities.defaultMode
  if (!meshRefinementModes.includes(mode))
    throw new Error(`--mode must be one of: ${meshRefinementModes.join(', ')}`)
  if (skillAssembly && mode !== 'codex')
    throw new Error('Skill assembly (V5.1) runs in codex mode only')
  if (
    mode !== 'codex' &&
    (input.geometryBackend ||
      input.referenceMode === 'all_angles' ||
      input.background)
  )
    throw new Error(
      'Saved Blender-backend, all-angle or background settings require codex mode; use --input-json with settings matching the new mode',
    )
  const modeInfo = refinementModeInfo(capabilities, mode)
  const effort = getFlag(ctx.flags, 'effort') ?? input.effort
  if (effort != null && (typeof effort !== 'string' || !['light', 'standard', 'thorough'].includes(effort)))
    throw new Error('--effort must be light, standard, or thorough')
  if (effort != null && mode !== 'codex')
    throw new Error('--effort requires codex mode')
  const maxRoundsFlag = getFlag(ctx.flags, 'max-rounds')
  const inputMaxRounds = input.maxRounds
  if (
    inputMaxRounds != null &&
    (typeof inputMaxRounds !== 'number' ||
      !Number.isInteger(inputMaxRounds) ||
      inputMaxRounds <= 0)
  )
    throw new Error('maxRounds must be a positive integer')
  const maxRounds =
    maxRoundsFlag == null
      ? inputMaxRounds
      : parsePositiveIntegerFlag(ctx.flags, 'max-rounds', 1)
  if (maxRounds != null && (!Number.isInteger(maxRounds) || maxRounds <= 0))
    throw new Error('--max-rounds must be a positive integer')
  const roundLimit =
    mode === 'codex' && input.assemblyPolicy === 'body_first_v1'
      ? (capabilities.bodyFirstMaxRounds ?? modeInfo.maxRounds)
      : modeInfo.maxRounds
  if (maxRounds != null && maxRounds > roundLimit)
    throw new Error(
      `--max-rounds must be at most ${roundLimit} for ${mode}`,
    )
  const effortRoundLimit = effort === 'light' ? 6 : effort === 'thorough' ? 24 : 12
  if (effort != null && maxRounds != null && maxRounds > effortRoundLimit)
    throw new Error(`--max-rounds must be at most ${effortRoundLimit} for ${effort} effort`)
  const transformsFlag = getFlag(ctx.flags, 'transforms-json')
  const transforms = transformsFlag
    ? refinementTransforms(
        await readJsonArgument(transformsFlag, '--transforms-json'),
        '--transforms-json',
      )
    : skillAssembly && input.transforms == null
      ? Object.fromEntries(
          refinementParts.map(part => [part.assetId, IDENTITY_TRANSFORM]),
        )
      : refinementTransforms(input.transforms, 'refinement transforms')
  const referenceTransform =
    input.referenceTransform == null
      ? undefined
      : refinementTransform(input.referenceTransform, 'referenceTransform')
  const explicitCanvas = selectedCanvasId(ctx.flags)
  const canvasId = explicitCanvas ?? previous?.canvas.id
  if (previous && canvasId !== previous.canvas.id)
    throw new Error('Refinement must use the original canvas to retain lineage')
  const session = await openExecutionSession({
    ...stateOptions(ctx),
    canvasId,
    operation: 'mesh.refine',
  })
  const agentModelFlag = getFlag(ctx.flags, 'agent-model')
  if (
    skillAssembly &&
    agentModelFlag?.includes(':') &&
    !agentModelFlag.startsWith('agents-api:')
  )
    throw new Error('Skill assembly runs on an Agents API model')
  const modelOption = selectComposerAgentModel(
    skillAssembly
      ? capabilities.agentModels?.filter(
          model => model.provider === 'agents-api',
        )
      : capabilities.agentModels,
    agentModelFlag,
  )
  const body: Omit<MeshRefineRequest, 'executionContext'> = {
    ...Object.fromEntries(
      refinementContinuationFields
        .filter(key => input[key] !== undefined)
        .map(key => [key, input[key]]),
    ),
    ...(modelOption
      ? {agentRuntime: {provider: modelOption.provider, model: modelOption.id}}
      : input.agentRuntime
        ? {
            agentRuntime:
              input.agentRuntime as MeshRefineRequest['agentRuntime'],
          }
        : {}),
    parts: refinementParts,
    fullBodyImageAssetId: input.fullBodyImageAssetId,
    transforms,
    ...(referenceTransform ? {referenceTransform} : {}),
    mode,
    ...(effort ? {effort: effort as MeshRefineRequest['effort']} : {}),
    instruction,
    ...(maxRounds != null ? {maxRounds} : {}),
  }
  await printRecorded(
    ctx,
    await executeRecorded(session, 'mesh.refine', body, {
      ...executionOptions(ctx.flags),
      ...(previous ? {parentRunId: previous.runId} : {}),
    }),
  )
}
