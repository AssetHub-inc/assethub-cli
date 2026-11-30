import {activeExecution} from '../execution.js'
import type {LanguageRequest, MoodboardInput, VisionRequest} from '@assethub/api-client'
import {createHash} from 'node:crypto'
import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, resolve} from 'node:path'
import {stderr} from 'node:process'
import {setTimeout as delay} from 'node:timers/promises'
import {
  getFlag,
  hasFlag,
  pageOptions,
  parsePositiveIntegerFlag,
  print,
  readJsonArgument,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import type {CommandContext} from '../cli/types.js'

export const commandLanguage = async (
  subcommand: string | undefined,
  ctx: CommandContext,
) => {
  if (subcommand !== 'text' && subcommand !== 'vision')
    throw new Error(
      'Use language text|vision --input-json @<file> --operation-id <uuid>',
    )
  const input = await readJsonArgument(
    requireFlag(ctx.flags, 'input-json'),
    '--input-json',
  )
  const operationId = requireFlag(ctx.flags, 'operation-id')
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      operationId,
    )
  )
    throw new Error(
      '--operation-id must be a UUID; reuse the same ID and input after an uncertain response',
    )
  activeExecution.operationId = operationId
  const result =
    subcommand === 'text'
      ? await ctx.client.v2.languageText(input as LanguageRequest, {
          idempotencyKey: operationId,
        })
      : await ctx.client.v2.languageVision(input as VisionRequest, {
          idempotencyKey: operationId,
        })
  const out = getFlag(ctx.flags, 'out')
  if (out) {
    await mkdir(dirname(resolve(out)), {recursive: true})
    await writeFile(resolve(out), JSON.stringify(result, null, 2) + '\n', {
      mode: 0o600,
    })
  }
  print(result)
}

export const commandMoodboard = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
) => {
  if (subcommand === 'list') {
    print(await ctx.client.v2.listMoodboards(pageOptions(ctx.flags)))
    return
  }
  if (subcommand === 'create' || subcommand === 'update') {
    const input = (await readJsonArgument(
      requireFlag(ctx.flags, 'input-json'),
      '--input-json',
    )) as MoodboardInput
    if (subcommand === 'update') {
      print(
        await ctx.client.v2.updateMoodboard(
          requirePositional(positionals, 2, 'board-id'),
          input,
        ),
      )
      return
    }
    const {ownerId} = await ctx.client.v2.getCapabilities()
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({baseUrl: ctx.client.baseUrl, ownerId, input}))
      .digest('hex')
    const clientOperationId =
      getFlag(ctx.flags, 'operation-id') ??
      `${fingerprint.slice(0, 8)}-${fingerprint.slice(8, 12)}-4${fingerprint.slice(13, 16)}-8${fingerprint.slice(17, 20)}-${fingerprint.slice(20, 32)}`
    activeExecution.operationId = clientOperationId
    print(await ctx.client.v2.createMoodboard({...input, clientOperationId}))
    return
  }
  const boardId = requirePositional(positionals, 2, 'board-id')
  if (subcommand === 'get') {
    print(await ctx.client.v2.getMoodboard(boardId))
    return
  }
  if (subcommand === 'archive') {
    print(await ctx.client.v2.archiveMoodboard(boardId))
    return
  }
  if (subcommand !== 'analyze')
    throw new Error('Use moodboard create|list|get|update|archive|analyze')
  const timeoutMs = parsePositiveIntegerFlag(ctx.flags, 'timeout-ms', 900000)
  const intervalMs = parsePositiveIntegerFlag(ctx.flags, 'interval-ms', 5000)
  const deadline = Date.now() + timeoutMs
  let revision = await ctx.client.v2.analyzeMoodboard(
    boardId,
    {revisionId: getFlag(ctx.flags, 'revision')},
    {signal: AbortSignal.timeout(timeoutMs)},
  )
  while (hasFlag(ctx.flags, 'wait') && revision.status === 'analyzing') {
    stderr.write(
      `[moodboard] ${boardId} revision=${revision.id} analyzing job=${revision.analysisJobId ?? 'pending'}\n`,
    )
    if (Date.now() >= deadline)
      throw new Error(
        `Moodboard analysis timeout; resume with moodboard get ${boardId}`,
      )
    await delay(Math.min(intervalMs, Math.max(1, deadline - Date.now())))
    if (Date.now() >= deadline)
      throw new Error(
        `Moodboard analysis timeout; resume with moodboard get ${boardId}`,
      )
    const board = await ctx.client.v2.getMoodboard(boardId, {
      signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
    })
    if (board.currentRevision?.id !== revision.id)
      throw new Error(
        'Moodboard revision changed while waiting; inspect the board before generating',
      )
    revision = board.currentRevision
  }
  print(revision)
  if (revision.status === 'failed') process.exitCode = 1
}
