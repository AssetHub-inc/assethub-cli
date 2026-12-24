import type {
  OutfitSwap,
  OutfitSwapCharacter,
  OutfitSwapCharacterPage,
  OutfitSwapQuote,
} from '@assethub/api-client'

/**
 * Swap outfit in plain words: the character picker, the swap summary, the
 * progress lines. Pure functions; the command decides where the lines go.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: string): boolean => UUID.test(value.trim())

/** How many pages of characters a name lookup reads before it gives up. */
export const CHARACTER_LOOKUP_PAGES = 6

export type CharacterQuery = {flag: string; value: string}

export type CharacterMatch = {
  /** null when the value was a full id (nothing to look up). */
  character: OutfitSwapCharacter | null
  id: string
}

/** Which characters a value names: an id prefix (6+ characters) or the exact name or title, any case. */
export const charactersMatching = (
  value: string,
  characters: readonly OutfitSwapCharacter[],
): OutfitSwapCharacter[] => {
  const wanted = value.trim().toLowerCase()
  if (wanted === '') return []
  const byId = characters.filter(
    item => wanted.length >= 6 && item.id.toLowerCase().startsWith(wanted),
  )
  if (byId.length > 0) return byId
  return characters.filter(
    item =>
      item.name.toLowerCase() === wanted || item.label.toLowerCase() === wanted,
  )
}

const characterLine = (item: OutfitSwapCharacter): string =>
  `  ${item.name}  ${item.shortId}  ${plural(item.pieceCount, 'piece')}${item.madeOn ? `  ${formatMadeOn(item.madeOn)}` : ''}`

export class CharacterLookupError extends Error {
  constructor(
    message: string,
    readonly matches: OutfitSwapCharacter[],
  ) {
    super(message)
  }
}

/**
 * Resolves `--body` / `--outfit-from` values to character ids. A full id is
 * taken as is (the server checks it). Anything else is looked up in the
 * character list, every query in one pass; no match or more than one match
 * stops with the candidates, never a guess.
 */
export const resolveCharacters = async (
  queries: readonly CharacterQuery[],
  listPage: (cursor?: string) => Promise<OutfitSwapCharacterPage>,
  maxPages = CHARACTER_LOOKUP_PAGES,
): Promise<CharacterMatch[]> => {
  const open = queries.filter(query => !isUuid(query.value))
  // Pages are cut at a timestamp, so a row can come back on the next page:
  // keep each character once.
  const seen = new Map<string, OutfitSwapCharacter>()
  let cursor: string | undefined
  for (let page = 0; open.length > 0 && page < maxPages; page += 1) {
    const result = await listPage(cursor)
    for (const item of result.characters)
      if (!seen.has(item.id)) seen.set(item.id, item)
    if (result.nextCursor == null || result.nextCursor === cursor) break
    cursor = result.nextCursor
  }
  return queries.map(query => {
    if (isUuid(query.value))
      return {character: null, id: query.value.trim().toLowerCase()}
    const found = charactersMatching(query.value, [...seen.values()])
    if (found.length === 1) return {character: found[0]!, id: found[0]!.id}
    if (found.length === 0)
      throw new CharacterLookupError(
        `No finished character matches --${query.flag} "${query.value}". Run "assethub outfit-swap characters" to see the list, then use a name, a short id or the full id.`,
        [],
      )
    throw new CharacterLookupError(
      `--${query.flag} "${query.value}" matches ${found.length} characters. Use the short id of the one you mean:\n${found.map(characterLine).join('\n')}`,
      found,
    )
  })
}

/* ------------------------------------------------------------ words */

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

/** "2026-11-19" -> "19 Nov 2026". */
export const formatMadeOn = (madeOn: string | null): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(madeOn ?? '')
  if (match == null) return ''
  const month = MONTHS[Number(match[2]) - 1]
  return month == null ? '' : `${Number(match[3])} ${month} ${match[1]}`
}

/** 12480 -> "12,480", the same on every machine. */
export const formatCredits = (credits: number): string =>
  Math.round(credits)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',')

export const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? '' : 's'}`

const pad = (text: string, width: number) =>
  text.length >= width ? text : text + ' '.repeat(width - text.length)

/** A left-aligned table with a header row. */
export const table = (rows: string[][]): string[] => {
  const widths = rows[0]!.map((_, column) =>
    Math.max(...rows.map(row => (row[column] ?? '').length)),
  )
  return rows.map(row =>
    row
      .map((cell, column) =>
        column === row.length - 1 ? cell : pad(cell, widths[column]!),
      )
      .join('  ')
      .trimEnd(),
  )
}

export const characterTable = (
  characters: readonly OutfitSwapCharacter[],
  startAt = 1,
): string[] =>
  table([
    ['#', 'NAME', 'ID', 'PIECES', 'MADE'],
    ...characters.map((item, index) => [
      String(startAt + index),
      item.name,
      item.shortId,
      String(item.pieceCount),
      formatMadeOn(item.madeOn),
    ]),
  ])

export const quoteLine = (quote: OutfitSwapQuote): string => {
  const parts = [
    `${formatCredits(quote.baseCredits)}`,
    `${quote.groups} × ${formatCredits(quote.perPieceCredits)}`,
    ...(quote.rigCredits > 0
      ? [`${formatCredits(quote.rigCredits)} body rig`]
      : []),
  ]
  const capped =
    quote.credits >= quote.ceilingCredits
      ? `, capped at ${formatCredits(quote.ceilingCredits)}`
      : ''
  return `Making these holds ${formatCredits(quote.credits)} credits (${parts.join(' + ')}${capped}). You are charged only for the steps that run.`
}

const STATUS_WORDS: Record<string, string> = {
  reading: 'reading the picture',
  previewing: 'drawing a try-on check',
  needs_person: 'waiting for you to pick a person',
  ready: 'ready to make',
  making: 'making',
  delivered: 'delivered',
  needs_adjustment: 'needs adjustment',
  failed: 'failed',
  cancelled: 'cancelled',
  nothing_to_take: 'no clothes found in the picture',
}

export const statusWords = (status: string): string =>
  STATUS_WORDS[status] ?? status.replace(/_/g, ' ')

const short = (id: string) => id.slice(0, 8)

const elapsed = (ms: number | null): string => {
  if (ms == null || ms < 0) return ''
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.floor((ms % 60_000) / 1000)
  return `[${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}] `
}

/** The command that downloads the result, for the person to copy. */
export const downloadCommand = (assetId: string): string =>
  `assethub mesh download ${assetId} --out-dir .`

/** The full summary of a swap: what it is, what was found, what it costs, what comes next. */
export const swapSummary = (swap: OutfitSwap): string[] => {
  const lines: string[] = []
  const from =
    swap.outfitFrom != null
      ? `outfit from ${swap.outfitFrom.label}`
      : swap.picture != null
        ? `outfit from ${swap.picture.name}`
        : 'outfit from a picture'
  lines.push(
    `Swap ${short(swap.swapId)} · ${statusWords(swap.status)} · body: ${swap.body.label} · ${from}`,
  )
  if (swap.status === 'needs_person' && swap.people.length > 1) {
    lines.push('There is more than one person in the picture:')
    for (const person of swap.people)
      lines.push(`  ${person.n}  ${person.label}`)
  }
  if (swap.pieces.length > 0 && swap.kind === 'picture' && !swap.terminal) {
    lines.push(
      ...table([
        ['PIECE', 'ID', 'MADE?'],
        ...swap.pieces.map(piece => [
          piece.label,
          piece.id,
          !piece.supported
            ? `no${piece.why ? `: ${piece.why}` : ': not made as clothing'}`
            : piece.suggested
              ? piece.groups > 1
                ? `yes (a pair counts as ${piece.groups})`
                : 'yes'
              : 'not by default',
        ]),
      ]).map(line => `  ${line}`),
    )
  }
  const failedPreview = [...swap.previews]
    .reverse()
    .find(preview => preview.status === 'failed')
  if (swap.status === 'ready' && failedPreview != null)
    lines.push(
      `The last try-on check did not pass${failedPreview.reason ? ` (${failedPreview.reason})` : ''}. You can ask another one or go on.`,
    )
  if (swap.quote != null) lines.push(quoteLine(swap.quote))
  if (swap.result != null) lines.push(...resultLines(swap))
  else if (swap.status === 'cancelled')
    lines.push(
      `Cancelled. ${swap.money.spentCredits > 0 ? `${formatCredits(swap.money.spentCredits)} credits were used by the steps that ran.` : 'Nothing was charged.'}`,
    )
  else if (swap.status === 'nothing_to_take')
    lines.push('No clothes were found in this picture. Try another picture.')
  for (const error of swap.errors)
    if (error.message) lines.push(`Note: ${error.message}`)
  const next = nextStep(swap)
  if (next != null) lines.push(next)
  return lines
}

export const resultLines = (swap: OutfitSwap): string[] => {
  const result = swap.result
  if (result == null) return []
  const lines: string[] = []
  const made = result.made.map(item => item.label)
  if (result.outcome === 'delivered')
    lines.push(
      `Delivered: ${swap.body.label} in the new outfit${made.length > 0 ? ` (${made.join(', ')})` : ''}.`,
    )
  else if (result.outcome === 'needs_adjustment')
    lines.push(
      `Needs adjustment: the result is saved, but ${result.fit?.flags.length ? `${plural(result.fit.flags.length, 'piece')} did not pass the fit check` : 'the fit did not pass every check'}. Look at it before you use it.${result.reason ? ` ${result.reason}` : ''}`,
    )
  else
    lines.push(`Failed: ${result.reason ?? 'the swap could not be made.'}`)
  for (const item of result.leftOut)
    lines.push(`  Left out: ${item.label} (${item.reason})`)
  if (swap.money.spentCredits > 0)
    lines.push(`Credits used: ${formatCredits(swap.money.spentCredits)}.`)
  if (result.assetId != null)
    lines.push(
      `Result: ${result.assetId}   Download: ${downloadCommand(result.assetId)}`,
    )
  return lines
}

export const nextStep = (swap: OutfitSwap): string | null => {
  const id = swap.swapId
  switch (swap.status) {
    case 'ready':
      return `Next: assethub outfit-swap go ${id} --yes   (or: assethub outfit-swap cancel ${id})`
    case 'needs_person':
      return `Next: assethub outfit-swap preview ${id} --person <number>`
    case 'reading':
    case 'previewing':
    case 'making':
      return `Watch: assethub outfit-swap status ${id} --watch`
    default:
      return null
  }
}

type StepRow = OutfitSwap['progress'][number]

const stepState = (row: StepRow, kind: OutfitSwap['kind']): string =>
  kind === 'character'
    ? `fit ${row.fit}`
    : `drawing ${row.drawing} · mesh ${row.mesh} · fit ${row.fit}`

/**
 * The progress lines a watch prints: one when the status changes, one per
 * piece whose steps changed. Pass the swap seen before (null at first).
 */
export const progressLines = (
  before: OutfitSwap | null,
  now: OutfitSwap,
): string[] => {
  const at = elapsed(now.elapsedMs)
  const lines: string[] = []
  if (before == null || before.status !== now.status)
    lines.push(`${at}${statusWords(now.status)}`)
  const was = new Map(
    (before?.progress ?? []).map(row => [row.pieceId, stepState(row, now.kind)]),
  )
  for (const row of now.progress) {
    const state = stepState(row, now.kind)
    if (was.get(row.pieceId) !== state) lines.push(`${at}${row.label}: ${state}`)
  }
  return lines
}
