import {
  TERMINAL_WORKSPACE_SKILL_BUILD_STATUSES,
  WORKSPACE_SKILL_BUILD_TASK_KINDS,
  WORKSPACE_SKILL_ENHANCE_SECTIONS,
  type WorkspaceSkillBuild,
} from '@assethub/api-client'
import {randomUUID} from 'node:crypto'
import {
  getFlag,
  getFlagValues,
  hasFlag,
  parseEnumFlag,
  parseJsonValue,
  print,
  readJsonArgument,
  readTextArgument,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import type {CommandContext} from '../cli/types.js'

/**
 * Poll a build until it stops changing.
 *
 * `ready` counts as done: the agent has finished and a person now has
 * something to review. Waiting past it would block forever on a human.
 */
const waitForSkillBuild = async (
  ctx: CommandContext,
  buildId: string,
): Promise<WorkspaceSkillBuild> => {
  const deadline = Date.now() + 20 * 60_000
  for (;;) {
    const build = await ctx.client.v2.getWorkspaceSkillBuild(buildId)
    if (
      build.status === 'ready' ||
      TERMINAL_WORKSPACE_SKILL_BUILD_STATUSES.includes(build.status)
    )
      return build
    if (Date.now() > deadline)
      throw new Error(
        `Timed out waiting for build ${buildId}; it is still ${build.status}. Re-run: skills build-status ${buildId}`,
      )
    await new Promise(resolve => setTimeout(resolve, 5_000))
  }
}

export const SKILL_BUILD_SUBCOMMANDS = new Set([
  'build',
  'build-status',
  'build-accept',
  'build-enhance',
  'build-discard',
  'validate',
  'schema',
])

export const commandSkillBuild = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  if (subcommand === 'build') {
    const canvasIds = getFlagValues(ctx.flags, 'canvas').map(value => {
      const parsed = Number(value)
      if (!Number.isInteger(parsed) || parsed <= 0)
        throw new Error('--canvas must be a positive canvas id')
      return parsed
    })
    const memoryIds = getFlagValues(ctx.flags, 'memory')
    // Exactly one source. Accepting both would leave the server to pick, and
    // the caller would not know which half of their request was ignored.
    if (canvasIds.length > 0 === memoryIds.length > 0)
      throw new Error('Pass either --canvas (1-5) or --memory (1-8), not both.')
    const request = {
      goal: requireFlag(ctx.flags, 'goal'),
      instructions: hasFlag(ctx.flags, 'instructions')
        ? await readTextArgument(requireFlag(ctx.flags, 'instructions'))
        : undefined,
      // The end result the skill delivers; the server refuses a kind this
      // account's builder cannot write rather than coercing it.
      taskKind: (parseEnumFlag(ctx.flags, 'task-kind', [
        ...WORKSPACE_SKILL_BUILD_TASK_KINDS,
      ]) ??
        'part_separation') as (typeof WORKSPACE_SKILL_BUILD_TASK_KINDS)[number],
      source:
        canvasIds.length > 0
          ? {kind: 'canvas_graph' as const, canvasIds}
          : {kind: 'memory_path' as const, memoryIds},
    }
    // FREE preview: no build row, no reservation, no dispatch. Skips
    // --wait/--operation-id entirely -- there is nothing to poll or replay.
    if (hasFlag(ctx.flags, 'dry-run')) {
      print(await ctx.client.v2.dryRunWorkspaceSkillBuild(request))
      return
    }
    const started = await ctx.client.v2.startWorkspaceSkillBuild(
      request,
      // Reusing --operation-id after a lost response returns the SAME build
      // instead of starting a second paid run.
      {idempotencyKey: getFlag(ctx.flags, 'operation-id') ?? randomUUID()},
    )
    print(
      hasFlag(ctx.flags, 'wait')
        ? await waitForSkillBuild(ctx, started.buildId)
        : started,
    )
    return
  }
  if (subcommand === 'build-status') {
    const buildId = requirePositional(positionals, 2, 'build-id')
    print(
      hasFlag(ctx.flags, 'wait')
        ? await waitForSkillBuild(ctx, buildId)
        : await ctx.client.v2.getWorkspaceSkillBuild(buildId),
    )
    return
  }
  if (subcommand === 'build-accept') {
    const buildId = requirePositional(positionals, 2, 'build-id')
    print(
      await ctx.client.v2.acceptWorkspaceSkillBuild(
        buildId,
        {expectedDraftSha256: requireFlag(ctx.flags, 'draft-sha256')},
        {idempotencyKey: getFlag(ctx.flags, 'operation-id') ?? randomUUID()},
      ),
    )
    return
  }
  if (subcommand === 'build-enhance') {
    // Prints a SUGGESTION. Nothing is written — apply it yourself and then
    // accept, so a rewrite can never publish something nobody read.
    print(
      await ctx.client.v2.enhanceWorkspaceSkillBuildSection(
        requirePositional(positionals, 2, 'build-id'),
        {
          section: parseEnumFlag(ctx.flags, 'section', [
            ...WORKSPACE_SKILL_ENHANCE_SECTIONS,
          ]) as (typeof WORKSPACE_SKILL_ENHANCE_SECTIONS)[number],
          current: parseJsonValue(
            await readTextArgument(requireFlag(ctx.flags, 'current')),
            '--current',
          ),
          note: getFlag(ctx.flags, 'note'),
        },
      ),
    )
    return
  }
  if (subcommand === 'build-discard') {
    print(
      await ctx.client.v2.discardWorkspaceSkillBuild(
        requirePositional(positionals, 2, 'build-id'),
      ),
    )
    return
  }
  // FREE pre-flight checks: neither reserves credits, inserts a build row,
  // or dispatches anything.
  if (subcommand === 'validate') {
    const skill = await readJsonArgument(
      requireFlag(ctx.flags, 'input-json'),
      '--input-json',
    )
    const buildId = getFlag(ctx.flags, 'build')
    print(
      await ctx.client.v2.validateWorkspaceSkillDraft({
        skill: skill as Record<string, unknown>,
        ...(buildId ? {buildId} : {}),
      }),
    )
    return
  }
  if (subcommand === 'schema') {
    print(await ctx.client.v2.getWorkspaceSkillDraftSchema())
    return
  }
}
