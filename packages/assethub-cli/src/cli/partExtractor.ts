import {assertFlagHasValue, getFlag, getFlagValues} from './args.js'
import {
  type CommandContext,
  type Flags,
  type PartExtractorOption,
  defaultPartExtractorName,
} from './types.js'

export const partExtractorOptions = [
  {
    publicName: 'V1.5',
    apiValue: 'ah_part_extractor_v65',
    aliases: ['v1.5', '1.5', 'latest', 'default'],
  },
  {
    publicName: 'V2.0 alpha',
    apiValue: 'ah_part_extractor_v20_alpha',
    aliases: ['v2.0 alpha', 'v2 alpha', 'v2.0-alpha', 'v2-alpha', '2.0 alpha'],
  },
  {
    publicName: 'V2.1 alpha',
    apiValue: 'ah_part_extractor_v21_alpha',
    aliases: ['v2.1 alpha', 'v2.1-alpha', '2.1 alpha'],
  },
  {
    publicName: 'V2.1-beta',
    apiValue: 'ah_part_extractor_v6b',
    aliases: ['v2.1 beta', 'v2.1-beta', '2.1 beta', '2.1-beta'],
  },
  {
    publicName: 'V1',
    apiValue: 'ah_part_extractor_v5',
    aliases: ['v1'],
  },
  {
    publicName: 'V3.0.1',
    apiValue: 'ah_agent_graph_v3_0_1',
    aliases: ['v3.0.1', '3.0.1'],
  },
  {
    publicName: 'V3.5.3 Complete Objects',
    apiValue: 'ah_agent_graph_v3_5_3',
    aliases: ['v3.5.3', '3.5.3'],
  },
  {
    publicName: 'V3.5.3.1 Reliable Analysis',
    apiValue: 'ah_agent_graph_v3_5_3_1',
    aliases: ['v3.5.3.1', '3.5.3.1'],
  },
  {
    publicName: 'V3.5.4 Evidence Review',
    apiValue: 'ah_agent_graph_v3_5_4',
    aliases: ['v3.5.4', '3.5.4'],
  },
  {
    publicName: 'V3.5.5 Complete Part Review',
    apiValue: 'ah_agent_graph_v3_5_5',
    aliases: ['v3.5.5', '3.5.5'],
  },
  {
    publicName: 'V3.5.6 Golden Recovery',
    apiValue: 'ah_agent_graph_v3_5_6',
    aliases: ['v3.5.6', '3.5.6'],
  },
  {
    publicName: 'V3.5.7 Original Source First',
    apiValue: 'ah_agent_graph_v3_5_7',
    aliases: ['v3.5.7', '3.5.7'],
  },
  {
    publicName: 'V3.5.8 Concise Inventory',
    apiValue: 'ah_agent_graph_v3_5_8',
    aliases: ['v3.5.8', '3.5.8'],
  },
  {
    publicName: 'V3.5.9 Observed Parts',
    apiValue: 'ah_agent_graph_v3_5_9',
    aliases: ['v3.5.9', '3.5.9'],
  },
  {
    publicName: 'V3.6 Multiview References',
    apiValue: 'ah_agent_graph_v3_6',
    aliases: ['v3.6', '3.6'],
  },
  {
    publicName: 'Chibi Character (Pluffy)',
    apiValue: 'ah_agent_graph_pluffy_v3',
    aliases: ['pluffy v3', 'pluffy 3'],
  },
  {
    publicName: 'V3-2.1',
    apiValue: 'ah_agent_graph_v21',
    aliases: ['v3-2.1', '3-2.1'],
  },
  {
    publicName: 'V3.6.2 Single Analysis',
    apiValue: 'ah_agent_graph_v3_6_2',
    aliases: ['v3.6.2', '3.6.2'],
  },
  {
    publicName: 'V3.6.1',
    apiValue: 'ah_agent_graph_v3_6_1',
    aliases: ['v3.6.1', '3.6.1', 'v3.6.1 primary images first'],
  },
  {
    publicName: 'V3.6.3 Fast Analysis',
    apiValue: 'ah_agent_graph_v3_6_3',
    aliases: ['v3.6.3', '3.6.3'],
  },
  {
    publicName: 'V3.6.4 Fast Analysis',
    apiValue: 'ah_agent_graph_v3_6_4',
    aliases: ['v3.6.4', '3.6.4'],
  },
  {
    publicName: 'V3.6.5 Primary Images',
    apiValue: 'ah_agent_graph_v3_6_5',
    aliases: ['v3.6.5', '3.6.5'],
  },
  {
    publicName: 'V3.0.9 Garment Boundaries',
    apiValue: 'ah_agent_graph_v3_7_2',
    aliases: ['v3.0.9', '3.0.9'],
  },
  {
    publicName: 'V3.0.10-dev.1 Body Fit',
    apiValue: 'ah_agent_graph_v3_7_3',
    aliases: ['v3.0.10-dev.1', '3.0.10-dev.1'],
  },
  {
    publicName: 'V3.7.1 Building Modules',
    apiValue: 'ah_agent_graph_v3_7_1',
    // The web picker and `production agents` call it V3.0.8.
    aliases: ['v3.7.1', '3.7.1', 'v3.0.8 building modules', 'v3.0.8', '3.0.8'],
  },
  {
    publicName: 'Chibi Character (Pluffy) v3.1',
    apiValue: 'ah_agent_graph_pluffy_v3_1',
    aliases: ['pluffy', 'pluffy v3.1', 'pluffy 3.1'],
  },
  {
    publicName: 'V3.7 Artist Skills',
    apiValue: 'ah_agent_graph_v3_7',
    // The web picker and `production agents` call it V3.0.7.
    aliases: ['v3.7', '3.7', 'v3.0.7 artist skills', 'v3.0.7', '3.0.7'],
  },
  {
    publicName: 'Humanoid Assembly',
    apiValue: 'ah_agent_graph_humanoid_assembly_auto',
    // The name CLI 0.1.26-0.1.31 used stays accepted.
    aliases: ['humanoid assembly (internal)', 'humanoid-assembly', 'humanoid_assembly_auto'],
  },
  {
    publicName: 'V4.1 — No Ring Fit',
    apiValue: 'ah_agent_graph_harpy_assembly_v4_1_no_ring',
    aliases: ['v4.1-no-ring', 'v4.1 no ring fit'],
  },
  {
    publicName: 'V4 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v4_legacy',
    aliases: ['v4', '4', 'v4 character assembly', 'character assembly'],
  },
  {
    publicName: 'V5 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v2',
    aliases: ['v5', '5', 'v5 character assembly'],
  },
  {
    publicName: 'V5.0.1 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v5_0_1',
    aliases: ['v5.0.1', '5.0.1', 'v5.0.1 character assembly'],
  },
  {
    publicName: 'V5.0.2 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v5_0_2',
    aliases: ['v5.0.2', '5.0.2', 'v5.0.2 character assembly'],
  },
  {
    publicName: 'V5.0.4 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v5_0_4',
    aliases: ['v5.0.4', '5.0.4', 'v5.0.4 character assembly'],
  },
  {
    publicName: 'V5.0.5 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v5_0_5',
    aliases: ['v5.0.5', '5.0.5', 'v5.0.5 character assembly'],
  },
  {
    publicName: 'V5.0.8 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v5_0_8',
    aliases: ['v5.0.8', '5.0.8', 'v5.0.8 character assembly'],
  },
  {
    publicName: 'V5.0.9 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v5_0_9',
    aliases: ['v5.0.9', '5.0.9', 'v5.0.9 character assembly'],
  },
  {
    publicName: 'V5.0.10 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v5_0_10',
    aliases: ['v5.0.10', '5.0.10', 'v5.0.10 character assembly'],
  },
  {
    publicName: 'V5.0.11 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v5_0_11',
    aliases: ['v5.0.11', '5.0.11', 'v5.0.11 character assembly'],
  },
  {
    publicName: 'V5.0.12 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v5_0_12',
    aliases: ['v5.0.12', '5.0.12', 'v5.0.12 character assembly'],
  },
  {
    publicName: 'V5.0.13 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v5_0_13',
    aliases: ['v5.0.13', '5.0.13', 'v5.0.13 character assembly'],
  },
  {
    publicName: 'V5.0.14 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v5_0_14',
    aliases: ['v5.0.14', '5.0.14', 'v5.0.14 character assembly'],
  },
  {
    publicName: 'V5.3 Character Assembly',
    apiValue: 'ah_agent_graph_harpy_assembly_v5_3',
    aliases: ['v5.3', '5.3', 'v5.3 character assembly'],
  },
  {
    publicName: 'V4 Character Assembly (Preserve Geometry)',
    apiValue: 'ah_agent_graph_harpy_assembly_v2_preserve',
    aliases: ['v4-preserve', 'v4 preserve geometry'],
  },
] as const satisfies readonly PartExtractorOption[]

export const isV4CharacterAssembly = (version: string): boolean =>
  version === 'ah_agent_graph_harpy_assembly_v2' ||
  version === 'ah_agent_graph_harpy_assembly_v4_legacy' ||
  version === 'ah_agent_graph_harpy_assembly_v2_preserve' ||
  version === 'ah_agent_graph_harpy_assembly_v4_1_no_ring' ||
  version === 'ah_agent_graph_harpy_assembly_v5_3' ||
  version === 'ah_agent_graph_harpy_assembly_v5_0_1' ||
  version === 'ah_agent_graph_harpy_assembly_v5_0_2' ||
  version === 'ah_agent_graph_harpy_assembly_v5_0_4' ||
  version === 'ah_agent_graph_harpy_assembly_v5_0_5' ||
  version === 'ah_agent_graph_harpy_assembly_v5_0_8' ||
  version === 'ah_agent_graph_harpy_assembly_v5_0_9' ||
  version === 'ah_agent_graph_harpy_assembly_v5_0_10' ||
  version === 'ah_agent_graph_harpy_assembly_v5_0_11' ||
  version === 'ah_agent_graph_harpy_assembly_v5_0_12' ||
  version === 'ah_agent_graph_harpy_assembly_v5_0_13' ||
  version === 'ah_agent_graph_harpy_assembly_v5_0_14'

// A V4 Character Assembly run (image → parts → meshes → assembled character) takes
// about an hour, so `--wait` defaults past the generic 15 minute limit.
export const harpyAssemblyV2WaitMs = 2 * 60 * 60 * 1000

// Graph-engine extractors run through the artifact-graph endpoint. Derived from
// the option list so a newly listed graph agent cannot miss the graph path.
export const artifactGraphPartExtractorApiValues = new Set<string>(
  partExtractorOptions
    .map(option => option.apiValue)
    .filter(apiValue => apiValue.startsWith('ah_agent_graph_')),
)

const partExtractorPublicNames = partExtractorOptions
  .map(option => option.publicName)
  .join(', ')

export const normalizePartExtractorName = (value: string): string =>
  value.trim().toLowerCase().replace(/\s+/g, ' ')

export const partExtractorByInput = new Map<string, PartExtractorOption>(
  partExtractorOptions.flatMap(option => [
    [normalizePartExtractorName(option.publicName), option],
    ...option.aliases.map(
      alias => [normalizePartExtractorName(alias), option] as const,
    ),
  ]),
)

const partExtractorPublicNameByApiValue = new Map<string, string>(
  partExtractorOptions.map(option => [option.apiValue, option.publicName]),
)

// Every registered internal apiValue is an `ah_...` id (see partExtractorOptions
// above). Matching that prefix instead of a blanket "contains an underscore"
// check keeps this from rejecting a public alias that happens to use
// underscores (e.g. 'humanoid_assembly_auto', mirroring the engine profile
// name) while still catching every real internal id.
const isInternalPartExtractorId = (value: string): boolean =>
  value.trim().toLowerCase().startsWith('ah_')

export const getPartExtractorFlag = (flags: Flags): string | undefined =>
  getFlag(flags, 'part-extractor') ??
  getFlag(flags, 'part-extractor-version') ??
  getFlag(flags, 'agent-version')

export const resolvePartExtractorApiValue = (value: string): string => {
  if (isInternalPartExtractorId(value)) {
    throw new Error(
      `Internal part extractor IDs are not accepted by the public CLI. Use one of: ${partExtractorPublicNames}.`,
    )
  }

  const option = partExtractorByInput.get(normalizePartExtractorName(value))
  if (option == null) {
    throw new Error(
      `Unknown part extractor: ${value}. Use one of: ${partExtractorPublicNames}.`,
    )
  }
  return option.apiValue
}

export const resolvePartExtractorForAnalyze = (flags: Flags): string =>
  resolvePartExtractorApiValue(
    getPartExtractorFlag(flags) ?? defaultPartExtractorName,
  )

export const resolveProductionSkillSelection = (
  flags: Flags,
  agentVersion: string,
): {mode: 'auto' | 'manual' | 'off'; skillIds: string[]} | undefined => {
  const mode = getFlag(flags, 'skill-mode')
  const skillIds = getFlagValues(flags, 'skill-id').map(value =>
    assertFlagHasValue(value, '--skill-id <id>'),
  )
  if (mode == null) {
    if (skillIds.length > 0) throw new Error('--skill-id requires --skill-mode')
    return undefined
  }
  if (mode !== 'auto' && mode !== 'manual' && mode !== 'off')
    throw new Error('--skill-mode must be "auto", "manual", or "off"')
  if (
    agentVersion !== 'ah_agent_graph_v3_7' &&
    agentVersion !== 'ah_agent_graph_v3_7_1' &&
    agentVersion !== 'ah_agent_graph_v3_7_2' &&
    agentVersion !== 'ah_agent_graph_v3_7_3'
  )
    throw new Error('--skill-mode is supported only with V3 Artist Skills')
  if (skillIds.length > 3)
    throw new Error('--skill-id accepts at most 3 values')
  if (new Set(skillIds).size !== skillIds.length)
    throw new Error('--skill-id values must be unique')
  if (
    skillIds.some(
      skillId => !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(skillId),
    )
  )
    throw new Error('--skill-id contains an invalid workspace skill ID')
  if (mode === 'manual' && skillIds.length === 0)
    throw new Error('--skill-mode manual requires at least one --skill-id')
  if (mode === 'off' && skillIds.length > 0)
    throw new Error('--skill-mode off does not accept --skill-id')
  return {mode, skillIds}
}

export const resolveProductionBaseBody = (flags: Flags): string | undefined => {
  const value = getFlag(flags, 'base-body')
  return value == null
    ? undefined
    : assertFlagHasValue(value, '--base-body <mesh-asset-id>')
}

export const resolveSkillPlannerModel = (flags: Flags): string | undefined => {
  const value = getFlag(flags, 'skill-planner-model')
  return value == null
    ? undefined
    : assertFlagHasValue(value, '--skill-planner-model <model>')
}

export const publicPartExtractorName = (
  value: string | null | undefined,
): string | null => {
  if (value == null) {
    return null
  }
  return (
    partExtractorPublicNameByApiValue.get(value) ??
    (isInternalPartExtractorId(value) ? 'Unknown' : value)
  )
}

export const sanitizeProductionOutput = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(item => sanitizeProductionOutput(item))
  }
  if (value == null || typeof value !== 'object') {
    return value
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'publicAccessToken')
      .map(([key, entry]) => [
        key,
        key === 'execution'
          ? entry
          : key === 'agentVersion' && typeof entry === 'string'
            ? publicPartExtractorName(entry)
            : sanitizeProductionOutput(entry),
      ]),
  )
}

export const resolvePartExtractorFromMission = async (
  ctx: CommandContext,
  orderId: string,
  missionId: string,
): Promise<string> => {
  const status = await ctx.client.v1.getProductionStatus(orderId)
  const mission = status.missions.find(item => item.id === missionId)
  if (mission?.agentVersion == null || mission.agentVersion.trim() === '') {
    throw new Error(
      'Could not infer the part extractor from the mission. Pass --part-extractor with one of: ' +
        partExtractorPublicNames,
    )
  }

  const publicName = publicPartExtractorName(mission.agentVersion)
  if (publicName == null || publicName === 'Unknown') {
    throw new Error(
      'Could not infer the public part extractor from the mission. Pass --part-extractor with one of: ' +
        partExtractorPublicNames,
    )
  }
  return resolvePartExtractorApiValue(publicName)
}
