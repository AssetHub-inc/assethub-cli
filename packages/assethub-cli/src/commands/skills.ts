import {activeExecution} from '../execution.js'
import {readGoalSkillImport} from '../goalSkillImport.js'
import {findRunnableSkill} from '../skillRun.js'
import {AssetHubApiError} from '@assethub/api-client'
import {mkdir, writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {
  getFlag,
  hasFlag,
  parseEnumFlag,
  parsePositiveIntegerFlag,
  print,
  readJsonArgument,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import type {CommandContext} from '../cli/types.js'
import {SKILL_BUILD_SUBCOMMANDS, commandSkillBuild} from './skillBuild.js'
import {commandSkillRun, commandSkillRunList} from './skillRun.js'
import {runnableSkillList} from './skillRunHelpers.js'
import {commandTeamSkills} from './skillTeam.js'


/**
 * `skills get` reads step skills only. A team skill (a skill folder shared
 * with `skills push`) is installed with `skills pull`, and the step-skill
 * read answers an id it does not hold with a 403 that reads like a
 * permission problem. When the id is a team skill in this workspace, say
 * how to install it instead.
 */
const teamSkillHint = async (
  ctx: CommandContext,
  skillId: string,
): Promise<Error | undefined> => {
  const pkg = await ctx.client.v2.getSkillPackage(skillId).catch(() => undefined)
  if (!pkg) return undefined
  const workspace = ctx.auth.workspaceId ? ` --workspace ${ctx.auth.workspaceId}` : ''
  return new Error(
    `${skillId} is a team skill (rev ${pkg.revision}${pkg.author ? `, saved by ${pkg.author}` : ''}), not a step skill, so \`skills get\` cannot read it. Install it into your agents with: assethub skills pull${workspace}`,
  )
}

export const commandSkills = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  if (subcommand === 'run-list') {
    await commandSkillRunList(ctx)
    return
  }
  if (
    subcommand === 'run' ||
    subcommand === 'run-status' ||
    subcommand === 'run-resume' ||
    subcommand === 'run-answer' ||
    subcommand === 'run-stop' ||
    subcommand === 'run-verdict'
  ) {
    await commandSkillRun(subcommand, positionals, ctx)
    return
  }
  if (subcommand === 'push' || subcommand === 'pull' || subcommand === 'use') {
    await commandTeamSkills(subcommand, positionals, ctx)
    return
  }
  if (subcommand === 'import-goal') {
    const path = requirePositional(positionals, 2, 'skill folder or skill.json')
    print(
      await ctx.client.v2.importWorkspaceGoalSkill(
        await readGoalSkillImport(path),
      ),
    )
    return
  }
  if (subcommand === 'list' && hasFlag(ctx.flags, 'runnable')) {
    print(await runnableSkillList(ctx))
    return
  }
  if (subcommand === 'list') {
    print(
      await ctx.client.v2.listWorkspaceSkills({
        cursor: getFlag(ctx.flags, 'cursor'),
      }),
    )
    return
  }
  if (subcommand === 'get') {
    const skillId = requirePositional(positionals, 2, 'skill-id')
    const revision = hasFlag(ctx.flags, 'revision')
      ? parsePositiveIntegerFlag(ctx.flags, 'revision', 1)
      : undefined
    // The step-skill read answers 404/403 for a skill it does not hold: an
    // official V8 release not installed yet, a goal skill or a staff share.
    // Those are still runnable, so hand back their runnable-list entry, as
    // `skills run` does, instead of an error before the person can choose.
    const skill = await ctx.client.v2
      .getWorkspaceSkill(skillId, {revision})
      .catch(async error => {
        if (
          revision !== undefined ||
          !(error instanceof AssetHubApiError) ||
          !(
            error.status === 404 ||
            (error.status === 403 && error.code === 'WORKSPACE_SKILL_FORBIDDEN')
          )
        )
          throw error
        const listed = await findRunnableSkill(
          () => runnableSkillList(ctx),
          skillId,
        )
        if (!listed) throw (await teamSkillHint(ctx, skillId)) ?? error
        return {
          ...listed,
          fullMethod: false,
          note: 'Runnable, but its full method cannot be read before it runs here. Choose it from its summary (and recommendedModels for a goal skill); run it with skills run <skillId>.',
        }
      })
    print(skill)
    return
  }
  if (subcommand === 'memory') {
    // `skills get` hands back workflowRef and evidence[] as bare ids. This
    // resolves each one into the memory it points at, and gives every cited
    // memory a memoryId that `memory replay` takes directly.
    const skillId = requirePositional(positionals, 2, 'skill-id')
    const links = await ctx.client.v2.getSkillMemoryLinks(skillId, {
      revision: hasFlag(ctx.flags, 'revision')
        ? parsePositiveIntegerFlag(ctx.flags, 'revision', 1)
        : undefined,
    })
    const imagesDir = getFlag(ctx.flags, 'images')
    if (!imagesDir) {
      print(links)
      return
    }
    // Images are fetched one node at a time through the EXISTING image
    // operation rather than inlined into the resolve response: a skill citing
    // eight memories would otherwise be a multi-megabyte JSON body on every
    // read. A node whose image is over that endpoint's cap answers 413 and is
    // recorded as a failure here, not silently skipped.
    const downloaded: {memoryId: string; path: string; bytes: number}[] = []
    const failed: {memoryId: string; error: string}[] = []
    // Every citing shape, flattened to the (graph, node) the image operation
    // takes: workflowRef, evidence[], and a built skill's references[].nodes,
    // whose graph id lives on the parent reference rather than the node.
    const candidates: {memoryId: string; graphId: string; nodeId: string}[] = [
      ...(links.workflowRef
        ? [
            {
              ref: links.workflowRef,
              graphId: links.workflowRef.graphId,
              nodeId: links.workflowRef.nodeId,
            },
          ]
        : []),
      ...links.evidence.map(ref => ({
        ref,
        graphId: ref.graphId ?? '',
        nodeId: ref.artifactId ?? '',
      })),
      ...links.references.flatMap(reference =>
        reference.nodes.map(node => ({
          ref: node,
          graphId: reference.graphId ?? '',
          nodeId: node.nodeId,
        })),
      ),
    ]
      .filter(
        entry =>
          entry.ref.status === 'resolved' &&
          entry.ref.node?.hasImage === true &&
          entry.graphId !== '' &&
          entry.nodeId !== '',
      )
      .map(entry => ({
        memoryId: entry.ref.memoryId ?? '',
        graphId: entry.graphId,
        nodeId: entry.nodeId,
      }))
    await mkdir(resolve(imagesDir), {recursive: true})
    for (const ref of candidates) {
      const memoryId = ref.memoryId
      try {
        const image = await ctx.client.v2.getGraphNodeImage(
          ref.graphId,
          ref.nodeId,
        )
        // The memory id carries colons and, for a node id, slashes are
        // possible — neither is safe in a file name.
        const name = `${memoryId.replaceAll(/[^A-Za-z0-9._-]/gu, '_')}.${
          image.mediaType.split('/')[1] ?? 'bin'
        }`
        const path = resolve(imagesDir, name)
        await writeFile(path, Buffer.from(image.data, 'base64'))
        downloaded.push({memoryId, path, bytes: image.bytes})
      } catch (error) {
        failed.push({
          memoryId,
          error: error instanceof Error ? error.message : 'download failed',
        })
      }
    }
    print({...links, images: {downloaded, failed}})
    if (failed.length > 0) process.exitCode = 1
    return
  }
  if (subcommand === 'controls') {
    const mode = parseEnumFlag(ctx.flags, 'mode', [
      'automatic',
      'manual',
      'off',
    ] as const)
    if (!mode) throw new Error('Missing required flag: --mode')
    requireFlag(ctx.flags, 'revision')
    requireFlag(ctx.flags, 'grant-revision')
    print(
      await ctx.client.v2.setWorkspaceSkillControls(
        requirePositional(positionals, 2, 'skill-id'),
        {
          expectedRevision: parsePositiveIntegerFlag(ctx.flags, 'revision', 1),
          expectedGrantRevision: parsePositiveIntegerFlag(
            ctx.flags,
            'grant-revision',
            1,
          ),
          mode,
          ...(hasFlag(ctx.flags, 'share') ? {share: true} : {}),
        },
      ),
    )
    return
  }
  if (subcommand === 'proposal') {
    print(
      await ctx.client.v2.getWorkspaceSkillProposal(
        requirePositional(positionals, 2, 'proposal-id'),
      ),
    )
    return
  }
  if (['learn', 'prepare'].includes(subcommand ?? '')) {
    const input = await readJsonArgument(
      requireFlag(ctx.flags, 'input-json'),
      '--input-json',
    )
    const operationId =
      subcommand === 'learn'
        ? requireFlag(ctx.flags, 'operation-id')
        : undefined
    if (
      operationId != null &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        operationId,
      )
    )
      throw new Error(
        '--operation-id must be a UUID; reuse the same ID and input after an uncertain response',
      )
    if (operationId != null) activeExecution.operationId = operationId
    print(
      subcommand === 'learn'
        ? await ctx.client.v2.learnWorkspaceSkill(
            input as Parameters<typeof ctx.client.v2.learnWorkspaceSkill>[0],
            {idempotencyKey: operationId!},
          )
        : await ctx.client.v2.prepareWorkspaceSkillProposal(
            input as Parameters<
              typeof ctx.client.v2.prepareWorkspaceSkillProposal
            >[0],
          ),
    )
    return
  }
  if (['update', 'accept'].includes(subcommand ?? '')) {
    const id = requirePositional(
      positionals,
      2,
      subcommand === 'update' ? 'skill-id' : 'proposal-id',
    )
    const input = await readJsonArgument(
      requireFlag(ctx.flags, 'input-json'),
      '--input-json',
    )
    print(
      subcommand === 'update'
        ? await ctx.client.v2.updateWorkspaceSkill(
            id,
            input as Parameters<typeof ctx.client.v2.updateWorkspaceSkill>[1],
          )
        : await ctx.client.v2.acceptWorkspaceSkillProposal(
            id,
            input as Parameters<
              typeof ctx.client.v2.acceptWorkspaceSkillProposal
            >[1],
          ),
    )
    return
  }
  if (subcommand === 'official') {
    const action = requirePositional(
      positionals,
      2,
      'list|install|prepare|customize',
    )
    if (action === 'list') {
      print(await ctx.client.v2.listOfficialWorkspaceSkills())
      return
    }
    const skillId = requirePositional(positionals, 3, 'skill-id')
    if (action === 'install') {
      requireFlag(ctx.flags, 'revision')
      print(
        await ctx.client.v2.installOfficialWorkspaceSkill(skillId, {
          revision: parsePositiveIntegerFlag(ctx.flags, 'revision', 1),
          expectedRevision: hasFlag(ctx.flags, 'expected-revision')
            ? parsePositiveIntegerFlag(ctx.flags, 'expected-revision', 1)
            : null,
          expectedGrantRevision: hasFlag(ctx.flags, 'expected-grant-revision')
            ? parsePositiveIntegerFlag(ctx.flags, 'expected-grant-revision', 1)
            : null,
          confirmedContentSha256: requireFlag(ctx.flags, 'content-sha256'),
        }),
      )
      return
    }
    if (action === 'prepare') {
      const input = await readJsonArgument(
        requireFlag(ctx.flags, 'input-json'),
        '--input-json',
      )
      print(
        await ctx.client.v2.prepareOfficialWorkspaceSkillCustomization(
          skillId,
          input as Parameters<
            typeof ctx.client.v2.prepareOfficialWorkspaceSkillCustomization
          >[1],
        ),
      )
      return
    }
    // `customize` submits the exact body `prepare` returned, unchanged: the
    // server checks the confirmed hash against a fresh re-read of the
    // installed source, so a hand-edited body fails the hash match.
    if (action === 'customize') {
      const input = await readJsonArgument(
        requireFlag(ctx.flags, 'input-json'),
        '--input-json',
      )
      print(
        await ctx.client.v2.customizeOfficialWorkspaceSkill(
          skillId,
          input as Parameters<
            typeof ctx.client.v2.customizeOfficialWorkspaceSkill
          >[1],
        ),
      )
      return
    }
    throw new Error('Use skills official list|install|prepare|customize')
  }
  if (subcommand != null && SKILL_BUILD_SUBCOMMANDS.has(subcommand)) {
    await commandSkillBuild(subcommand, positionals, ctx)
    return
  }
  throw new Error(
    'Use skills list|get|push|pull|use|run|run-list|run-status|run-resume|run-verdict|memory|learn|update|controls|prepare|proposal|accept|validate|schema|build|build-status|build-enhance|build-accept|build-discard|official',
  )
}
