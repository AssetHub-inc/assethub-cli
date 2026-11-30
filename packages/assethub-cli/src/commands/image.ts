import {executeRecorded, openExecutionSession} from '../execution.js'
import type {ImageGenerationRequest, Source} from '@assethub/api-client'
import {
  getFlag,
  getFlagValues,
  parsePositiveIntegerFlag,
  readJsonArgument,
  requireFlag,
} from '../cli/args.js'
import {
  executionOptions,
  printRecorded,
  selectedCanvasId,
  stateOptions,
} from '../cli/productionWatch.js'
import {graphSourceInput, recordedSource, resolveSource} from '../cli/source.js'
import type {CommandContext} from '../cli/types.js'

export const commandImage = async (
  subcommand: string | undefined,
  ctx: CommandContext,
): Promise<void> => {
  if (subcommand !== 'generate')
    throw new Error('Unknown image command. Use "image generate".')
  if (
    getFlag(ctx.flags, 'api-version') &&
    getFlag(ctx.flags, 'api-version') !== 'v2'
  )
    throw new Error('Canvas generation requires --api-version v2')
  const inputJson = getFlag(ctx.flags, 'input-json')
  const selectedImageModelId = getFlag(ctx.flags, 'model-id')
  const input = inputJson
    ? await readJsonArgument(inputJson, '--input-json')
    : {
        prompt: requireFlag(ctx.flags, 'prompt'),
        ...(selectedImageModelId ? {modelId: selectedImageModelId} : {}),
        batchSize: parsePositiveIntegerFlag(ctx.flags, 'batch-size', 1),
        negativePrompt: getFlag(ctx.flags, 'negative-prompt'),
        seed:
          getFlag(ctx.flags, 'seed') == null
            ? undefined
            : parsePositiveIntegerFlag(ctx.flags, 'seed', 1),
        steps:
          getFlag(ctx.flags, 'steps') == null
            ? undefined
            : parsePositiveIntegerFlag(ctx.flags, 'steps', 1),
        cfgScale:
          getFlag(ctx.flags, 'cfg-scale') == null
            ? undefined
            : Number(getFlag(ctx.flags, 'cfg-scale')),
      }
  if (typeof input.prompt !== 'string' || !input.prompt.trim())
    throw new Error('Image prompt is required')
  const contextCanvas =
    getFlag(ctx.flags, 'context') == null
      ? undefined
      : parsePositiveIntegerFlag(ctx.flags, 'context', 1)
  const explicitCanvas = selectedCanvasId(ctx.flags)
  if (
    contextCanvas != null &&
    explicitCanvas != null &&
    contextCanvas !== explicitCanvas
  )
    throw new Error('--context must match --canvas')
  const session = await openExecutionSession({
    ...stateOptions(ctx),
    canvasId: explicitCanvas ?? contextCanvas,
    operation: 'image.generate',
  })
  if (contextCanvas != null) {
    const saved = await ctx.client.v2.getCanvasContext(contextCanvas)
    input.projectContext = {
      canvasId: contextCanvas,
      version:
        getFlag(ctx.flags, 'context-version') == null
          ? saved.projectContext.version
          : parsePositiveIntegerFlag(ctx.flags, 'context-version', 1),
      ...(getFlagValues(ctx.flags, 'context-source').length
        ? {sourceKeys: getFlagValues(ctx.flags, 'context-source')}
        : {}),
    }
  }
  const moodboardRevisionId = getFlag(ctx.flags, 'moodboard-revision')
  if (moodboardRevisionId) input.moodboardRevisionId = moodboardRevisionId
  const graphInput = await graphSourceInput(ctx, session.canvas.id)
  const source =
    graphInput?.source ??
    (await recordedSource(
      ctx,
      inputJson
        ? (input.source as Source | undefined)
        : await resolveSource({
            flags: ctx.flags,
            client: ctx.client,
            fileMediaType: 'image',
            preferUploadId: true,
          }),
    ))
  if (source) input.source = source
  if (Array.isArray(input.sources))
    input.sources = await Promise.all(
      input.sources.map(source => recordedSource(ctx, source as Source)),
    )
  await printRecorded(
    ctx,
    await executeRecorded(
      session,
      'image.generate',
      input as ImageGenerationRequest,
      {...executionOptions(ctx.flags), graphSource: graphInput?.graphSource},
    ),
  )
}
