import type {AnimationRetargetRequest, RigRequest, RigType} from '@assethub/api-client'
import {stderr} from 'node:process'
import {
  getFlag,
  getFlagValues,
  parseBooleanFlag,
  parseEnumFlag,
  parsePositiveIntegerFlag,
  print,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import {withOptionalDownloads} from '../cli/downloads.js'
import {pollIfRequested} from '../cli/productionWatch.js'
import {requireSource} from '../cli/source.js'
import type {CommandContext, Flags} from '../cli/types.js'

/**
 * Accepted values for the rig/animate enum flags, kept next to the commands
 * that read them. `satisfies` ties each list to the client's own type, so a
 * new rig type or output format added there fails to compile here rather than
 * silently going unvalidated.
 */
const RIG_MODEL_VERSIONS = [
  'v1.0-20240301',
  'v2.5-20260210',
] as const satisfies readonly NonNullable<RigRequest['model']>[]

const RIG_TYPES = [
  'biped',
  'quadruped',
  'hexapod',
  'octopod',
  'avian',
  'serpentine',
  'aquatic',
] as const satisfies readonly RigType[]

const RIG_SPECS = ['tripo', 'mixamo'] as const satisfies readonly NonNullable<
  RigRequest['spec']
>[]

const RIG_OUT_FORMATS = ['glb', 'fbx'] as const satisfies readonly NonNullable<
  RigRequest['outFormat']
>[]

/**
 * `/animations/retarget` caps `animations` at five server-side. Rejecting the
 * sixth here means the user sees the limit before a request is built, rather
 * than a 400 after typing them all out.
 */
const MAX_RETARGET_ANIMATIONS = 5

/**
 * The `animate retarget` request, built from flags alone.
 *
 * Split out of the command — like `parseRunsUploadArgs` — so the parts worth
 * testing (the required/at-most-five guards and the single-vs-plural field
 * choice) need no client or network.
 */
export const buildAnimationRetargetRequest = (
  flags: Flags,
): AnimationRetargetRequest => {
  const resourceId = requireFlag(flags, 'resource-id')
  const animations = getFlagValues(flags, 'animation')
  const [firstAnimation] = animations
  if (firstAnimation == null) {
    throw new Error('Missing required flag: --animation')
  }
  if (animations.length > MAX_RETARGET_ANIMATIONS) {
    throw new Error(
      `--animation accepts at most ${MAX_RETARGET_ANIMATIONS} values, got ${animations.length}`,
    )
  }
  const base = {
    resourceId,
    outFormat: parseEnumFlag(flags, 'out-format', RIG_OUT_FORMATS),
    bakeAnimation: parseBooleanFlag(flags, 'bake-animation'),
    exportWithGeometry: parseBooleanFlag(flags, 'export-with-geometry'),
    animateInPlace: parseBooleanFlag(flags, 'animate-in-place'),
    name: getFlag(flags, 'name'),
  }
  // Built per branch rather than spread-then-cast: `animation` and
  // `animations` are mutually exclusive in the request type, and a cast over
  // the whole object would stop checking the other six fields too.
  return animations.length === 1
    ? {...base, animation: firstAnimation}
    : {...base, animations}
}

/**
 * Everything `rig create` sends apart from the source, which needs a client to
 * resolve. Separated for the same reason as `buildAnimationRetargetRequest`:
 * the flag validation is the part worth testing.
 */
export const buildRigCreateOptions = (
  flags: Flags,
): Omit<RigRequest, 'source'> => ({
  model: parseEnumFlag(flags, 'model', RIG_MODEL_VERSIONS),
  rigType: parseEnumFlag(flags, 'rig-type', RIG_TYPES),
  spec: parseEnumFlag(flags, 'spec', RIG_SPECS),
  outFormat: parseEnumFlag(flags, 'out-format', RIG_OUT_FORMATS),
  name: getFlag(flags, 'name'),
})

export const commandRig = async (
  subcommand: string | undefined,
  ctx: CommandContext,
): Promise<void> => {
  if (subcommand === 'check') {
    const queued = await ctx.client.v2.checkRig({
      source: await requireSource({
        flags: ctx.flags,
        client: ctx.client,
        fileMediaType: 'mesh',
      }),
      name: getFlag(ctx.flags, 'name'),
    })
    const job = await pollIfRequested({ctx, jobId: queued.jobId})
    print(await withOptionalDownloads(ctx.flags, {queued, job}))
    return
  }

  if (subcommand === 'create') {
    const queued = await ctx.client.v2.rigMesh({
      source: await requireSource({
        flags: ctx.flags,
        client: ctx.client,
        fileMediaType: 'mesh',
      }),
      ...buildRigCreateOptions(ctx.flags),
    })
    const job = await pollIfRequested({ctx, jobId: queued.jobId})
    print(await withOptionalDownloads(ctx.flags, {queued, job}))
    return
  }

  throw new Error('Unknown rig command. Use "rig check" or "rig create".')
}

export const commandAnimate = async (
  subcommand: string | undefined,
  ctx: CommandContext,
): Promise<void> => {
  if (subcommand === 'presets') {
    const result = await ctx.client.v2.listAnimationPresets({
      model: parseEnumFlag(ctx.flags, 'model', RIG_MODEL_VERSIONS),
      rigType: parseEnumFlag(ctx.flags, 'rig-type', RIG_TYPES),
    })
    print(result)
    return
  }

  if (subcommand === 'retarget') {
    const queued = await ctx.client.v2.retargetAnimation(
      buildAnimationRetargetRequest(ctx.flags),
    )
    const job = await pollIfRequested({ctx, jobId: queued.jobId})
    print(await withOptionalDownloads(ctx.flags, {queued, job}))
    return
  }

  throw new Error(
    'Unknown animate command. Use "animate presets" or "animate retarget".',
  )
}

export const commandJobs = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  const jobId = requirePositional(positionals, 2, 'job-id')

  if (subcommand === 'get') {
    const job = await ctx.client.v2.getJob(jobId)
    print(await withOptionalDownloads(ctx.flags, {job}))
    return
  }

  if (subcommand === 'watch') {
    const job = await ctx.client.v2.pollJob(jobId, {
      intervalMs: parsePositiveIntegerFlag(ctx.flags, 'interval-ms', 5000),
      timeoutMs: parsePositiveIntegerFlag(ctx.flags, 'timeout-ms', 900000),
      onPoll: current => {
        stderr.write(`[poll] job=${current.id} status=${current.status}\n`)
      },
    })
    print(await withOptionalDownloads(ctx.flags, {job}))
    return
  }

  throw new Error('Unknown jobs command. Use "jobs get" or "jobs watch".')
}
