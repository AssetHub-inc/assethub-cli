import type {
  CanvasExecution,
  MeshRefineRequest,
  MeshRefinementCapabilities,
  MeshRefinementMode,
  MeshTransform,
} from '@assethub/api-client'
import {assertFlagHasValue, hasFlag} from '../cli/args.js'
import type {Flags} from '../cli/types.js'

export const meshRefinementModes = [
  'standard',
  'thorough',
  'placement',
  'workshop',
  'blender',
  'codex',
] as const satisfies readonly MeshRefinementMode[]

export const COMPOSER_STAGED_FIT_MODEL = 'part_composer_v5_2_staged_fit'

export const COMPOSER_STAGED_FIT_PLUS_MODEL = 'part_composer_v5_3_staged_fit'

export const COMPOSER_V6_MODEL = 'part_composer_v6_auto_assemble'

export const COMPOSER_SKILL_ASSEMBLY_MODEL = 'part_composer_v5_1_skill_assembly'

/** Same text the canvas node sends, so CLI and canvas runs read alike. */
export const COMPOSER_SKILL_ASSEMBLY_INSTRUCTION =
  'Assemble these parts into one character with the Character Assembly skill.'

export const IDENTITY_TRANSFORM: MeshTransform = [0, 0, 0, 0, 0, 0, 1, 1, 1, 1]

const composerModelAliases: Record<string, string> = {
  'v5.2': COMPOSER_STAGED_FIT_MODEL,
  'staged-fit': COMPOSER_STAGED_FIT_MODEL,
  'v5.3': COMPOSER_STAGED_FIT_PLUS_MODEL,
  v6: COMPOSER_V6_MODEL,
  'auto-assemble': COMPOSER_V6_MODEL,
  'v5.1': COMPOSER_SKILL_ASSEMBLY_MODEL,
  'skill-assembly': COMPOSER_SKILL_ASSEMBLY_MODEL,
}

/** Short names for the picker labels; anything else goes to the server as given. */
export const resolveComposerModel = (value: string | undefined) =>
  value == null ? undefined : (composerModelAliases[value.toLowerCase()] ?? value)

/**
 * `--part <mesh-id>[=<part-image-id>]`: the image is the drawing the mesh was
 * generated from. `<mesh-id>:<part-image-id>` (CLI 0.1.27+) is accepted too.
 */
export const composerPartFlag = (value: string) => {
  const raw = assertFlagHasValue(value, '--part <mesh-asset-id>[=<part-image-id>]')
  const separator = raw.includes('=') ? '=' : ':'
  const index = raw.indexOf(separator)
  const assetId = index === -1 ? raw : raw.slice(0, index)
  const partImageAssetId = index === -1 ? undefined : raw.slice(index + 1)
  if (!assetId || partImageAssetId === '')
    throw new Error(
      '--part must be <mesh-asset-id> or <mesh-asset-id>=<part-image-id>',
    )
  return {assetId, ...(partImageAssetId ? {partImageAssetId} : {})}
}

/** V6 waits up to 81 min on ml and V5.1's sandbox up to 2 h; 15 min cannot see either finish. */
export const defaultComposerWaitTimeout = (flags: Flags, timeoutMs: number) => {
  if (!hasFlag(flags, 'timeout-ms')) flags['timeout-ms'] = String(timeoutMs)
}

/** Discovery is the only model manifest; qualify duplicate IDs by their advertised provider. */
export const selectComposerAgentModel = (
  models:
    | {
        id: string
        provider: NonNullable<MeshRefineRequest['agentRuntime']>['provider']
      }[]
    | undefined,
  value: string | undefined,
) => {
  if (!value) return undefined
  const matches =
    models?.filter(
      model => value === `${model.provider}:${model.id}` || value === model.id,
    ) ?? []
  if (matches.length > 1)
    throw new Error(
      `Ambiguous Composer agent model ${value}; use --agent-model ${matches.map(model => `${model.provider}:${model.id}`).join(' or ')}`,
    )
  if (!matches[0])
    throw new Error(
      'Composer agent model is not available; inspect composer refine --list-modes',
    )
  return matches[0]
}

export const refinementTransforms = (value: unknown, flag: string) => {
  if (value == null || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${flag} must be an object keyed by part asset ID`)
  const result: Record<string, MeshTransform> = {}
  for (const [assetId, transform] of Object.entries(value)) {
    if (
      !Array.isArray(transform) ||
      transform.length !== 10 ||
      transform.some(
        entry => typeof entry !== 'number' || !Number.isFinite(entry),
      )
    )
      throw new Error(`${flag} must contain ten finite numbers for ${assetId}`)
    result[assetId] = transform as MeshTransform
  }
  if (Object.keys(result).length === 0)
    throw new Error(`${flag} must contain at least one part transform`)
  return result
}

export const refinementTransform = (value: unknown, flag: string) => {
  if (
    !Array.isArray(value) ||
    value.length !== 10 ||
    value.some(entry => typeof entry !== 'number' || !Number.isFinite(entry))
  )
    throw new Error(`${flag} must contain ten finite numbers`)
  return value as MeshTransform
}

export const refinementModeInfo = (
  capabilities: MeshRefinementCapabilities,
  mode: MeshRefinementMode,
) => {
  const info = capabilities.modes.find(item => item.id === mode)
  if (!info) throw new Error(`Unknown refinement mode: ${mode}`)
  if (!info.available)
    throw new Error(
      `Refinement mode ${mode} is unavailable${info.reason ? `: ${info.reason}` : ''}`,
    )
  return info
}

export const refinementContinuationFields = [
  'assemblyPolicy', 'dressingGeneration', 'effort',
  'geometryBackend', 'referenceMode', 'calibration', 'referenceViews',
  'geometrySources', 'reviewContext', 'background', 'skillSelection',
  'skillAssembly', 'skillAssemblyReasoning',
] as const

/** Reuse the frozen sources and latest editable scene, never replay server-only receipt fields. */
export const composerInputFromRun = (
  previous: CanvasExecution,
  operation: 'mesh.compose' | 'mesh.refine',
): Record<string, unknown> => {
  const source =
    previous.resolvedInput ?? previous.input ?? previous.requestedInput ?? {}
  const fields =
    operation === 'mesh.compose'
      ? [
          'fullBodyImageAssetId',
          'agentVersion',
          'agentRuntime',
          'mode',
          'targetCharacterHeightM',
          'projectName',
          'decimateRatio',
          'quickRunId',
          'quickScene',
        ]
      : [
          'fullBodyImageAssetId',
          'agentRuntime',
          'mode',
          'instruction',
          'maxRounds',
          ...refinementContinuationFields,
        ]
  const input: Record<string, unknown> = Object.fromEntries(
    fields
      .filter(key => source[key] !== undefined)
      .map(key => [key, source[key]]),
  )
  const parts = previous.composition?.parts ?? source.parts
  const partFields =
    operation === 'mesh.compose'
      ? ['assetId', 'name', 'canonicalKey', 'partImageAssetId', 'partTaskId']
      : [
          'assetId',
          'name',
          'canonicalKey',
          'volumeCentroid',
          'sourceAssetId',
          'transform',
        ]
  input.parts = Array.isArray(parts)
    ? parts.map(part =>
        part && typeof part === 'object'
          ? Object.fromEntries(
              Object.entries(part).filter(([key]) => partFields.includes(key)),
            )
          : part,
      )
    : parts
  const transforms = previous.composition?.transforms ?? source.transforms
  if (transforms != null) input.transforms = transforms
  if (operation === 'mesh.refine') {
    for (const key of [
      'calibration',
      'referenceViews',
      'geometrySources',
    ] as const) {
      if (previous.refinement?.[key] != null)
        input[key] = previous.refinement[key]
    }
    const generation =
      input.dressingGeneration as MeshRefineRequest['dressingGeneration']
    if (generation && Array.isArray(input.parts)) {
      const sources = input.geometrySources as
        | Record<string, string>
        | undefined
      input.dressingGeneration = {
        ...generation,
        sourceImageAssetIds: Object.fromEntries(
          input.parts.flatMap(
            (part: {assetId: string; sourceAssetId?: string}) => {
              const image =
                generation.sourceImageAssetIds[part.assetId] ??
                generation.sourceImageAssetIds[
                  part.sourceAssetId ?? sources?.[part.assetId] ?? ''
                ]
              return typeof image === 'string' ? [[part.assetId, image]] : []
            },
          ),
        ),
      }
    }
    const reviewContext = previous.refinement?.report?.reviewContext
    if (reviewContext != null) input.reviewContext = reviewContext
    const referenceTransform =
      previous.composition?.referenceTransform ?? source.referenceTransform
    if (referenceTransform != null)
      input.referenceTransform = referenceTransform
    // Compose modes are not refinement modes; preserve a prior refinement's mode only.
    if (previous.operation !== 'mesh.refine') delete input.mode
  }
  return input
}
