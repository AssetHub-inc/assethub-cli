import {
  type ProductionBatchItem,
  type ProductionBatchItemResult,
  type ProductionBatchSource,
  productionBatchImageName,
  productionBatchLabels,
  readProductionBatch,
  runProductionBatch,
} from '../productionBatch.js'
import {batchReporter} from '../progressReport.js'
import {expandProductionBatch} from '@assethub/api-client'
import {randomUUID} from 'node:crypto'
import {readdir} from 'node:fs/promises'
import {extname, join, resolve} from 'node:path'
import {stderr} from 'node:process'
import {
  getFlag,
  getFlagValues,
  hasFlag,
  parsePositiveIntegerFlag,
  print,
} from '../cli/args.js'
import {maybeDownloadUrls} from '../cli/downloads.js'
import {partExtractorOptions} from '../cli/partExtractor.js'
import {
  defaultWaitMs,
  executionExitCode,
  executionOptions,
  productionSession,
  selectedCanvasId,
  stateOptions,
} from '../cli/productionWatch.js'
import {resolveProductionAnalyzeSource} from '../cli/source.js'
import type {CommandContext, Flags} from '../cli/types.js'
import {resolveProductionAnalyzeOptions} from './productionOptions.js'

const productionBatchImageExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp'])

const productionBatchUnsupportedSources = [
  'image-url',
  'url',
  'source-resource-id',
  'resource-id',
  'file-ref-json',
  'stdin',
  'stdin-base64',
  'stdin-data-uri',
  'stdin-json',
  'source-json',
  'data-uri',
  'clipboard',
  'upload-id',
]

/** Images in command order: --files-dir (by name), --file, --source-id, --source-url. */
const productionBatchSources = async (
  flags: Flags,
): Promise<ProductionBatchSource[]> => {
  const unsupported = productionBatchUnsupportedSources.find(name =>
    hasFlag(flags, name),
  )
  if (unsupported)
    throw new Error(
      `production batch does not take --${unsupported}; pass images with --file, --files-dir, --source-id or --source-url`,
    )
  const sources: ProductionBatchSource[] = []
  for (const dir of getFlagValues(flags, 'files-dir')) {
    const names = (await readdir(resolve(dir), {withFileTypes: true}))
      .filter(
        entry =>
          entry.isFile() &&
          productionBatchImageExtensions.has(extname(entry.name).toLowerCase()),
      )
      .map(entry => entry.name)
      .sort()
    if (names.length === 0)
      throw new Error(
        `--files-dir ${dir} has no .png, .jpg, .jpeg or .webp images`,
      )
    sources.push(
      ...names.map(name => ({
        flag: 'file' as const,
        value: resolve(dir, name),
      })),
    )
  }
  for (const flag of ['file', 'source-id', 'source-url'] as const)
    for (const value of getFlagValues(flags, flag))
      sources.push({flag, value: flag === 'file' ? resolve(value) : value})
  if (sources.length === 0)
    throw new Error(
      'production batch needs images: --file <path>... , --files-dir <dir>, --source-id <id>... or --source-url <url>...',
    )
  return sources
}

/**
 * One `production analyze` per image (× --repeat) with the same agent, on one
 * canvas. The batch is pinned locally before the first paid request, so
 * rerunning with its --operation-id resumes it and never starts an item twice.
 */
export const commandProductionBatch = async (ctx: CommandContext) => {
  const sources = await productionBatchSources(ctx.flags)
  const repeat = parsePositiveIntegerFlag(ctx.flags, 'repeat', 1)
  const entries = expandProductionBatch(sources, repeat)
  const labels = productionBatchLabels(sources)
  if (entries.length > 1 && !hasFlag(ctx.flags, 'yes'))
    throw new Error(
      `production batch would start ${entries.length} paid runs (${sources.length} image(s) × ${repeat}). Pass --yes to start them.`,
    )
  const {options, projectContext} = await resolveProductionAnalyzeOptions(ctx)
  const {agent, parentRunId} = executionOptions(ctx.flags)
  const operationId = getFlag(ctx.flags, 'operation-id') ?? randomUUID()
  const state = stateOptions(ctx)
  const saved = await readProductionBatch(state.stateDir, operationId)
  const requestedCanvasId =
    selectedCanvasId(ctx.flags) ?? projectContext?.canvasId
  if (
    saved &&
    requestedCanvasId != null &&
    requestedCanvasId !== saved.canvasId
  )
    throw new Error(
      `Batch ${operationId} runs on canvas ${saved.canvasId}; drop --canvas or pass that canvas`,
    )
  const session = await productionSession(
    ctx,
    'production.analyze',
    saved?.canvasId ?? requestedCanvasId,
  )
  const wait = hasFlag(ctx.flags, 'wait')
  const concurrency = parsePositiveIntegerFlag(ctx.flags, 'concurrency', 2)
  const report = batchReporter({
    write: text => stderr.write(text),
    operationId,
    agent:
      partExtractorOptions.find(
        option => option.apiValue === options.agentVersion,
      )?.publicName ?? String(options.agentVersion),
    canvasId: session.canvas.id,
    ...(wait ? {concurrency} : {}),
    images: entries.map(entry => ({
      key: entry.key,
      imageIndex: entry.index,
      repeat: entry.repeat,
      name: productionBatchImageName(sources[entry.index]!),
    })),
  })
  report.header()
  const printItem = (item: ProductionBatchItemResult) => report.item(item)
  // A status table every 5 minutes while waiting; runs take about an hour.
  const tableTimer = wait
    ? setInterval(() => report.table('still running'), 5 * 60_000)
    : undefined
  tableTimer?.unref()
  const result = await runProductionBatch(session, {
    operationId,
    request: {sources, repeat, options, agent, parentRunId},
    agent,
    parentRunId,
    buildItems: async () => {
      const resolved: Array<
        Awaited<ReturnType<typeof resolveProductionAnalyzeSource>>
      > = []
      for (const source of sources) {
        const flags = {...ctx.flags}
        for (const flag of ['file', 'files-dir', 'source-id', 'source-url'])
          delete flags[flag]
        resolved.push(
          await resolveProductionAnalyzeSource({
            ...ctx,
            flags: {...flags, [source.flag]: source.value},
          }),
        )
      }
      return entries.map((entry): ProductionBatchItem => {
        const label = labels[entry.index]!
        const name = `${options.name ? `${options.name} ` : ''}${label}${repeat > 1 ? ` #${entry.repeat}` : ''}`
        return {
          key: entry.key,
          label,
          imageIndex: entry.index,
          repeat: entry.repeat,
          attempt: 0,
          body: {...resolved[entry.index]!, ...options, name},
        }
      })
    },
    ...(wait
      ? {
          wait: {
            concurrency,
            intervalMs: parsePositiveIntegerFlag(
              ctx.flags,
              'interval-ms',
              5000,
            ),
            timeoutMs: parsePositiveIntegerFlag(
              ctx.flags,
              'timeout-ms',
              defaultWaitMs(ctx.flags) *
                Math.ceil(entries.length / concurrency),
            ),
            onProgress: printItem,
          },
        }
      : {}),
  })
  clearInterval(tableTimer)
  if (!wait) result.items.forEach(printItem)
  report.table(!wait ? 'started' : result.timedOut ? 'stopped waiting' : 'done')

  const downloads = []
  if (hasFlag(ctx.flags, 'download')) {
    const outDir = getFlag(ctx.flags, 'out-dir') ?? getFlag(ctx.flags, 'out')
    for (const item of result.items) {
      if (!item.execution?.outputs.length) continue
      const downloaded = await maybeDownloadUrls(
        {
          ...ctx.flags,
          'out-dir': join(outDir ?? '', item.label, `run-${item.repeat}`),
        },
        item.execution.outputs,
      )
      if (downloaded) downloads.push({key: item.key, ...downloaded})
    }
  }
  const count = (status: ProductionBatchItemResult['status']) =>
    result.items.filter(item => item.status === status).length
  print({
    batchOperationId: result.batchOperationId,
    canvasId: result.canvasId,
    agentVersion: options.agentVersion,
    items: result.items,
    counts: {
      dispatched: count('dispatched'),
      deferred: count('deferred'),
      pending: count('pending'),
      failed: count('failed'),
      finished: result.items.filter(
        item =>
          item.execution &&
          !['dispatched', 'deferred', 'failed', 'pending'].includes(
            item.status,
          ),
      ).length,
    },
    ...(result.timedOut ? {timedOut: true} : {}),
    ...(downloads.length ? {downloads} : {}),
  })
  process.exitCode = Math.max(
    0,
    ...result.items.map(item =>
      item.status === 'failed'
        ? 1
        : item.status === 'deferred' || item.status === 'pending'
          ? 3
          : wait && item.execution && item.status !== 'dispatched'
            ? executionExitCode(item.execution)
            : wait
              ? 3
              : 0,
    ),
  )
}
