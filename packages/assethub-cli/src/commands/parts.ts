import {
  CliExecutionError,
  activeExecution,
  executeRecorded,
  waitForExecution,
} from '../execution.js'
import {
  FEATURE_NOT_AVAILABLE_MESSAGE,
  isFeatureNotAvailableError,
} from '../networkErrors.js'
import {
  AssetHubApiError,
  type BlobLocation,
  type Job,
  childOperationId,
} from '@assethub/api-client'
import {randomUUID} from 'node:crypto'
import {stderr} from 'node:process'
import {
  getFlag,
  getFlagValues,
  hasFlag,
  parsePositiveIntegerFlag,
  print,
} from '../cli/args.js'
import {maybeDownloadUrls} from '../cli/downloads.js'
import {
  executionOptions,
  productionSession,
  watchOptions,
} from '../cli/productionWatch.js'
import {
  productionAnalyzeSourceFromSource,
  recordedSource,
  requireSource,
  sourceFromProductionAnalyzeSource,
} from '../cli/source.js'
import {sourceInputCount} from '../cli/sourceJson.js'
import type {CommandContext, ProductionAnalyzeSourceInput} from '../cli/types.js'
import {recordedOutputs, runPartSplit} from './partsSplit.js'

const firstStringValueForKeys = (
  value: unknown,
  keys: Set<string>,
): string | undefined => {
  if (value == null || typeof value !== 'object') {
    return undefined
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstStringValueForKeys(item, keys)
      if (found != null) {
        return found
      }
    }
    return undefined
  }

  for (const [key, entry] of Object.entries(value)) {
    if (keys.has(key) && typeof entry === 'string' && entry.trim() !== '') {
      return entry
    }
    const found = firstStringValueForKeys(entry, keys)
    if (found != null) {
      return found
    }
  }
  return undefined
}

const firstBlobLocation = (value: unknown): BlobLocation | undefined => {
  if (value == null || typeof value !== 'object') {
    return undefined
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstBlobLocation(item)
      if (found != null) {
        return found
      }
    }
    return undefined
  }

  const record = value as Record<string, unknown>
  if (
    record.type === 'supabase' &&
    typeof record.bucket === 'string' &&
    typeof record.path === 'string'
  ) {
    return {
      type: 'supabase',
      bucket: record.bucket,
      path: record.path,
    }
  }
  if (
    record.type === 'signedSupabase' &&
    typeof record.signedUrl === 'string'
  ) {
    return {
      type: 'signedSupabase',
      signedUrl: record.signedUrl,
    }
  }
  if (record.type === 'asset' && typeof record.assetId === 'string') {
    return {
      type: 'asset',
      assetId: record.assetId,
    }
  }

  for (const entry of Object.values(record)) {
    const found = firstBlobLocation(entry)
    if (found != null) {
      return found
    }
  }
  return undefined
}

const imageSourceFromCompletedJob = (
  job: Job,
): ProductionAnalyzeSourceInput => {
  if (job.resourceId != null && job.resourceId.trim() !== '') {
    return {imageAssetId: job.resourceId}
  }

  const resourceId = firstStringValueForKeys(
    job,
    new Set([
      'resourceId',
      'resource_id',
      'assetId',
      'asset_id',
      'imageAssetId',
    ]),
  )
  if (resourceId != null) {
    return {imageAssetId: resourceId}
  }

  const imageUrl = firstStringValueForKeys(
    job,
    new Set(['imageUrl', 'image_url', 'url', 'publicUrl', 'public_url']),
  )
  if (imageUrl != null) {
    return {imageUrl}
  }

  const blobLocation = firstBlobLocation(job)
  if (blobLocation != null) {
    return {imageBlobLocation: blobLocation}
  }

  throw new Error(
    'Preprocessing completed, but the image job did not include an image source for part splitting.',
  )
}

const errorToOutput = (error: unknown): Record<string, unknown> => {
  if (error instanceof CliExecutionError)
    return {
      message: error.message,
      exitCode: error.exitCode,
      operationId: error.operationId,
      runId: error.runId,
      execution: error.execution,
    }
  if (error instanceof AssetHubApiError) {
    return {
      name: error.name,
      message: isFeatureNotAvailableError(error)
        ? FEATURE_NOT_AVAILABLE_MESSAGE
        : error.message,
      status: error.status,
      code: error.code,
    }
  }
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
    }
  }
  return {message: String(error)}
}

export const commandParts = async (
  subcommand: string | undefined,
  ctx: CommandContext,
): Promise<void> => {
  if (subcommand === 'split') {
    if (
      getFlag(ctx.flags, 'order-id') != null &&
      sourceInputCount(ctx.flags) > 0
    ) {
      throw new Error('Pass either --order-id or one image source, not both.')
    }
    const result = await runPartSplit(ctx)
    const downloads = await maybeDownloadUrls(
      ctx.flags,
      recordedOutputs(result),
    )
    print({...result, ...(downloads ? {downloads} : {})})
    return
  }

  if (subcommand === 'compare') {
    if (getFlag(ctx.flags, 'order-id') != null) {
      throw new Error(
        'parts compare requires an image source. Use --file, --source-url, --source-id, --image-url, --file-ref-json, --stdin, --stdin-base64, --stdin-data-uri, --stdin-json, --source-json, --data-uri, or --clipboard.',
      )
    }

    const preprocessPrompt = getFlag(ctx.flags, 'preprocess-prompt')
    if (preprocessPrompt === 'true') {
      throw new Error('Missing required flag value: --preprocess-prompt <text>')
    }
    if (
      preprocessPrompt != null &&
      getFlagValues(ctx.flags, 'task-id').length > 0
    ) {
      throw new Error(
        'parts compare preprocessing creates a second order. Use --all-ready instead of --task-id.',
      )
    }
    if (preprocessPrompt != null && getFlag(ctx.flags, 'mission-id') != null) {
      throw new Error(
        'parts compare preprocessing creates a second order. Omit --mission-id and let the CLI infer it.',
      )
    }
    const preprocessModelId = getFlag(ctx.flags, 'preprocess-model-id')
    if (preprocessModelId === 'true') {
      throw new Error('Missing required flag value: --preprocess-model-id <id>')
    }

    const compareSession = await productionSession(ctx, 'production.analyze')
    const compareOperationId =
      getFlag(ctx.flags, 'operation-id') ?? randomUUID()
    const inputSource = productionAnalyzeSourceFromSource(
      await requireSource({
        flags: ctx.flags,
        client: ctx.client,
        fileMediaType: 'image',
        preferUploadId: true,
      }),
    )
    const durableInput = productionAnalyzeSourceFromSource(
      (await recordedSource(
        ctx,
        sourceFromProductionAnalyzeSource(inputSource),
      ))!,
    )
    const direct = await runPartSplit(ctx, durableInput, compareOperationId)
    let preprocessed: Record<string, unknown> | null = null

    if (preprocessPrompt != null && preprocessPrompt !== 'true') {
      const preprocessOperationId = await childOperationId(
        compareOperationId,
        'preprocess',
      )
      try {
        const queued = await executeRecorded(
          compareSession,
          'image.generate',
          {
            source: sourceFromProductionAnalyzeSource(durableInput),
            prompt: preprocessPrompt,
            ...(preprocessModelId ? {modelId: preprocessModelId} : {}),
            batchSize: 1,
            negativePrompt: getFlag(ctx.flags, 'preprocess-negative-prompt'),
            seed:
              getFlag(ctx.flags, 'preprocess-seed') == null
                ? undefined
                : parsePositiveIntegerFlag(ctx.flags, 'preprocess-seed', 1),
          },
          {
            ...executionOptions(ctx.flags),
            operationId: preprocessOperationId,
          },
        )
        const completed = await waitForExecution(
          ctx.client,
          queued.execution.runId,
          watchOptions(ctx.flags),
        )
        const jobId = completed.jobIds[0]
        if (!jobId)
          throw new CliExecutionError(
            'Preprocessing omitted its job',
            3,
            undefined,
            completed,
          )
        const job = await ctx.client.v2.pollJob(jobId, {
          intervalMs: parsePositiveIntegerFlag(ctx.flags, 'interval-ms', 5000),
          timeoutMs: parsePositiveIntegerFlag(ctx.flags, 'timeout-ms', 900000),
          onPoll: current => {
            stderr.write(
              `[poll] preprocess job=${current.id} status=${current.status}\n`,
            )
          },
        })
        if (job.status !== 'completed') {
          throw new Error(
            `Preprocessing failed: job=${job.id} status=${job.status}`,
          )
        }
        const generatedSource = imageSourceFromCompletedJob(job)
        preprocessed = {
          ok: true,
          image: {
            queued,
            job,
            source: generatedSource,
          },
          split: await runPartSplit(
            ctx,
            generatedSource,
            await childOperationId(compareOperationId, 'preprocessed-split'),
          ),
        }
      } catch (error) {
        const failure =
          error instanceof CliExecutionError ||
          activeExecution.operationId !== preprocessOperationId
            ? error
            : new CliExecutionError(
                error instanceof Error ? error.message : String(error),
                1,
                preprocessOperationId,
                activeExecution.execution,
                activeExecution.runId,
              )
        if (hasFlag(ctx.flags, 'fail-on-preprocess-error')) {
          throw failure
        }
        process.exitCode =
          failure instanceof CliExecutionError ? failure.exitCode : 1
        preprocessed = {
          ok: false,
          error: errorToOutput(failure),
        }
      }
    }

    const result = {direct, preprocessed}
    const downloads = await maybeDownloadUrls(
      ctx.flags,
      recordedOutputs(result),
    )
    print({...result, ...(downloads ? {downloads} : {})})
    return
  }

  throw new Error(
    'Unknown parts command. Use "parts split" or "parts compare".',
  )
}
