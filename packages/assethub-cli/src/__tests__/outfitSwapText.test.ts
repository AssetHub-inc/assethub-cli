import type {OutfitSwap, OutfitSwapCharacter} from '@assethub/api-client'
import {describe, expect, it, vi} from 'vitest'
import {
  charactersMatching,
  progressLines,
  quoteLine,
  resolveCharacters,
} from '../cli/outfitSwapText.js'

const character = (id: string, name: string): OutfitSwapCharacter => ({
  id,
  name,
  shortId: id.slice(0, 8),
  label: `Run (${name})`,
  pieceCount: 3,
  madeOn: '2026-12-01',
  thumbUrl: null,
})

const A = character('3f9a1c2e-0000-4000-8000-000000000001', 'courier5')
const B = character('3f9a1c99-0000-4000-8000-000000000002', 'Knight')

describe('character lookup', () => {
  it('matches an id prefix of 6+ characters, else the exact name or title, any case', () => {
    expect(charactersMatching('3f9a1c2e', [A, B])).toEqual([A])
    expect(charactersMatching('3f9a1c', [A, B])).toEqual([A, B])
    expect(charactersMatching('3f9a', [A, B])).toEqual([])
    expect(charactersMatching('KNIGHT', [A, B])).toEqual([B])
    expect(charactersMatching('run (courier5)', [A, B])).toEqual([A])
    expect(charactersMatching('cour', [A, B])).toEqual([])
  })

  it('takes a full id as is without listing, and resolves names in one pass', async () => {
    const listPage = vi.fn(async (cursor?: string) =>
      cursor == null
        ? {characters: [A], nextCursor: 'c1'}
        : {characters: [B], nextCursor: null},
    )
    expect(
      await resolveCharacters([{flag: 'body', value: A.id.toUpperCase()}], listPage),
    ).toEqual([{character: null, id: A.id}])
    expect(listPage).not.toHaveBeenCalled()
    const both = await resolveCharacters(
      [
        {flag: 'body', value: 'courier5'},
        {flag: 'outfit-from', value: 'knight'},
      ],
      listPage,
    )
    expect(both.map(match => match.id)).toEqual([A.id, B.id])
    expect(listPage).toHaveBeenCalledTimes(2)
  })

  it('counts a character that comes back on the next page once', async () => {
    const listPage = vi.fn(async (cursor?: string) =>
      cursor == null
        ? {characters: [A], nextCursor: 'c1'}
        : {characters: [A, B], nextCursor: null},
    )
    const [match] = await resolveCharacters([{flag: 'body', value: 'courier5'}], listPage)
    expect(match?.id).toBe(A.id)
  })

  it('stops when the cursor does not move', async () => {
    const listPage = vi.fn(async () => ({characters: [A], nextCursor: 'same'}))
    const [match] = await resolveCharacters([{flag: 'body', value: 'courier5'}], listPage)
    expect(match?.id).toBe(A.id)
    expect(listPage).toHaveBeenCalledTimes(2)
  })

  it('stops reading pages at the limit', async () => {
    let n = 0
    const listPage = vi.fn(async () => ({characters: [], nextCursor: `more-${(n += 1)}`}))
    await expect(
      resolveCharacters([{flag: 'body', value: 'nobody'}], listPage, 3),
    ).rejects.toThrow(/No finished character matches --body "nobody"/)
    expect(listPage).toHaveBeenCalledTimes(3)
  })
})

describe('words', () => {
  it('says the hold, the rig and the ceiling', () => {
    expect(
      quoteLine({credits: 3000, baseCredits: 150, perPieceCredits: 300, rigCredits: 50, ceilingCredits: 3000, pieceIds: [], groups: 10}),
    ).toBe(
      'Making these holds 3,000 credits (150 + 10 × 300 + 50 body rig, capped at 3,000). You are charged only for the steps that run.',
    )
  })

  it('prints only what changed between two reads', () => {
    const read = (fit: string) =>
      ({
        kind: 'character',
        status: 'making',
        elapsedMs: 65_000,
        progress: [{pieceId: 'cape', label: 'Cape', drawing: 'done', mesh: 'done', fit}],
      }) as unknown as OutfitSwap
    expect(progressLines(null, read('working'))).toEqual([
      '[01:05] making',
      '[01:05] Cape: fit working',
    ])
    expect(progressLines(read('working'), read('working'))).toEqual([])
    expect(progressLines(read('working'), read('done'))).toEqual([
      '[01:05] Cape: fit done',
    ])
  })
})
