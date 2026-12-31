import {
  OUTFIT_SWAP_TERMINAL_STATUSES,
  type OutfitSwap,
  type OutfitSwapCharacter,
} from '@assethub/api-client'
import {stat} from 'node:fs/promises'
import {basename, extname} from 'node:path'
import {stderr, stdout} from 'node:process'
import {
  getFlag,
  hasFlag,
  operationIdFlag,
  parsePositiveIntegerFlag,
  print,
} from '../cli/args.js'
import {readBlob} from '../cli/blob.js'
import {maybeDownloadUrls} from '../cli/downloads.js'
import {
  CharacterLookupError,
  characterTable,
  formatCredits,
  isUuid,
  plural,
  progressLines,
  resolveCharacters,
  resultLines,
  swapSummary,
} from '../cli/outfitSwapText.js'
import type {CommandContext} from '../cli/types.js'
import {CliExecutionError} from '../execution.js'

/**
 * `assethub outfit-swap`: dress a finished V5 character in an outfit from a
 * picture or from another finished character. Every check, price and gate is
 * the server's; this file picks characters by name, uploads the picture,
 * prints plain words and waits.
 *
 * Output: a person at a terminal gets plain lines on stdout. With `--json`, or
 * when stdout is not a terminal (a coding agent, a pipe), stdout is one JSON
 * object and the plain lines go to stderr.
 */

export type OutfitSwapDeps = {
  sleep: (ms: number) => Promise<void>
  /** Whether stdout is a person's terminal. */
  interactive: boolean
}

const defaultDeps = (): OutfitSwapDeps => ({
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  interactive: Boolean(stdout.isTTY),
})

const PICTURE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}
const PICTURE_MAX_BYTES = 22 * 1024 * 1024
const CONFIRM_EXIT = 2

const USAGE =
  'Use "outfit-swap characters", "outfit-swap start", "outfit-swap status", "outfit-swap preview", "outfit-swap go" or "outfit-swap cancel".'

type Out = {
  /** Plain words for the person. */
  say: (lines: string | string[]) => void
  /** The command's answer: JSON for agents, nothing more for a person. */
  done: (value: unknown) => void
}

const output = (ctx: CommandContext, deps: OutfitSwapDeps): Out => {
  const json = hasFlag(ctx.flags, 'json') || !deps.interactive
  const write = (stream: NodeJS.WriteStream, lines: string | string[]) => {
    const text = Array.isArray(lines) ? lines : [lines]
    if (text.length > 0) stream.write(`${text.join('\n')}\n`)
  }
  return {
    say: lines => write(json ? stderr : stdout, lines),
    done: value => {
      if (json) print(value)
    },
  }
}

/** A boolean flag right before a positional swallows it (`--yes <id>`): take it back. */
const swapIdArg = (positionals: string[], ctx: CommandContext): string => {
  const given =
    positionals[2] ??
    ['yes', 'watch', 'json'].map(name => getFlag(ctx.flags, name)).find(
      value => value != null && isUuid(value),
    )
  if (given == null || !isUuid(given))
    throw new Error(
      'Give the swap id (the full id the start printed), e.g. "assethub outfit-swap status 7e51d0a2-…".',
    )
  return given.trim().toLowerCase()
}

const pieceIdsFlag = (ctx: CommandContext): string[] | undefined => {
  const raw = getFlag(ctx.flags, 'pieces')
  if (raw == null) return undefined
  const ids = raw
    .split(',')
    .map(id => id.trim())
    .filter(Boolean)
  if (ids.length === 0) throw new Error('--pieces needs piece ids, e.g. --pieces jacket,jeans')
  return ids
}

const isTerminal = (swap: OutfitSwap) =>
  swap.terminal || OUTFIT_SWAP_TERMINAL_STATUSES.includes(swap.status as never)

/** Statuses where the swap waits for the person (go, or a person to pick). */
const WAITING_ON_YOU = ['ready', 'needs_person']

/**
 * Polls the swap until `stop` says so, printing progress lines as they change.
 * Times out with exit 3: the swap keeps running on the server.
 */
const watch = async (
  ctx: CommandContext,
  deps: OutfitSwapDeps,
  out: Out,
  swapId: string,
  stop: (swap: OutfitSwap) => boolean,
): Promise<OutfitSwap> => {
  const intervalMs =
    parsePositiveIntegerFlag(ctx.flags, 'interval-s', 10) * 1000
  const timeoutMs =
    parsePositiveIntegerFlag(ctx.flags, 'timeout-min', 90) * 60_000
  let waited = 0
  let before: OutfitSwap | null = null
  for (;;) {
    const swap = await ctx.client.v2.outfitSwap.get(swapId)
    out.say(progressLines(before, swap))
    before = swap
    if (stop(swap)) return swap
    if (waited >= timeoutMs)
      throw new CliExecutionError(
        `Stopped watching after ${Math.round(waited / 60_000)} min; the swap keeps running. Check it with "assethub outfit-swap status ${swapId} --watch".`,
        3,
      )
    await deps.sleep(intervalMs)
    waited += intervalMs
  }
}

/** Exit code of a finished swap: 1 when nothing usable came out. */
const exitFor = (swap: OutfitSwap) => {
  if (['failed', 'cancelled', 'nothing_to_take'].includes(swap.status))
    process.exitCode = 1
}

const downloadResult = async (ctx: CommandContext, swap: OutfitSwap) => {
  const assetId = swap.result?.assetId
  if (assetId == null || getFlag(ctx.flags, 'out-dir') == null) return undefined
  const asset = await ctx.client.v2.getAsset(assetId)
  return maybeDownloadUrls({...ctx.flags, download: true}, asset)
}

/* ---------------------------------------------------------- characters */

const commandCharacters = async (ctx: CommandContext, out: Out) => {
  const all = hasFlag(ctx.flags, 'all')
  const characters: OutfitSwapCharacter[] = []
  let cursor = getFlag(ctx.flags, 'cursor')
  let nextCursor: string | null = null
  for (let page = 0; page < (all ? 20 : 1); page += 1) {
    const result = await ctx.client.v2.outfitSwap.listCharacters({
      ...(cursor ? {cursor} : {}),
      ...(getFlag(ctx.flags, 'exclude') ? {exclude: getFlag(ctx.flags, 'exclude')} : {}),
    })
    for (const item of result.characters)
      if (!characters.some(known => known.id === item.id)) characters.push(item)
    nextCursor = result.nextCursor
    if (nextCursor == null || nextCursor === cursor) break
    cursor = nextCursor
  }
  if (characters.length === 0 && nextCursor == null)
    out.say('No finished characters with an outfit yet. Make one with a V5 production run first.')
  else if (characters.length > 0) out.say(characterTable(characters))
  if (nextCursor != null)
    out.say(
      `More: assethub outfit-swap characters --cursor ${nextCursor}${characters.length === 0 ? '   (this page had none ready; older ones may follow)' : ''}`,
    )
  out.done({characters, nextCursor})
}

/* --------------------------------------------------------------- start */

const uploadPicture = async (ctx: CommandContext, out: Out, path: string) => {
  const type = PICTURE_TYPES[extname(path).toLowerCase()]
  if (type == null) throw new Error('Use a PNG, JPG or WebP image for --picture.')
  const size = (await stat(path)).size
  if (size > PICTURE_MAX_BYTES) throw new Error('Use an image up to 22 MB for --picture.')
  out.say(`Uploading ${basename(path)}…`)
  const uploaded = await ctx.client.v2.uploadLargeFile({
    file: await readBlob(path, type),
    fileName: basename(path),
    mediaType: 'image',
  })
  return uploaded.uploadId
}

const commandStart = async (
  ctx: CommandContext,
  deps: OutfitSwapDeps,
  out: Out,
) => {
  const body = getFlag(ctx.flags, 'body')
  const picture = getFlag(ctx.flags, 'picture')
  const outfitFrom = getFlag(ctx.flags, 'outfit-from')
  if (body == null)
    throw new Error('Name the character to dress with --body <name, short id or id>.')
  if ((picture == null) === (outfitFrom == null))
    throw new Error('Give exactly one outfit source: --picture <file> or --outfit-from <character>.')
  const operationId = operationIdFlag(ctx.flags)
  let matches
  try {
    matches = await resolveCharacters(
      [
        {flag: 'body', value: body},
        ...(outfitFrom == null ? [] : [{flag: 'outfit-from', value: outfitFrom}]),
      ],
      cursor => ctx.client.v2.outfitSwap.listCharacters(cursor ? {cursor} : {}),
    )
  } catch (error) {
    if (error instanceof CharacterLookupError) {
      out.say(error.message)
      out.done({
        error: {code: 'CHARACTER_NOT_RESOLVED', message: error.message},
        matches: error.matches,
      })
      process.exitCode = CONFIRM_EXIT
      return
    }
    throw error
  }
  const [bodyMatch, sourceMatch] = matches as [
    (typeof matches)[number],
    (typeof matches)[number] | undefined,
  ]
  const nameOf = (match: (typeof matches)[number]) =>
    match.character == null
      ? match.id.slice(0, 8)
      : `${match.character.name} (${match.character.shortId})`

  if (sourceMatch != null) {
    if (sourceMatch.id === bodyMatch.id)
      throw new Error('The outfit must come from another character than --body.')
    const plan = {
      body: {id: bodyMatch.id, name: bodyMatch.character?.name ?? null},
      outfitFrom: {
        id: sourceMatch.id,
        name: sourceMatch.character?.name ?? null,
        pieceCount: sourceMatch.character?.pieceCount ?? null,
      },
    }
    if (!hasFlag(ctx.flags, 'yes')) {
      out.say([
        `This puts the outfit of ${nameOf(sourceMatch)}${sourceMatch.character ? `, ${plural(sourceMatch.character.pieceCount, 'piece')},` : ''} on ${nameOf(bodyMatch)}. It starts right away.`,
        'No credits are held up front. A character that has no rig yet gets one, 50 credits each.',
        'Run the same command with --yes to start.',
      ])
      out.done({
        confirmationRequired: true,
        plan,
        operationId,
        next: 'Run again with --yes once the person agreed.',
      })
      process.exitCode = CONFIRM_EXIT
      return
    }
    const started = await ctx.client.v2.outfitSwap.start(
      {bodyGraphId: bodyMatch.id, outfitFromGraphId: sourceMatch.id},
      {idempotencyKey: operationId},
    )
    out.say(
      `Started swap ${started.swapId} (body: ${nameOf(bodyMatch)}, outfit from: ${nameOf(sourceMatch)}).`,
    )
    if (!hasFlag(ctx.flags, 'watch')) {
      out.say(`Watch: assethub outfit-swap status ${started.swapId} --watch`)
      out.done({...started, operationId, plan})
      return
    }
    const swap = await watch(ctx, deps, out, started.swapId, isTerminal)
    out.say(resultLines(swap))
    const downloads = await downloadResult(ctx, swap)
    exitFor(swap)
    out.done({...started, operationId, swap, ...(downloads ? {downloads} : {})})
    return
  }

  const pictureUploadId = await uploadPicture(ctx, out, picture!)
  const started = await ctx.client.v2.outfitSwap.start(
    {
      bodyGraphId: bodyMatch.id,
      pictureUploadId,
      pictureName: basename(picture!),
    },
    {idempotencyKey: operationId},
  )
  out.say(`Started swap ${started.swapId} (body: ${nameOf(bodyMatch)}). Nothing is charged until go.`)
  if (hasFlag(ctx.flags, 'no-wait')) {
    out.say(`Watch: assethub outfit-swap status ${started.swapId} --watch`)
    out.done({...started, operationId})
    return
  }
  const swap = await watch(
    ctx,
    deps,
    out,
    started.swapId,
    swap => isTerminal(swap) || WAITING_ON_YOU.includes(swap.status),
  )
  out.say(['', ...swapSummary(swap)])
  exitFor(swap)
  out.done({...started, operationId, swap})
}

/* ------------------------------------------------------- status / preview */

const commandStatus = async (
  ctx: CommandContext,
  deps: OutfitSwapDeps,
  out: Out,
  swapId: string,
) => {
  if (!hasFlag(ctx.flags, 'watch')) {
    const swap = await ctx.client.v2.outfitSwap.get(swapId)
    out.say(swapSummary(swap))
    out.done(swap)
    return
  }
  const swap = await watch(
    ctx,
    deps,
    out,
    swapId,
    swap => isTerminal(swap) || WAITING_ON_YOU.includes(swap.status),
  )
  out.say(['', ...swapSummary(swap)])
  const downloads = await downloadResult(ctx, swap)
  exitFor(swap)
  out.done(downloads ? {...swap, downloads} : swap)
}

const commandPreview = async (
  ctx: CommandContext,
  deps: OutfitSwapDeps,
  out: Out,
  swapId: string,
) => {
  const pieceIds = pieceIdsFlag(ctx)
  const person = getFlag(ctx.flags, 'person')
  const asked = await ctx.client.v2.outfitSwap.preview(swapId, {
    ...(pieceIds ? {pieceIds} : {}),
    ...(person == null
      ? {}
      : {person: parsePositiveIntegerFlag(ctx.flags, 'person', 1)}),
  })
  out.say(`Drawing try-on check ${asked.n} (free)…`)
  if (hasFlag(ctx.flags, 'no-wait')) {
    out.done(asked)
    return
  }
  const swap = await watch(
    ctx,
    deps,
    out,
    swapId,
    swap =>
      isTerminal(swap) ||
      swap.previews.some(
        preview => preview.n === asked.n && preview.status !== 'drawing',
      ),
  )
  out.say(['', ...swapSummary(swap)])
  out.done({...asked, swap})
}

/* ------------------------------------------------------------------ go */

const commandGo = async (
  ctx: CommandContext,
  deps: OutfitSwapDeps,
  out: Out,
  swapId: string,
) => {
  const pieceIds = pieceIdsFlag(ctx)
  const previewFlag = getFlag(ctx.flags, 'preview')
  const preview =
    previewFlag == null
      ? undefined
      : previewFlag === 'none'
        ? null
        : parsePositiveIntegerFlag(ctx.flags, 'preview', 1)
  const maxFlag = getFlag(ctx.flags, 'max-credits')
  const operationId = operationIdFlag(ctx.flags)
  if (!hasFlag(ctx.flags, 'yes')) {
    const swap = await ctx.client.v2.outfitSwap.get(swapId)
    out.say(swapSummary(swap))
    if (swap.status === 'ready')
      out.say(
        `Nothing was held yet. Run "assethub outfit-swap go ${swapId}${pieceIds ? ` --pieces ${pieceIds.join(',')}` : ''} --yes" once you agree.`,
      )
    out.done({
      confirmationRequired: swap.status === 'ready',
      swap,
      operationId,
    })
    if (swap.status === 'ready') process.exitCode = CONFIRM_EXIT
    return
  }
  const went = await ctx.client.v2.outfitSwap.go(
    swapId,
    {
      ...(pieceIds ? {pieceIds} : {}),
      ...(preview === undefined ? {} : {preview}),
      ...(maxFlag == null
        ? {}
        : {maxCredits: parsePositiveIntegerFlag(ctx.flags, 'max-credits', 0)}),
    },
    {idempotencyKey: operationId},
  )
  out.say(
    went.alreadyStarted
      ? `Already making (${formatCredits(went.heldCredits)} credits held).`
      : `Held ${formatCredits(went.heldCredits)} credits. Making ${plural(went.pieceIds.length, 'piece')}…`,
  )
  if (hasFlag(ctx.flags, 'no-wait')) {
    out.say(`Watch: assethub outfit-swap status ${swapId} --watch`)
    out.done({...went, operationId})
    return
  }
  const swap = await watch(ctx, deps, out, swapId, isTerminal)
  out.say(['', ...resultLines(swap)])
  const downloads = await downloadResult(ctx, swap)
  exitFor(swap)
  out.done({...went, operationId, swap, ...(downloads ? {downloads} : {})})
}

/* -------------------------------------------------------------- cancel */

const commandCancel = async (out: Out, ctx: CommandContext, swapId: string) => {
  const result = await ctx.client.v2.outfitSwap.cancel(swapId)
  out.say(
    result.alreadyCancelled
      ? 'This swap was already cancelled.'
      : result.cancelled
        ? 'Cancelled. You pay only for the steps that ran.'
        : 'Nothing to cancel: the swap has not started yet or has already finished.',
  )
  out.done(result)
}

export const commandOutfitSwap = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
  deps: OutfitSwapDeps = defaultDeps(),
): Promise<void> => {
  const out = output(ctx, deps)
  switch (subcommand) {
    case 'characters':
      return commandCharacters(ctx, out)
    case 'start':
      return commandStart(ctx, deps, out)
    case 'status':
      return commandStatus(ctx, deps, out, swapIdArg(positionals, ctx))
    case 'preview':
      return commandPreview(ctx, deps, out, swapIdArg(positionals, ctx))
    case 'go':
      return commandGo(ctx, deps, out, swapIdArg(positionals, ctx))
    case 'cancel':
      return commandCancel(out, ctx, swapIdArg(positionals, ctx))
    default:
      throw new Error(`Unknown outfit-swap command. ${USAGE}`)
  }
}
