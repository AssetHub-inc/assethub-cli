import {importCanvasAssetWithState} from '../canvasAssetImport.js'
import {openExecutionSession} from '../execution.js'
import {
  FEATURE_NOT_AVAILABLE_MESSAGE,
  isFeatureNotAvailableError,
} from '../networkErrors.js'
import {
  findRunnableSkill,
  goalModelLimit,
  nextSkillRunAction,
  pinSkill,
} from '../skillRun.js'
import {
  listSkillRunReceipts,
  readSkillRunReceipt,
  writeSkillRunReceipt,
} from '../skillRunReceipts.js'
import {AssetHubApiError} from '@assethub/api-client'
import {basename, dirname, resolve} from 'node:path'
import {stderr} from 'node:process'
import {
  assertFlagHasValue,
  getFlag,
  getFlagValues,
  hasFlag,
  operationIdFlag,
  parseEnumFlag,
  parsePositiveIntegerFlag,
  print,
  readTextArgument,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import {CALLER_ERROR_STATUSES} from '../cli/internalApi.js'
import {selectedCanvasId, stateOptions} from '../cli/productionWatch.js'
import type {CommandContext} from '../cli/types.js'
import {type RunPin, finishSkillRun, runnableSkillList} from './skillRunHelpers.js'

export const commandSkillRun = async (
  subcommand: string,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  const skillId = requirePositional(positionals, 2, 'skill-id')
  const wait = hasFlag(ctx.flags, 'wait')
  const outDirFlag = getFlag(ctx.flags, 'out-dir')
  try {
    if (subcommand === 'run') {
      const filePath = getFlag(ctx.flags, 'file')
      const imageAssetId = getFlag(ctx.flags, 'image-asset')
      if ((filePath == null) === (imageAssetId == null))
        throw new Error(
          'Pass exactly one image: --file <path> (a picture on this computer) or --image-asset <asset-id>.',
        )
      // No default: a run's limit is internal unless the server still asks
      // for one (a v7 run outside skill_run_internal_limit answers 422).
      const goal = hasFlag(ctx.flags, 'goal')
      const budgetCredits = hasFlag(ctx.flags, 'budget')
        ? parsePositiveIntegerFlag(ctx.flags, 'budget', 1)
        : undefined
      // Checked before any upload or start, so a bad flag costs nothing.
      const modelLimit = goalModelLimit({
        image: getFlagValues(ctx.flags, 'image-model'),
        mesh: getFlagValues(ctx.flags, 'mesh-model'),
      })
      const operationId = operationIdFlag(ctx.flags)
      const expected = {
        revision: hasFlag(ctx.flags, 'revision')
          ? parsePositiveIntegerFlag(ctx.flags, 'revision', 1)
          : undefined,
        contentSha256: getFlag(ctx.flags, 'content-sha256'),
      }
      // The step-skill read knows this workspace's step skills. Anything it
      // cannot find (404), or may not read (403 WORKSPACE_SKILL_FORBIDDEN, an
      // official V8 release not installed yet or a skill shared to staff), is
      // looked up in the one runnable list `skills list --runnable` prints and
      // started the way its source needs: a goal skill is pinned by the
      // server, a staff share by its share, a showcase skill by its release.
      // Anything else keeps its error before an upload (`--goal` skips the read).
      const goalPin: RunPin = {skillId, title: skillId, ...expected}
      const pin: RunPin = goal
        ? goalPin
        : await pinSkill(ctx.client, skillId, expected).catch(async error => {
            if (
              !(error instanceof AssetHubApiError) ||
              !(
                error.status === 404 ||
                (error.status === 403 &&
                  error.code === 'WORKSPACE_SKILL_FORBIDDEN')
              )
            )
              throw error
            const listed = await findRunnableSkill(
              () => runnableSkillList(ctx),
              skillId,
            )
            if (listed?.source === 'staff-share')
              return {
                skillId: listed.skillId,
                title: listed.summary,
                revision: expected.revision ?? listed.revision,
                contentSha256: expected.contentSha256,
                shareId: listed.shareId,
              }
            if (listed?.source === 'showcase')
              return {
                skillId: listed.skillId,
                title: listed.summary,
                revision: listed.revision,
                showcase: true as const,
              }
            if (listed?.goal) return {...goalPin, goal: true as const}
            throw error
          })
      const stepSkill = !goal && !pin.goal
      // Same as the Use skill card: a step skill picks its models in its steps.
      if (stepSkill && modelLimit.models)
        throw new Error(
          `"${pin.title}" picks its models in its own steps, so --image-model and --mesh-model do not apply. Run it again without them.`,
        )
      const {canvas} = await openExecutionSession({
        ...stateOptions(ctx),
        canvasId: selectedCanvasId(ctx.flags),
      })
      const sourceImageAssetId =
        imageAssetId ??
        (
          await importCanvasAssetWithState({
            client: ctx.client,
            baseUrl: ctx.client.baseUrl,
            ownerId: canvas.ownerId,
            canvasId: canvas.id,
            stateDir: stateOptions(ctx).stateDir,
            filePath: assertFlagHasValue(filePath!, '--file <image>'),
          })
        ).assetId
      stderr.write(
        `Running "${pin.title}"${pin.revision ? ` (revision ${pin.revision})` : ''}${budgetCredits === undefined ? '' : ` with a limit of ${budgetCredits} credits`} on canvas ${canvas.id}.\n` +
          `If this command is interrupted, run it again with --operation-id ${operationId}: that continues the same run instead of paying twice.\n` +
          (modelLimit.models
            ? `Models: image ${modelLimit.models.image?.join(', ') ?? 'auto'}; 3D ${modelLimit.models.mesh?.join(', ') ?? 'auto'}.\n`
            : ''),
      )
      const startBody = {
        clientOperationId: operationId,
        canvasId: canvas.id,
        sourceImageAssetId,
        ...(budgetCredits !== undefined ? {budgetCredits} : {}),
        ask: hasFlag(ctx.flags, 'ask')
          ? await readTextArgument(requireFlag(ctx.flags, 'ask'))
          : undefined,
        ...(pin.revision ? {expectedRevision: pin.revision} : {}),
        ...(pin.contentSha256
          ? {expectedContentSha256: pin.contentSha256}
          : {}),
        ...modelLimit,
        executionContext: {
          canvasId: canvas.id,
          clientOperationId: operationId,
          source: 'cli' as const,
        },
      }
      const started = pin.shareId
        ? await ctx.client.v2.startStaffSharedWorkspaceSkillRun(
            pin.shareId,
            startBody,
          )
        : pin.showcase
          ? await ctx.client.v2.startShowcaseWorkspaceSkillRun(pin.skillId, {
              ...startBody,
              expectedRevision: undefined,
              revision: pin.revision!,
            })
          : await ctx.client.v2.startWorkspaceSkillRun(skillId, startBody)
      // Read, resume and verdict use the skill id the start answered (a staff
      // share may have been named by its share id).
      const runSkillId = started.skillId ?? pin.skillId
      const outDir = outDirFlag
        ? resolve(outDirFlag)
        : filePath
          ? dirname(resolve(filePath))
          : undefined
      // Written before waiting, so a closed window or a sleeping laptop can
      // still find this run with `skills run-list`.
      await writeSkillRunReceipt(stateOptions(ctx).stateDir, {
        schemaVersion: 'assethub.skill-run.v1',
        baseUrl: ctx.client.baseUrl,
        ownerId: canvas.ownerId,
        skillId: runSkillId,
        skillTitle: pin.title,
        // A goal run is pinned by the server; the start answer carries it.
        revision: pin.revision ?? started.pin.revision,
        runId: started.runId,
        operationId,
        canvasId: canvas.id,
        ...(filePath ? {sourceFile: resolve(filePath)} : {}),
        ...(outDir ? {outDir} : {}),
        startedIn: process.cwd(),
        startedAt: new Date().toISOString(),
      }).catch(error =>
        stderr.write(
          `Could not record this run locally (${error instanceof Error ? error.message : error}); keep the operation id above.\n`,
        ),
      )
      await finishSkillRun(ctx, {
        skillId: runSkillId,
        runId: started.runId,
        wait,
        outDir,
        sourceFileName: filePath ? basename(filePath) : undefined,
        skillTitle: pin.title,
        extra: {operationId, canvasId: canvas.id, pin: started.pin},
      })
      return
    }
    const runId = requirePositional(positionals, 3, 'run-id')
    // A run started from this computer saves into the original's folder
    // unless --out-dir says otherwise.
    const receipt = await readSkillRunReceipt(stateOptions(ctx).stateDir, runId)
    const saveTo = {
      outDir: outDirFlag ?? receipt?.outDir,
      ...(!outDirFlag && receipt?.sourceFile
        ? {sourceFileName: basename(receipt.sourceFile)}
        : {}),
      ...(receipt ? {skillTitle: receipt.skillTitle} : {}),
    }
    if (subcommand === 'run-status') {
      await finishSkillRun(ctx, {
        skillId,
        runId,
        wait,
        ...saveTo,
        attempts: hasFlag(ctx.flags, 'attempts'),
      })
      return
    }
    if (subcommand === 'run-resume') {
      // A run with an internal limit just continues; --add-credits only
      // where the server still asks for an amount.
      const operationId = operationIdFlag(ctx.flags)
      await ctx.client.v2.resumeWorkspaceSkillRun(skillId, runId, {
        clientOperationId: operationId,
        ...(hasFlag(ctx.flags, 'add-credits')
          ? {addCredits: parsePositiveIntegerFlag(ctx.flags, 'add-credits', 1)}
          : {}),
      })
      await finishSkillRun(ctx, {
        skillId,
        runId,
        wait,
        ...saveTo,
        extra: {operationId},
      })
      return
    }
    if (subcommand === 'run-answer') {
      const answer = requireFlag(ctx.flags, 'answer')
      await ctx.client.v2.answerWorkspaceSkillRun(skillId, runId, answer)
      await finishSkillRun(ctx, {skillId, runId, wait, ...saveTo})
      return
    }
    if (subcommand === 'run-stop') {
      await ctx.client.v2.stopWorkspaceSkillRun(skillId, runId)
      await finishSkillRun(ctx, {skillId, runId, wait, ...saveTo})
      return
    }
    if (subcommand === 'run-verdict') {
      const verdict = parseEnumFlag(ctx.flags, 'verdict', [
        'keep',
        'not-right',
      ] as const)
      if (!verdict)
        throw new Error('Missing required flag: --verdict keep|not-right')
      print(
        await ctx.client.v2.recordWorkspaceSkillRunVerdict(skillId, runId, {
          verdict: verdict === 'keep' ? 'keep' : 'not_right',
          note: getFlag(ctx.flags, 'note'),
        }),
      )
      return
    }
  } catch (error) {
    if (
      error instanceof AssetHubApiError &&
      CALLER_ERROR_STATUSES.has(error.status)
    ) {
      // A key without skill runs gets the same 404 as an unknown path.
      const unavailable =
        error.code === 'SKILL_RUN_DISABLED' ||
        (subcommand === 'run' &&
          error.status === 404 &&
          error.code === 'NOT_FOUND')
      print({
        error: {
          code: error.code,
          message: unavailable
            ? 'Running skills is not available on this account yet.'
            : isFeatureNotAvailableError(error)
              ? FEATURE_NOT_AVAILABLE_MESSAGE
              : error.message,
          status: error.status,
        },
      })
      process.exitCode = 2
      return
    }
    throw error
  }
  throw new Error(
    'Use skills run|run-status|run-resume|run-answer|run-stop|run-verdict',
  )
}

/**
 * `skills run-list`: the skill runs started from this computer (by default
 * from this folder), newest first, with their live status. Free: only reads.
 */
export const commandSkillRunList = async (ctx: CommandContext): Promise<void> => {
  const {ownerId} = await ctx.client.v2.getCapabilities()
  const receipts = await listSkillRunReceipts(stateOptions(ctx).stateDir, {
    baseUrl: ctx.client.baseUrl,
    ownerId,
    cwd: process.cwd(),
    file: getFlag(ctx.flags, 'file'),
    all: hasFlag(ctx.flags, 'all'),
  })
  const limit = parsePositiveIntegerFlag(ctx.flags, 'limit', 10)
  const items = []
  for (const receipt of receipts.slice(0, limit)) {
    const run = await ctx.client.v2
      .getWorkspaceSkillRun(receipt.skillId, receipt.runId)
      .catch((error: unknown) =>
        error instanceof AssetHubApiError
          ? {error: error.code}
          : Promise.reject(error),
      )
    const status = 'status' in run ? run.status : 'unknown'
    items.push({
      ...receipt,
      status,
      ...('budget' in run ? {budget: run.budget} : {}),
      ...('error' in run ? {error: run.error} : {}),
      next:
        status === 'completed'
          ? `Save the results next to the original: assethub skills run-status ${receipt.skillId} ${receipt.runId}`
          : 'status' in run
            ? nextSkillRunAction(run)
            : undefined,
    })
  }
  print({
    items,
    ...(items.length === 0
      ? {
          hint: hasFlag(ctx.flags, 'all')
            ? 'No skill runs were started from this computer with this account.'
            : 'No skill runs were started from this folder. Try --all for every folder on this computer.',
        }
      : {}),
  })
}
