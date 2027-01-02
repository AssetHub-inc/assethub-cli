import {executeRecorded} from '../execution.js'
import {
  DEFAULT_MAX_PARTS,
  PART_COMPOSER_V6_AGENT_VERSION,
  buildAutomationConfig,
  buildComposerPartsFromMeshExecutions,
  detectOneShotImageInput,
  estimateOneShotCost,
  exceedsMaxCost,
  parseComposeFlag,
  pollAutomationBatch,
  readServerCostBreakdown,
  resolveFullBodyImageAssetId,
  serverSupportsV6Compose,
  withErrorHint,
} from '../productionOneShot.js'
import type {
  CanvasExecution,
  MeshComposeRequest,
  MeshComposerPart,
  ProductionAutomationBatchStatusResult,
  ProductionAutomationRequest,
  ProductionAutomationResult,
} from '@assethub/api-client'
import {existsSync} from 'node:fs'
import {stderr} from 'node:process'
import {setTimeout as delay} from 'node:timers/promises'
import {
  getFlag,
  hasFlag,
  parsePositiveIntegerFlag,
  print,
  requireFlag,
} from '../cli/args.js'
import {compareEstimate, creditSnapshot} from '../cli/credits.js'
import {withOptionalDownloads} from '../cli/downloads.js'
import {
  resolvePartExtractorForAnalyze,
  sanitizeProductionOutput,
} from '../cli/partExtractor.js'
import {
  executionExitCode,
  executionOptions,
  productionSession,
} from '../cli/productionWatch.js'
import {
  productionAnalyzeSourceFromSource,
  recordedSource,
  requireSource,
} from '../cli/source.js'
import {sourceInputCount} from '../cli/sourceJson.js'
import {type CommandContext, type Flags, defaultMeshModelId} from '../cli/types.js'

/**
 * `production run --image <file|assetId>`: the one-shot "image -> finished
 * asset" command. A thin wrapper around `production automation` (which
 * already does split -> mesh x N -> compose server-side) plus waiting,
 * cost estimation and downloads — it never re-implements the manual
 * split/mesh/compose dance. See productionOneShot.ts for the pure,
 * independently-tested pieces (image-flag resolution, cost estimate math,
 * batch-status polling, the V6 compose fallback's mesh<->image pairing, and
 * error hints); this function only wires them to the client and to flags.
 */
export const commandProductionRunOneShot = async (ctx: CommandContext): Promise<void> => {
  if (sourceInputCount(ctx.flags) > 0) {
    throw new Error(
      '--image already resolves a source; do not combine it with --file/--source-id/--source-url/other source flags.',
    )
  }
  const imageValue = requireFlag(ctx.flags, 'image')
  const detected = detectOneShotImageInput(imageValue, existsSync)
  const sourceFlags: Flags = {
    ...ctx.flags,
    ...(detected.kind === 'file'
      ? {file: detected.path}
      : {'source-id': detected.resourceId}),
  }

  const compose = parseComposeFlag(getFlag(ctx.flags, 'compose'))
  const meshModelId = getFlag(ctx.flags, 'mesh-model') ?? defaultMeshModelId
  const maxParts =
    getFlag(ctx.flags, 'max-parts') == null
      ? DEFAULT_MAX_PARTS
      : parsePositiveIntegerFlag(ctx.flags, 'max-parts', 1)
  const maxCostCredits =
    getFlag(ctx.flags, 'max-cost') == null
      ? undefined
      : parsePositiveIntegerFlag(ctx.flags, 'max-cost', 1)
  const agentVersion = resolvePartExtractorForAnalyze(ctx.flags)

  // Every number below comes from a side-effect-free GET; nothing here
  // starts real (billable) work, so this runs whether or not --estimate was
  // passed and gates --max-cost before the real automation call below.
  const [models, composerCapabilities] = await Promise.all([
    ctx.client.v2.listModels({domain: 'meshGen'}),
    ctx.client.v2.getMeshComposers(),
  ])
  const meshModel = models.find(model => model.id === meshModelId)
  const composeCredits =
    compose === 'v6'
      ? (composerCapabilities.quotes?.find(quote => quote.agentVersion === 'v6')
          ?.credits ?? null)
      : undefined
  const estimate = estimateOneShotCost({
    meshModel,
    maxParts,
    composeRequested: compose === 'v6',
    composeCredits,
  })

  if (exceedsMaxCost(estimate.totalCredits, maxCostCredits)) {
    throw new Error(
      `Estimated cost ${estimate.totalCredits} credits exceeds --max-cost ${maxCostCredits}; refusing to run before spending anything. ${estimate.notes.join(' ')}`,
    )
  }

  if (hasFlag(ctx.flags, 'estimate')) {
    const balance = await creditSnapshot(ctx.client)
    const {meshGeneration, compose: composition} = estimate.breakdown
    const priced = meshGeneration.total !== null && composition.total !== null
    print({
      estimate,
      balance,
      affordability: {
        ...compareEstimate(priced ? estimate.totalCredits : null, balance.availableCredits),
        note: 'Partial estimate for mesh generation and explicitly requested composition. Split and any automatic composition are excluded. Actual cost and plan access can vary.',
      },
    })
    return
  }

  const session = await productionSession(ctx, 'production.automation')
  const source = await recordedSource(
    ctx,
    await requireSource({
      flags: sourceFlags,
      client: ctx.client,
      fileMediaType: 'image',
      preferUploadId: true,
    }),
  )
  const analyzeImage = productionAnalyzeSourceFromSource(source!)
  const config = buildAutomationConfig(compose)
  const body = {
    images: [analyzeImage],
    agentVersion,
    ...(config ? {config} : {}),
    ...(compose === 'v6' ? {partComposerAgentVersion: PART_COMPOSER_V6_AGENT_VERSION} : {}),
    ...(maxCostCredits != null ? {maxCostCredits} : {}),
  } as ProductionAutomationRequest

  const queued = (await executeRecorded(
    session,
    'production.automation',
    body,
    executionOptions(ctx.flags),
  )) as unknown as ProductionAutomationResult & {execution: CanvasExecution}
  stderr.write(`[run] batch=${queued.batchId}\n`)

  // `estimatedCostBreakdown`'s presence on the automation response itself
  // (assethub-web #8179) is the proof that this server understood
  // `partComposerAgentVersion` and already ran Composer V6 server-side, in
  // the same call — no client-side fallback compose is needed. Its absence
  // means an older, currently-deployed server silently ignored that field,
  // so the CLI still has to pair parts and run compose itself below.
  const serverHandledV6Compose =
    compose === 'v6' &&
    serverSupportsV6Compose(queued as unknown as Record<string, unknown>)
  const needsFallbackCompose = compose === 'v6' && !serverHandledV6Compose

  let batchStatus: ProductionAutomationBatchStatusResult | undefined
  if (hasFlag(ctx.flags, 'wait') || needsFallbackCompose) {
    batchStatus = await pollAutomationBatch({
      getStatus: () => ctx.client.v1.getProductionAutomationStatus(queued.batchId),
      sleep: ms => delay(ms),
      intervalMs: parsePositiveIntegerFlag(ctx.flags, 'interval-ms', 5000),
      timeoutMs: parsePositiveIntegerFlag(ctx.flags, 'timeout-ms', 1800000),
      onProgress: lines => lines.forEach(line => stderr.write(`${line}\n`)),
    })
  }

  let composeExecution: CanvasExecution | undefined
  if (needsFallbackCompose) {
    const order = queued.images[0]
    if (!order)
      throw new Error('Automation did not return an order for the requested image.')
    if (
      batchStatus?.images.find(image => image.orderId === order.orderId)
        ?.status === 'failed'
    )
      throw new Error(
        `Automation failed for order ${order.orderId}; there is nothing to compose.`,
      )
    const runs = await ctx.client.v2.listCanvasRuns(session.canvas.id, {limit: 200})
    const parts: MeshComposerPart[] = buildComposerPartsFromMeshExecutions(
      runs.items,
      order.orderId,
    )
    const fullBodyImageAssetId =
      resolveFullBodyImageAssetId(runs.items, order.orderId) ??
      (detected.kind === 'resourceId' ? detected.resourceId : undefined)
    if (parts.length === 0 || fullBodyImageAssetId == null) {
      throw withErrorHint(
        new Error(
          'Could not find mesh part outputs (and the source image they were generated from) to compose for this order.',
        ),
      )
    }
    try {
      const composeQueued = await executeRecorded(
        session,
        'mesh.compose',
        {
          parts,
          fullBodyImageAssetId,
          agentVersion: 'v6',
        } as Omit<MeshComposeRequest, 'executionContext'>,
        executionOptions(ctx.flags),
      )
      composeExecution = composeQueued.execution
    } catch (error) {
      throw error instanceof Error ? withErrorHint(error) : error
    }
  }

  // The automation receipt (`queued.execution`) is only the split stage's own
  // execution row; the real completion signal for the whole order (mesh gen
  // across every part, plus compose when the server ran it) is the batch
  // status polled above. Once that says the order is done, re-fetch the
  // execution so `--download`/the printed summary reflect the final state
  // rather than the split-stage snapshot from right after submission.
  const finalExecution =
    composeExecution ??
    (batchStatus != null
      ? await ctx.client.v2.getRun(queued.execution.runId)
      : queued.execution)

  // Prefer the server's own reported cost (#8179) over our preflight
  // best-effort `estimate` once we actually have it; absent on a server
  // that has not deployed #8179 yet, in which case only `estimate` (used
  // for the --max-cost gate above) is available.
  const serverCost = readServerCostBreakdown(
    queued as unknown as Record<string, unknown>,
  )

  // The machine-readable summary this prints is always JSON, matching every
  // other command in this CLI; --json is accepted (it is a no-op) rather than
  // rejected, since there is no plain-text mode here to opt out of.
  print(
    await withOptionalDownloads(
      ctx.flags,
      sanitizeProductionOutput({
        batchId: queued.batchId,
        estimatedCostCredits: queued.estimatedCostCredits,
        ...(serverCost ?? {}),
        images: queued.images,
        estimate,
        batchStatus,
        compose: composeExecution,
        execution: finalExecution,
      }) as Record<string, unknown>,
    ),
  )
  process.exitCode = executionExitCode(finalExecution)
}
