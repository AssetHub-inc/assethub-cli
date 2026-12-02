import {execFile} from 'node:child_process'
import {createServer, type IncomingMessage} from 'node:http'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, describe, expect, test} from 'vitest'

/**
 * The built CLI against a fake AssetHub server: the full flow of both swap
 * kinds, as a person or a coding agent runs it. No real credits, no network.
 */

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(fn => fn()))
})

const BODY = '3f9a1c2e-0000-4000-8000-000000000001'
const HUNTRESS = 'a01b77d4-0000-4000-8000-000000000002'
const TWIN_A = '9c2e0b11-0000-4000-8000-000000000003'
const TWIN_B = '9d000000-0000-4000-8000-000000000004'
const SWAP = '7e51d0a2-0000-4000-8000-000000000005'
const UPLOAD = '66666666-6666-4666-8666-666666666666'

const character = (id: string, name: string, pieceCount: number, madeOn: string) => ({
  id,
  name,
  shortId: id.slice(0, 8),
  label: `V5.0.15 Detailed sample (${name})`,
  pieceCount,
  madeOn,
  thumbUrl: null,
})

const PIECES = [
  {id: 'jacket', label: 'Jacket', layer: 'outer', supported: true, why: null, groups: 1, suggested: true, flagged: false},
  {id: 'shoes', label: 'Sneakers', layer: 'feet', supported: true, why: null, groups: 2, suggested: true, flagged: false},
  {id: 'bag', label: 'Bag', layer: 'carried', supported: false, why: 'not made as clothing', groups: 1, suggested: false, flagged: false},
]

const swap = (status: string, extra: Record<string, unknown> = {}) => ({
  swapId: SWAP,
  kind: 'picture',
  status,
  terminal: ['delivered', 'needs_adjustment', 'failed', 'cancelled', 'nothing_to_take'].includes(status),
  actions: status === 'ready' ? ['go', 'preview', 'cancel'] : ['cancel'],
  body: {label: 'courier5', hasRig: true, thumbUrl: null},
  outfitFrom: null,
  picture: {name: 'look.png'},
  people: [],
  pieces: status === 'reading' ? [] : PIECES,
  previews: status === 'reading' ? [] : [{n: 1, pieceIds: ['jacket', 'shoes'], status: 'ready', reason: null}],
  quote:
    status === 'ready'
      ? {credits: 1050, baseCredits: 150, perPieceCredits: 300, rigCredits: 0, ceilingCredits: 3000, pieceIds: ['jacket', 'shoes'], groups: 3}
      : null,
  progress: [],
  result: null,
  money: {heldCredits: 0, spentCredits: 0},
  elapsedMs: 0,
  errors: [],
  ...extra,
})

type Call = {method: string; path: string; body: unknown; key: string | undefined}

const readBody = async (req: IncomingMessage) => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

/** A fake server whose swap moves one step on each read. */
const fakeServer = async (
  reads: Record<string, unknown>[],
  options: {gateOff?: boolean} = {},
) => {
  const calls: Call[] = []
  let readIndex = 0
  const server = createServer(async (req, res) => {
    const path = req.url ?? ''
    const raw = await readBody(req)
    const contentType = req.headers['content-type'] ?? ''
    calls.push({
      method: req.method ?? '',
      path,
      body: contentType.includes('json') && raw ? JSON.parse(raw) : undefined,
      key: req.headers['idempotency-key'] as string | undefined,
    })
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, {'content-type': 'application/json'})
      res.end(JSON.stringify(payload))
    }
    const ok = (data: unknown, status = 200) => send(status, {success: true, data})
    if (options.gateOff && path.startsWith('/api/v2/outfit-swaps'))
      return send(403, {
        success: false,
        error: {code: 'OUTFIT_SWAP_NOT_AVAILABLE', message: 'Swap outfit is not available for this workspace.'},
      })
    if (path.startsWith('/api/v2/outfit-swaps/characters'))
      return ok({
        characters: [
          character(BODY, 'courier5', 5, '2026-12-01'),
          character(HUNTRESS, 'huntress2', 4, '2026-11-28'),
          character(TWIN_A, 'Knight', 6, '2026-11-20'),
          character(TWIN_B, 'Knight', 6, '2026-11-19'),
        ],
        nextCursor: null,
      })
    if (path === '/api/v2/files/presign')
      return ok({
        uploadId: UPLOAD,
        uploadUrl: `http://127.0.0.1:${(server.address() as {port: number}).port}/storage/put`,
        uploadToken: 't',
        expiresAt: '2026-12-02T00:00:00Z',
        expiresIn: 7200,
        fileRef: {type: 'supabase', bucket: 'external_api_uploads', path: 'org/u/look.png'},
        mediaType: 'image',
        contentType: 'image/png',
        fileName: 'look.png',
        size: 8,
      })
    if (path === '/storage/put') return send(200, {Key: 'ok'})
    if (path === '/api/v2/files/complete')
      return ok({
        uploadId: UPLOAD,
        fileRef: {type: 'supabase', bucket: 'external_api_uploads', path: 'org/u/look.png'},
        mediaType: 'image',
        contentType: 'image/png',
        fileName: 'look.png',
        size: 8,
        retentionExpiresAt: '2026-12-03T00:00:00Z',
      })
    if (path === '/api/v2/outfit-swaps' && req.method === 'POST')
      return ok(
        {
          swapId: SWAP,
          kind: (calls.at(-1)?.body as {outfitFromGraphId?: string})?.outfitFromGraphId ? 'character' : 'picture',
          statusUrl: `/api/v2/outfit-swaps/${SWAP}`,
        },
        202,
      )
    if (path === `/api/v2/outfit-swaps/${SWAP}` && req.method === 'GET') {
      const read = reads[Math.min(readIndex, reads.length - 1)]
      readIndex += 1
      return ok(read)
    }
    if (path === `/api/v2/outfit-swaps/${SWAP}/go`)
      return ok(
        {swapId: SWAP, heldCredits: 1050, alreadyStarted: false, pieceIds: ['jacket', 'shoes'], preview: 1, statusUrl: ''},
        202,
      )
    if (path === `/api/v2/outfit-swaps/${SWAP}/cancel`)
      return ok({swapId: SWAP, cancelled: true, alreadyCancelled: false})
    send(404, {success: false, error: {code: 'NOT_FOUND', message: `No such endpoint ${path}`}})
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => new Promise(resolve => server.close(resolve)))
  const port = (server.address() as {port: number}).port
  return {baseUrl: `http://127.0.0.1:${port}`, calls}
}

const run = async (baseUrl: string, args: string[]) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'assethub-outfit-swap-'))
  cleanup.push(() => rm(stateDir, {recursive: true, force: true}))
  return new Promise<{code: number; stdout: string; stderr: string}>(resolve => {
    execFile(
      process.execPath,
      [fileURLToPath(new URL('../../dist/index.js', import.meta.url)), ...args],
      {
        cwd: stateDir,
        env: {
          ...process.env,
          ASSETHUB_API_KEY: 'test-key',
          ASSETHUB_API_BASE_URL: baseUrl,
          ASSETHUB_CLI_STATE_DIR: stateDir,
          ASSETHUB_CLI_CONFIG: join(stateDir, 'auth.json'),
        },
      },
      (error, stdout, stderr) =>
        resolve({
          code: error == null ? 0 : Number((error as {code?: number}).code ?? 1),
          stdout,
          stderr,
        }),
    )
  })
}

const picture = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'assethub-outfit-picture-'))
  cleanup.push(() => rm(dir, {recursive: true, force: true}))
  const path = join(dir, 'look.png')
  await writeFile(path, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  return path
}

describe('assethub outfit-swap', () => {
  test('lists characters as a numbered table for people and JSON for agents', async () => {
    const {baseUrl} = await fakeServer([])
    const result = await run(baseUrl, ['outfit-swap', 'characters'])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout).characters).toHaveLength(4)
    expect(result.stderr).toMatch(/#\s+NAME\s+ID\s+PIECES\s+MADE/)
    expect(result.stderr).toMatch(/1\s+courier5\s+3f9a1c2e\s+5\s+1 Dec 2026/)
  })

  test('from a picture: upload, start, wait for the pieces and the quote', async () => {
    const {baseUrl, calls} = await fakeServer([swap('reading'), swap('ready')])
    const file = await picture()
    const result = await run(baseUrl, [
      'outfit-swap', 'start', '--body', 'courier5', '--picture', file, '--interval-s', '1',
    ])
    expect(result.code).toBe(0)
    const answer = JSON.parse(result.stdout)
    expect(answer).toMatchObject({swapId: SWAP, kind: 'picture', swap: {status: 'ready'}})
    const start = calls.find(call => call.path === '/api/v2/outfit-swaps')!
    expect(start.body).toEqual({bodyGraphId: BODY, pictureUploadId: UPLOAD, pictureName: 'look.png'})
    expect(start.key).toBe(answer.operationId)
    expect(result.stderr).toContain('Nothing is charged until go.')
    expect(result.stderr).toContain('Sneakers')
    expect(result.stderr).toContain('yes (a pair counts as 2)')
    expect(result.stderr).toContain('no: not made as clothing')
    expect(result.stderr).toContain('Making these holds 1,050 credits (150 + 3 × 300)')
    expect(result.stderr).toContain(`Next: assethub outfit-swap go ${SWAP} --yes`)
  })

  test('go without --yes shows the quote and holds nothing', async () => {
    const {baseUrl, calls} = await fakeServer([swap('ready')])
    const result = await run(baseUrl, ['outfit-swap', 'go', SWAP])
    expect(result.code).toBe(2)
    expect(JSON.parse(result.stdout)).toMatchObject({confirmationRequired: true})
    expect(calls.some(call => call.path.endsWith('/go'))).toBe(false)
    expect(result.stderr).toContain('Nothing was held yet.')
  })

  test('go --yes holds, watches to the result and points at the download', async () => {
    const {baseUrl, calls} = await fakeServer([
      swap('making', {progress: [{pieceId: 'jacket', label: 'Jacket', drawing: 'done', mesh: 'working', fit: 'waiting'}], elapsedMs: 130_000}),
      swap('delivered', {
        result: {
          outcome: 'delivered', reason: null,
          made: [{id: 'jacket', label: 'Jacket'}, {id: 'shoes', label: 'Sneakers'}],
          leftOut: [], fit: {adopted: true, applied: true, flags: []},
          assetId: 'mesh_48213', thumbUrl: null,
        },
        money: {heldCredits: 1050, spentCredits: 910},
      }),
    ])
    const result = await run(baseUrl, [
      'outfit-swap', 'go', SWAP, '--yes', '--max-credits', '1050', '--interval-s', '1',
    ])
    expect(result.code).toBe(0)
    const go = calls.find(call => call.path.endsWith('/go'))!
    expect(go.body).toEqual({maxCredits: 1050})
    expect(go.key).toMatch(/^[0-9a-f-]{36}$/)
    expect(JSON.parse(result.stdout)).toMatchObject({heldCredits: 1050, swap: {status: 'delivered', result: {assetId: 'mesh_48213'}}})
    expect(result.stderr).toContain('Held 1,050 credits.')
    expect(result.stderr).toContain('[02:10] Jacket: drawing done · mesh working · fit waiting')
    expect(result.stderr).toContain('Delivered: courier5 in the new outfit (Jacket, Sneakers).')
    expect(result.stderr).toContain('Download: assethub mesh download mesh_48213 --out-dir .')
  })

  test('from a character: asks first, then starts and ends in needs adjustment', async () => {
    const characterSwap = (status: string, extra = {}) =>
      swap(status, {
        kind: 'character', picture: null, previews: [], quote: null,
        outfitFrom: {label: 'huntress2', pieceCount: 4, thumbUrl: null},
        ...extra,
      })
    const {baseUrl, calls} = await fakeServer([
      characterSwap('making'),
      characterSwap('needs_adjustment', {
        result: {
          outcome: 'needs_adjustment', reason: null, made: [], leftOut: [],
          fit: {adopted: true, applied: true, flags: ['cape']}, assetId: 'mesh_48230', thumbUrl: null,
        },
      }),
    ])
    const asked = await run(baseUrl, ['outfit-swap', 'start', '--body', '3f9a1c2e', '--outfit-from', 'Huntress2'])
    expect(asked.code).toBe(2)
    expect(JSON.parse(asked.stdout)).toMatchObject({
      confirmationRequired: true,
      plan: {body: {id: BODY}, outfitFrom: {id: HUNTRESS, pieceCount: 4}},
    })
    expect(asked.stderr).toContain('Run the same command with --yes to start.')
    expect(calls.some(call => call.path === '/api/v2/outfit-swaps')).toBe(false)

    const started = await run(baseUrl, [
      'outfit-swap', 'start', '--body', '3f9a1c2e', '--outfit-from', 'Huntress2', '--yes', '--watch', '--interval-s', '1',
    ])
    expect(started.code).toBe(0)
    const start = calls.find(call => call.path === '/api/v2/outfit-swaps')!
    expect(start.body).toEqual({bodyGraphId: BODY, outfitFromGraphId: HUNTRESS})
    expect(started.stderr).toContain('Needs adjustment: the result is saved, but 1 piece did not pass the fit check.')
    expect(started.stderr).toContain('assethub mesh download mesh_48230')
  })

  test('an ambiguous or unknown name shows the candidates instead of guessing', async () => {
    const {baseUrl, calls} = await fakeServer([])
    const twins = await run(baseUrl, ['outfit-swap', 'start', '--body', 'knight', '--outfit-from', 'huntress2'])
    expect(twins.code).toBe(2)
    const answer = JSON.parse(twins.stdout)
    expect(answer.error.code).toBe('CHARACTER_NOT_RESOLVED')
    expect(answer.matches.map((item: {id: string}) => item.id)).toEqual([TWIN_A, TWIN_B])
    expect(twins.stderr).toContain('matches 2 characters')
    const unknown = await run(baseUrl, ['outfit-swap', 'start', '--body', 'nobody', '--picture', 'x.png'])
    expect(JSON.parse(unknown.stdout).error.code).toBe('CHARACTER_NOT_RESOLVED')
    expect(calls.some(call => call.path === '/api/v2/outfit-swaps')).toBe(false)
  })

  test('keeps the server refusal when the workspace does not have the swap', async () => {
    const {baseUrl} = await fakeServer([], {gateOff: true})
    const result = await run(baseUrl, ['outfit-swap', 'characters'])
    expect(result.code).toBe(2)
    expect(JSON.parse(result.stdout).error).toEqual({
      code: 'OUTFIT_SWAP_NOT_AVAILABLE',
      message: 'Swap outfit is not available for this workspace.',
    })
  })

  test('cancel', async () => {
    const {baseUrl} = await fakeServer([])
    const result = await run(baseUrl, ['outfit-swap', 'cancel', SWAP])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({swapId: SWAP, cancelled: true, alreadyCancelled: false})
    expect(result.stderr).toContain('You pay only for the steps that ran.')
  })
})
