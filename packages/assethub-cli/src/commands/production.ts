import {executeRecorded, waitForExecution} from '../execution.js'
import {AssetHubApiError, type ProductionAutomationRequest} from '@assethub/api-client'
import {
  getFlag,
  getFlagValues,
  hasFlag,
  parsePositiveIntegerFlag,
  print,
  readJsonArgument,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import {maybeDownloadUrls, withOptionalDownloads} from '../cli/downloads.js'
import {
  getPartExtractorFlag,
  harpyAssemblyV2WaitMs,
  resolvePartExtractorApiValue,
  resolvePartExtractorForAnalyze,
  resolvePartExtractorFromMission,
  sanitizeProductionOutput,
} from '../cli/partExtractor.js'
import {
  executionExitCode,
  executionOptions,
  parseRunModeFlag,
  pollProductionStatus,
  printRecorded,
  productionAnalyzeTerminalStatuses,
  productionExecuteTerminalStatuses,
  productionSession,
  watchOptions,
  watchProductionRun,
} from '../cli/productionWatch.js'
import {
  productionAnalyzeSourceFromSource,
  recordedSource,
  resolveProductionAnalyzeSource,
  sourceFromProductionAnalyzeSource,
} from '../cli/source.js'
import type {CommandContext} from '../cli/types.js'
import {interventionOpsFromArgs, readOpsJsonFlag} from './intervention.js'
import {commandProductionBatch} from './productionBatch.js'
import {commandProductionRunOneShot} from './productionOneShot.js'
import {resolveProductionAnalyzeOptions} from './productionOptions.js'

export const commandProduction = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  if (subcommand === 'agents') {
    print(sanitizeProductionOutput(await ctx.client.v1.getProductionAgents()))
    return
  }
  if (subcommand === 'analyze') {
    const {options, projectContext} = await resolveProductionAnalyzeOptions(ctx)
    const session = await productionSession(
      ctx,
      'production.analyze',
      projectContext?.canvasId,
    )
    const analyzed = await executeRecorded(
      session,
      'production.analyze',
      {
        ...(await resolveProductionAnalyzeSource(ctx)),
        ...options,
      },
      executionOptions(ctx.flags),
    )
    await printRecorded(ctx, analyzed)
    return
  }

  if (subcommand === 'batch') {
    await commandProductionBatch(ctx)
    return
  }

  if (subcommand === 'automation') {
    const session = await productionSession(ctx, 'production.automation')
    const input = getFlag(ctx.flags, 'input-json')
    const body = input
      ? await readJsonArgument(input, '--input-json')
      : {
          images: [await resolveProductionAnalyzeSource(ctx)],
          agentVersion: resolvePartExtractorForAnalyze(ctx.flags),
          name: getFlag(ctx.flags, 'name'),
        }
    if (!Array.isArray(body.images) || !body.images.length)
      throw new Error('production automation requires non-empty images[]')
    const images = await Promise.all(
      body.images.map(async image => {
        if (!image || typeof image !== 'object')
          throw new Error('Invalid automation image source')
        return productionAnalyzeSourceFromSource(
          (await recordedSource(
            ctx,
            sourceFromProductionAnalyzeSource(image),
          ))!,
        )
      }),
    )
    const queued = await executeRecorded(
      session,
      'production.automation',
      {
        ...body,
        images,
        agentVersion:
          body.agentVersion ?? resolvePartExtractorForAnalyze(ctx.flags),
        ...(getFlag(ctx.flags, 'max-cost-credits')
          ? {
              maxCostCredits: parsePositiveIntegerFlag(
                ctx.flags,
                'max-cost-credits',
                1,
              ),
            }
          : {}),
      } as ProductionAutomationRequest,
      executionOptions(ctx.flags),
    )
    await printRecorded(ctx, queued)
    return
  }

  if (subcommand === 'status') {
    const orderId = requirePositional(positionals, 2, 'order-id')
    const status = hasFlag(ctx.flags, 'wait')
      ? await pollProductionStatus({
          ctx,
          orderId,
          terminalStatuses: new Set([
            ...productionAnalyzeTerminalStatuses,
            ...productionExecuteTerminalStatuses,
          ]),
        })
      : await ctx.client.v1.getProductionStatus(orderId)
    print(
      await withOptionalDownloads(
        ctx.flags,
        sanitizeProductionOutput({status}) as Record<string, unknown>,
      ),
    )
    return
  }

  if (subcommand === 'execute') {
    const confirmedTaskIds = getFlagValues(ctx.flags, 'task-id')
    if (confirmedTaskIds.length === 0) {
      throw new Error('Missing required flag: --task-id')
    }
    const partExtractionMode = getFlag(ctx.flags, 'part-extraction-mode')
    if (
      partExtractionMode != null &&
      partExtractionMode !== 'fast' &&
      partExtractionMode !== 'high_quality'
    ) {
      throw new Error('--part-extraction-mode must be "fast" or "high_quality"')
    }

    const orderId = requireFlag(ctx.flags, 'order-id')
    const missionId = requireFlag(ctx.flags, 'mission-id')
    const partExtractorFlag = getPartExtractorFlag(ctx.flags)
    const agentVersion =
      partExtractorFlag == null
        ? await resolvePartExtractorFromMission(ctx, orderId, missionId)
        : resolvePartExtractorApiValue(partExtractorFlag)

    const session = await productionSession(ctx, 'production.execute')
    const executed = await executeRecorded(
      session,
      'production.execute',
      {
        orderId,
        missionId,
        confirmedTaskIds,
        agentVersion,
        partExtractionMode,
      },
      executionOptions(ctx.flags),
    )
    await printRecorded(ctx, executed)
    return
  }

  if (subcommand === 'run') {
    // `production run --image <file|assetId>` is a different command in
    // everything but name: the one-shot image -> finished-asset flow, not
    // confirmed-task mission execution. Intercept before `--order-id` is
    // required so the mission flow below is completely untouched when
    // --image is absent.
    if (getFlag(ctx.flags, 'image') != null) {
      return commandProductionRunOneShot(ctx)
    }
    const orderId = requireFlag(ctx.flags, 'order-id')
    const missionId = requireFlag(ctx.flags, 'mission-id')
    const runMode = parseRunModeFlag(ctx.flags)
    const partExtractionMode = getFlag(ctx.flags, 'part-extraction-mode')
    if (
      partExtractionMode != null &&
      partExtractionMode !== 'fast' &&
      partExtractionMode !== 'high_quality'
    ) {
      throw new Error('--part-extraction-mode must be "fast" or "high_quality"')
    }

    const partExtractorFlag = getPartExtractorFlag(ctx.flags)
    const agentVersion =
      partExtractorFlag == null
        ? await resolvePartExtractorFromMission(ctx, orderId, missionId)
        : resolvePartExtractorApiValue(partExtractorFlag)

    const confirmedTaskIds = getFlagValues(ctx.flags, 'task-id')
    const allowedModelIds = getFlagValues(ctx.flags, 'allowed-model-id')
    const maxIterations =
      getFlag(ctx.flags, 'max-iterations') == null
        ? undefined
        : parsePositiveIntegerFlag(ctx.flags, 'max-iterations', 1)
    const maxCostCredits =
      getFlag(ctx.flags, 'max-cost-credits') == null
        ? undefined
        : parsePositiveIntegerFlag(ctx.flags, 'max-cost-credits', 1)

    const started = await ctx.client.v1.runProduction({
      orderId,
      missionId,
      agentVersion,
      runMode,
      ...(confirmedTaskIds.length > 0 ? {confirmedTaskIds} : {}),
      ...(allowedModelIds.length > 0 ? {allowedModelIds} : {}),
      ...(partExtractionMode != null
        ? {partExtractionMode: partExtractionMode as 'fast' | 'high_quality'}
        : {}),
      ...(maxIterations != null ? {maxIterations} : {}),
      ...(maxCostCredits != null ? {maxCostCredits} : {}),
    })
    const status = hasFlag(ctx.flags, 'wait')
      ? await watchProductionRun({ctx, orderId})
      : undefined
    print(
      await withOptionalDownloads(
        ctx.flags,
        sanitizeProductionOutput({started, status}) as Record<string, unknown>,
      ),
    )
    return
  }

  if (subcommand === 'resume') {
    const id = requirePositional(positionals, 2, 'run-id|order-id')
    const expected = getFlag(ctx.flags, 'expected-resume-count')
    const expectedResumeCount =
      expected === undefined ? undefined : Number(expected)
    if (
      expectedResumeCount !== undefined &&
      (!Number.isSafeInteger(expectedResumeCount) || expectedResumeCount < 0)
    )
      throw new Error('--expected-resume-count must be a whole number')
    // A run ID resumes that run's graph and can be followed with --wait; an
    // order ID resumes the graph only. Without --wait a failed run lookup
    // (not a run, or no access to runs) falls back to the order ID as before.
    const wait = hasFlag(ctx.flags, 'wait')
    const run = await ctx.client.v2.getRun(id).catch((error: unknown) => {
      if (!wait || (error instanceof AssetHubApiError && error.status === 404))
        return undefined
      throw error
    })
    const resumed = await ctx.client.v2.resumeProduction(
      run?.orderIds[0] ?? id,
      expectedResumeCount === undefined ? {} : {expectedResumeCount},
    )
    if (!wait) {
      print(run ? {...resumed, runId: run.runId} : resumed)
      return
    }
    if (!run)
      throw new Error(
        '--wait follows a run: pass the run ID (runs get shows it) instead of the order ID.',
      )
    const execution = await waitForExecution(ctx.client, run.runId, {
      ...watchOptions(ctx.flags),
      timeoutMs: parsePositiveIntegerFlag(
        ctx.flags,
        'timeout-ms',
        harpyAssemblyV2WaitMs,
      ),
    })
    const downloads = await maybeDownloadUrls(ctx.flags, execution.outputs)
    print({resume: resumed, execution, ...(downloads ? {downloads} : {})})
    process.exitCode = executionExitCode(execution)
    return
  }

  if (subcommand === 'interventions') {
    const orderId = requirePositional(positionals, 2, 'order-id')
    print(await ctx.client.v2.listInterventions(orderId))
    return
  }

  if (subcommand === 'intervene') {
    const orderId = requirePositional(positionals, 2, 'order-id')
    const usesOpsJson = hasFlag(ctx.flags, 'ops-json')
    const flagOps = interventionOpsFromArgs(ctx.args)
    // Refused rather than concatenated: with both present the batch's order
    // would depend on which source the CLI happened to read first, and that
    // order becomes the log's seq order.
    if (usesOpsJson && flagOps.length > 0) {
      throw new Error(
        'Use either --ops-json or the individual op flags, not both.',
      )
    }
    const interventions = usesOpsJson
      ? await readOpsJsonFlag(ctx.flags)
      : flagOps
    if (interventions.length === 0) {
      throw new Error(
        'No interventions given. Use --exclude/--include/--add-part/--rename/--reject/--regenerate/--set-param, or --ops-json.',
      )
    }
    const idempotencyKey = getFlag(ctx.flags, 'idempotency-key')
    const appended = await ctx.client.v2.appendInterventions(
      orderId,
      interventions,
      // Omitted rather than passed as undefined so the request carries no header
      // at all; the server then reports `idempotent: false` back.
      idempotencyKey == null ? {} : {idempotencyKey},
    )
    print({appended, interventions})
    return
  }

  if (subcommand === 'watch') {
    const orderId = requirePositional(positionals, 2, 'order-id')
    const status = await watchProductionRun({ctx, orderId})
    print(
      await withOptionalDownloads(
        ctx.flags,
        sanitizeProductionOutput({status}) as Record<string, unknown>,
      ),
    )
    return
  }

  throw new Error(
    'Unknown production command. Use "production agents", "production analyze", "production batch", "production automation", "production run", "production watch", "production status", "production execute", "production intervene", "production interventions", or "production resume".',
  )
}
