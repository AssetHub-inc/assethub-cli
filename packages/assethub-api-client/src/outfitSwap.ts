/**
 * Swap outfit: dress a finished V5 character in an outfit from a picture or
 * from another finished character. Mirrors `/api/v2/outfit-swaps` in the
 * AssetHub OpenAPI document; the server owns the gate, membership, prices,
 * idempotency and every check.
 */

export type OutfitSwapCharacter = {
  /** The character run id: pass it as `bodyGraphId` or `outfitFromGraphId`. */
  id: string
  /** Short readable name, as the canvas shows it. */
  name: string
  /** The first 8 characters of `id`. */
  shortId: string
  label: string
  pieceCount: number
  /** YYYY-MM-DD */
  madeOn: string | null
  /** Short-lived signed picture. */
  thumbUrl: string | null
}

export type OutfitSwapCharacterPage = {
  characters: OutfitSwapCharacter[]
  nextCursor: string | null
}

export type OutfitSwapStartInput =
  | {bodyGraphId: string; pictureUploadId: string; pictureName?: string}
  | {bodyGraphId: string; outfitFromGraphId: string}

export type OutfitSwapStarted = {
  swapId: string
  kind: 'picture' | 'character'
  statusUrl: string
}

export type OutfitSwapStatus =
  | 'reading'
  | 'previewing'
  | 'needs_person'
  | 'ready'
  | 'making'
  | 'delivered'
  | 'needs_adjustment'
  | 'failed'
  | 'cancelled'
  | 'nothing_to_take'

export const OUTFIT_SWAP_TERMINAL_STATUSES: readonly OutfitSwapStatus[] = [
  'delivered',
  'needs_adjustment',
  'failed',
  'cancelled',
  'nothing_to_take',
]

export type OutfitSwapQuote = {
  credits: number
  baseCredits: number
  perPieceCredits: number
  rigCredits: number
  ceilingCredits: number
  pieceIds: string[]
  groups: number
}

export type OutfitSwap = {
  swapId: string
  kind: 'picture' | 'character'
  /** Unknown future values are possible: treat them like `making`. */
  status: OutfitSwapStatus | (string & {})
  terminal: boolean
  actions: ('go' | 'preview' | 'cancel')[]
  body: {label: string; hasRig: boolean; thumbUrl: string | null}
  outfitFrom: {label: string; pieceCount: number; thumbUrl: string | null} | null
  picture: {name: string} | null
  people: {n: number; label: string}[]
  pieces: {
    id: string
    label: string
    layer: string | null
    supported: boolean
    why: string | null
    groups: number
    suggested: boolean
    flagged: boolean
  }[]
  previews: {n: number; pieceIds: string[]; status: string; reason: string | null}[]
  quote: OutfitSwapQuote | null
  progress: {
    pieceId: string
    label: string
    drawing: string
    mesh: string
    fit: string
  }[]
  result: {
    outcome: string
    reason: string | null
    made: {id: string; label: string}[]
    leftOut: {id: string; label: string; reason: string}[]
    fit: {adopted: boolean; applied: boolean; flags: string[]} | null
    /** The saved character, `mesh_<id>`: download it like any mesh. */
    assetId: string | null
    thumbUrl: string | null
  } | null
  money: {heldCredits: number; spentCredits: number}
  elapsedMs: number | null
  errors: {code: string; message: string | null; pieceId: string | null}[]
}

export type OutfitSwapPreviewInput = {pieceIds?: string[]; person?: number}

export type OutfitSwapPreviewStarted = {
  swapId: string
  n: number
  statusUrl: string
}

export type OutfitSwapGoInput = {
  pieceIds?: string[]
  /** A ready preview number, or null for the picture itself. Omit for the matching ready preview. */
  preview?: number | null
  /** Refuse when the hold would be larger. */
  maxCredits?: number
}

export type OutfitSwapGoResult = {
  swapId: string
  heldCredits: number
  alreadyStarted: boolean
  pieceIds: string[]
  preview: number | null
  statusUrl: string
}

export type OutfitSwapCancelResult = {
  swapId: string
  cancelled: boolean
  alreadyCancelled: boolean
}

type Request = <T>(
  version: 'v2',
  path: string,
  init?: RequestInit,
) => Promise<{data: T}>

const swapPath = (swapId: string, rest = '') =>
  `/outfit-swaps/${encodeURIComponent(swapId)}${rest}`

export const createOutfitSwapApi = (request: Request) => ({
  /** The workspace's finished characters that can wear or give an outfit, newest first. */
  listCharacters: async (
    options: {cursor?: string; exclude?: string} = {},
  ): Promise<OutfitSwapCharacterPage> => {
    const query = new URLSearchParams()
    if (options.cursor) query.set('cursor', options.cursor)
    if (options.exclude) query.set('exclude', options.exclude)
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    return (
      await request<OutfitSwapCharacterPage>(
        'v2',
        `/outfit-swaps/characters${suffix}`,
        {method: 'GET'},
      )
    ).data
  },

  /** Starts a swap. Reuse `idempotencyKey` to retry the same start safely. */
  start: async (
    input: OutfitSwapStartInput,
    options: {idempotencyKey: string},
  ): Promise<OutfitSwapStarted> =>
    (
      await request<OutfitSwapStarted>('v2', '/outfit-swaps', {
        method: 'POST',
        headers: {'Idempotency-Key': options.idempotencyKey},
        body: JSON.stringify(input),
      })
    ).data,

  get: async (swapId: string): Promise<OutfitSwap> =>
    (await request<OutfitSwap>('v2', swapPath(swapId), {method: 'GET'})).data,

  /** Free: draws another try-on check. */
  preview: async (
    swapId: string,
    input: OutfitSwapPreviewInput = {},
  ): Promise<OutfitSwapPreviewStarted> =>
    (
      await request<OutfitSwapPreviewStarted>(
        'v2',
        swapPath(swapId, '/previews'),
        {method: 'POST', body: JSON.stringify(input)},
      )
    ).data,

  /** The paid step: holds the quoted credits and makes the pieces. */
  go: async (
    swapId: string,
    input: OutfitSwapGoInput,
    options: {idempotencyKey: string},
  ): Promise<OutfitSwapGoResult> =>
    (
      await request<OutfitSwapGoResult>('v2', swapPath(swapId, '/go'), {
        method: 'POST',
        headers: {'Idempotency-Key': options.idempotencyKey},
        body: JSON.stringify(input),
      })
    ).data,

  cancel: async (swapId: string): Promise<OutfitSwapCancelResult> =>
    (
      await request<OutfitSwapCancelResult>(
        'v2',
        swapPath(swapId, '/cancel'),
        {method: 'POST', body: '{}'},
      )
    ).data,
})

export type OutfitSwapApi = ReturnType<typeof createOutfitSwapApi>
