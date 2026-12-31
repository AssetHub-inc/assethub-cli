import {describe, expect, it, vi} from 'vitest'
import {createAssetHubClient} from '../src/index.js'

const ok = (data: unknown) =>
  new Response(JSON.stringify({success: true, data}), {
    headers: {'content-type': 'application/json'},
  })

const SWAP = '7e51d0a2-0000-4000-8000-000000000001'

describe('outfit swap API', () => {
  it('builds each request with the documented path, method, body and Idempotency-Key', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => ok({}))
    const client = createAssetHubClient({
      apiKey: 'test-key',
      baseUrl: 'https://api.test',
      fetch: fetchImpl,
    })
    const api = client.v2.outfitSwap

    await api.listCharacters()
    await api.listCharacters({cursor: '2026-11-20T08:11:02Z', exclude: 'b'})
    await api.start(
      {bodyGraphId: 'b', pictureUploadId: 'u', pictureName: 'look.png'},
      {idempotencyKey: 'op-1'},
    )
    await api.get(SWAP)
    await api.preview(SWAP, {person: 2})
    await api.go(SWAP, {maxCredits: 1350}, {idempotencyKey: 'op-2'})
    await api.cancel(SWAP)

    const calls = fetchImpl.mock.calls.map(([url, init]) => ({
      url: String(url),
      method: init?.method,
      body: init?.body == null ? undefined : JSON.parse(String(init.body)),
      key: new Headers(init?.headers).get('Idempotency-Key'),
    }))
    expect(calls).toEqual([
      {
        url: 'https://api.test/api/v2/outfit-swaps/characters',
        method: 'GET',
        body: undefined,
        key: null,
      },
      {
        url: 'https://api.test/api/v2/outfit-swaps/characters?cursor=2026-11-20T08%3A11%3A02Z&exclude=b',
        method: 'GET',
        body: undefined,
        key: null,
      },
      {
        url: 'https://api.test/api/v2/outfit-swaps',
        method: 'POST',
        body: {bodyGraphId: 'b', pictureUploadId: 'u', pictureName: 'look.png'},
        key: 'op-1',
      },
      {
        url: `https://api.test/api/v2/outfit-swaps/${SWAP}`,
        method: 'GET',
        body: undefined,
        key: null,
      },
      {
        url: `https://api.test/api/v2/outfit-swaps/${SWAP}/previews`,
        method: 'POST',
        body: {person: 2},
        key: null,
      },
      {
        url: `https://api.test/api/v2/outfit-swaps/${SWAP}/go`,
        method: 'POST',
        body: {maxCredits: 1350},
        key: 'op-2',
      },
      {
        url: `https://api.test/api/v2/outfit-swaps/${SWAP}/cancel`,
        method: 'POST',
        body: {},
        key: null,
      },
    ])
  })

  it('surfaces the server refusal code', async () => {
    const client = createAssetHubClient({
      apiKey: 'test-key',
      baseUrl: 'https://api.test',
      fetch: async () =>
        new Response(
          JSON.stringify({
            success: false,
            error: {
              code: 'OUTFIT_SWAP_NOT_AVAILABLE',
              message: 'Swap outfit is not available for this workspace.',
            },
          }),
          {status: 403, headers: {'content-type': 'application/json'}},
        ),
    })
    await expect(client.v2.outfitSwap.listCharacters()).rejects.toMatchObject({
      status: 403,
      code: 'OUTFIT_SWAP_NOT_AVAILABLE',
    })
  })
})
