import {type IncomingHttpHeaders, type IncomingMessage, request as httpRequest} from 'node:http'

import {afterEach, describe, expect, it} from 'vitest'

import type {RecordedActivity} from '../agentDev/activity.js'
import {type ConnectionState, type StreamEvent, createEventParser, followActivity, obtainToken} from '../agentDev/connection.js'
import type {RecorderStatus} from '../agentDev/recorder.js'
import {type ActivityServer, startActivityServer} from '../agentDev/server.js'
import {SCRIPT_DIR, until} from './agentDevFixtures.js'

let server: ActivityServer | undefined
let stopFollowing = new AbortController()
let activities: RecordedActivity[] = []
let status: RecorderStatus

const add = (...texts: string[]): void => {
  for (const text of texts) activities.push({kind: 'reply', text, seq: activities.length + 1})
}
const start = async (options: Partial<Parameters<typeof startActivityServer>[0]> = {}): Promise<ActivityServer> => {
  activities = []
  status = {state: 'watching', skipped: 0, epoch: 1}
  stopFollowing = new AbortController()
  server = await startActivityServer({
    store: {after: (seq, limit) => activities.filter(activity => activity.seq > seq).slice(0, limit)},
    session: {client: 'claude', sessionId: 'synthetic', project: 'app'},
    status: () => status,
    scriptDir: SCRIPT_DIR,
    ...options,
  })
  return server
}
const fragment = (url: string): string => new URL(url).hash
const tokenOf = (from: ActivityServer): string => fragment(from.url).slice('#token='.length)
const launchCodeOf = (from: ActivityServer): string => fragment(from.launchUrl).slice('#launch='.length)

/** Unlike fetch, node:http can send any Host, Origin and Sec-Fetch-Site. */
const open = (path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<IncomingMessage> =>
  new Promise((resolve, reject) => {
    httpRequest(`${server?.origin}${path}`, {method, headers, agent: false}, resolve).on('error', reject).end()
  })
const send = async (
  path: string,
  headers?: Record<string, string>,
  method?: string,
): Promise<{status?: number; headers: IncomingHttpHeaders; body: string}> => {
  const response = await open(path, headers, method)
  let body = ''
  // A stream never ends by itself; its status is enough.
  if (response.headers['content-type']?.startsWith('text/event-stream')) response.destroy()
  else for await (const chunk of response) body += String(chunk)
  return {status: response.statusCode, headers: response.headers, body}
}

const memory = (): Pick<Storage, 'getItem' | 'setItem'> => {
  const values = new Map<string, string>()
  return {getItem: key => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value)}
}

/** Follow like the page does; `drop` cuts the current connection. */
const follow = (from: ActivityServer, options: {token?: string; silenceMs?: number} = {}) => {
  const states: ConnectionState[] = []
  const events: StreamEvent[] = []
  const cursors: (string | null)[] = []
  let connection = new AbortController()
  const done = followActivity({
    token: options.token ?? tokenOf(from),
    origin: from.origin,
    signal: stopFollowing.signal,
    silenceMs: options.silenceMs,
    firstRetryMs: 10,
    onState: state => states.push(state),
    onEvent: event => events.push(event),
    fetchImpl: (url, init) => {
      connection = new AbortController()
      cursors.push(new Headers(init?.headers).get('last-event-id'))
      return fetch(url, {...init, signal: AbortSignal.any([connection.signal, ...(init?.signal ? [init.signal] : [])])})
    },
  })
  return {
    states,
    events,
    cursors,
    done,
    drop: () => connection.abort(),
    texts: () => events.filter(({event}) => event === 'activity').flatMap(({data}) => (data as RecordedActivity[]).map(({text}) => text)),
    named: (name: string) => events.filter(({event}) => event === name),
  }
}

afterEach(async () => {
  stopFollowing.abort()
  await server?.close()
  server = undefined
})

describe('page', () => {
  it('serves a trusted host presentation with the original transport and access checks', async () => {
    await start({viewer: {html: '<main>Host</main>', script: 'import "/connection.js"', style: 'main {color:teal}'}})
    const page = await send('/')
    expect(page.body).toBe('<main>Host</main>')
    expect(page.headers['content-security-policy']).toContain("connect-src 'self'")
    expect((await send('/viewer.js')).body).toBe('import "/connection.js"')
    expect((await send('/style.css')).body).toBe('main {color:teal}')
    expect((await send('/connection.js')).body).toContain('followActivity')
    expect((await send('/api/stream')).status).toBe(401)
  })

  it('serves the page and every script it loads, without any secret or activity', async () => {
    const from = await start()
    add('private reply')
    const page = await send('/')
    expect(page.status).toBe(200)
    expect(page.headers['content-security-policy']).toContain("default-src 'none'; script-src 'self'")
    expect(page.headers['cache-control']).toBe('no-store')
    const paths = [...page.body.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map(match => match[1])
    expect(paths).toEqual(['/style.css', '/viewer.js'])
    let served = page.body
    for (const path of paths) {
      const {status: code, body} = await send(path)
      expect(code).toBe(200)
      served += body
      // Scripts the script itself imports.
      for (const [, name] of body.matchAll(/^import .* from '\.\/([^']+)'/gm)) if (!paths.includes(`/${name}`)) paths.push(`/${name}`)
    }
    expect(paths).toEqual(expect.arrayContaining(['/connection.js', '/timeline.js']))
    for (const secret of [tokenOf(from), launchCodeOf(from), 'private reply']) expect(served).not.toContain(secret)
  })

  it('says that this command uploads nothing and that separate hooks can', async () => {
    await start()
    const {body} = await send('/')
    expect(body).toContain('assethub agent dev uploads nothing')
    expect(body).toContain('Session hooks you set up separately can still upload this session')
  })
})

describe('authorization', () => {
  it('streams only to a request that carries the token in its header', async () => {
    const token = tokenOf(await start())
    expect((await send('/api/stream', {authorization: `Bearer ${token}`})).status).toBe(200)
    expect((await send('/api/stream')).status).toBe(401)
    expect((await send('/api/stream', {authorization: 'Bearer wrong'})).status).toBe(401)
    expect((await send('/api/stream', {cookie: `token=${token}`})).status).toBe(401)
    expect((await send(`/api/stream?token=${token}`)).status).toBe(404)
  })

  it('refuses other hosts, sites, methods and paths even with the token', async () => {
    const from = await start()
    const {origin} = from
    const authorization = `Bearer ${tokenOf(from)}`
    const {port} = new URL(origin)
    expect((await send('/', {host: `evil.example:${port}`})).status).toBe(403)
    expect((await send('/api/stream', {authorization, host: `localhost:${port}`})).status).toBe(403)
    expect((await send('/api/stream', {authorization, origin: 'https://evil.example'})).status).toBe(403)
    expect((await send('/api/stream', {authorization, 'sec-fetch-site': 'same-site'})).status).toBe(403)
    expect((await send('/api/stream', {authorization, origin, 'sec-fetch-site': 'same-origin'})).status).toBe(200)
    expect((await send('/api/stream', {authorization}, 'POST')).status).toBe(405)
    expect((await send('/api/launch', {authorization})).status).toBe(405)
    expect((await send('/command.js', {authorization})).status).toBe(404)
  })

  it('exchanges the launch code once, and a reload keeps the token', async () => {
    const from = await start()
    const {origin, launchUrl} = from
    expect(launchUrl).not.toContain(tokenOf(from))
    const storage = memory()
    expect(await obtainToken({fragment: fragment(launchUrl), storage, origin})).toBe(tokenOf(from))
    expect(await obtainToken({fragment: '', storage, origin})).toBe(tokenOf(from))
    expect(await obtainToken({fragment: fragment(launchUrl), storage: memory(), origin})).toBeUndefined()
    expect(await obtainToken({fragment: '', storage: memory(), origin})).toBeUndefined()
  })

  it('keeps the launch code after a wrong guess, and refuses it once expired', async () => {
    let now = 0
    const launch = {authorization: `Bearer ${launchCodeOf(await start({now: () => now}))}`}
    expect((await send('/api/launch', {authorization: 'Bearer guess'}, 'POST')).status).toBe(401)
    now = 2 * 60_000 + 1
    expect((await send('/api/launch', launch, 'POST')).status).toBe(401)
    now = 0
    expect((await send('/api/launch', launch, 'POST')).status).toBe(200)
  })
})

describe('stream', () => {
  it('does not read the log again after the final partial page', async () => {
    const reads: number[] = []
    const from = await start({store: {after: (seq, limit) => {
      reads.push(seq)
      return activities.filter(row => row.seq > seq).slice(0, limit)
    }}})
    add(...Array.from({length: 201}, (_, n) => String(n)))
    const page = follow(from)
    await until(() => page.named('status').length === 1, 'the complete update')
    expect(reads).toEqual([0, 200])
    expect(page.texts()).toHaveLength(201)
  })

  it('bounds retries even when each short connection repeats its greeting', async () => {
    let attempts = 0
    const states: ConnectionState[] = []
    await followActivity({
      token: 'synthetic', firstRetryMs: 0, onState: state => states.push(state), onEvent: () => {},
      fetchImpl: async () => {
        attempts++
        return new Response('event: session\ndata: {}\n\n')
      },
    })
    expect(attempts).toBe(8)
    expect(states.at(-1)).toBe('disconnected')
  })

  it('cancels a pending reconnection without waiting out the backoff', async () => {
    const controller = new AbortController()
    const states: ConnectionState[] = []
    await followActivity({
      token: 'synthetic', signal: controller.signal, firstRetryMs: 15_000, onEvent: () => {},
      onState: state => {
        states.push(state)
        if (state === 'reconnecting') queueMicrotask(() => controller.abort())
      },
      fetchImpl: async () => new Response(null, {status: 503}),
    })
    expect(states).toEqual(['connecting', 'reconnecting'])
  })

  it('sends the session, what is recorded, and then what is new', async () => {
    const from = await start()
    // More than one batch, and text that looks like an event.
    add(...Array.from({length: 450}, (_, index) => `reply ${index}`), 'a\n\nevent: end\ndata: {}\n\n')
    const page = follow(from)
    await until(() => page.named('status').length === 1, 'the first status')
    expect(page.events[0]).toEqual({event: 'session', data: {client: 'claude', sessionId: 'synthetic', project: 'app'}})
    expect(page.texts()).toEqual(activities.map(({text}) => text))
    add('live')
    status = {...status, skipped: 1}
    from.update()
    await until(() => page.named('status').length === 2, 'the live update')
    expect(page.texts().at(-1)).toBe('live')
    expect(page.named('status')[1].data).toEqual({state: 'watching', skipped: 1, epoch: 1})
    expect(page.states).toEqual(['connecting', 'live'])
  })

  it('resumes after a lost connection without repeating anything', async () => {
    const from = await start()
    add('one', 'two')
    const page = follow(from)
    await until(() => page.named('status').length === 1, 'the first activity')
    page.drop()
    add('three')
    await until(() => page.named('status').length === 2, 'the missed activity')
    expect(page.texts()).toEqual(['one', 'two', 'three'])
    expect(page.cursors).toEqual([null, '1.2'])
    expect(page.named('reset')).toHaveLength(1)
    expect(page.states).toEqual(['connecting', 'live', 'reconnecting', 'live'])
  })

  it('starts the page over when the transcript was replaced while it was away', async () => {
    const from = await start()
    add('old one', 'old two')
    const page = follow(from)
    await until(() => page.named('status').length === 1, 'the first activity')
    page.drop()
    activities = []
    status = {...status, epoch: 2}
    add('new')
    await until(() => page.named('status').length === 2, 'the new activity')
    expect(page.events.slice(-3).map(({event}) => event)).toEqual(['reset', 'activity', 'status'])
    expect(page.texts().at(-1)).toBe('new')
  })

  it('reconnects when the stream goes silent, and heartbeats prevent that', async () => {
    const silent = follow(await start({heartbeatMs: 60_000}), {silenceMs: 100})
    await until(() => silent.states.includes('reconnecting'), 'a reconnect')
    stopFollowing.abort()
    await silent.done
    await server?.close()

    const kept = follow(await start({heartbeatMs: 20}), {silenceMs: 1_000})
    await new Promise(resolve => setTimeout(resolve, 1_500))
    expect(kept.states).toEqual(['connecting', 'live'])
  })

  it('tells the page when recording stops or the link is wrong, and does not retry', async () => {
    const from = await start()
    const denied = follow(from, {token: 'wrong'})
    await denied.done
    expect(denied.states).toEqual(['connecting', 'denied'])
    const page = follow(from)
    await until(() => page.named('status').length === 1, 'the first status')
    await from.close()
    await page.done
    expect(page.states).toEqual(['connecting', 'live', 'stopped'])
    await expect(send('/')).rejects.toThrow('ECONNREFUSED')
  })

  it('limits open pages, and one that stopped reading cannot keep the command running', async () => {
    const from = await start()
    add(...Array.from({length: 400}, () => 'x'.repeat(100_000)))
    const headers = {authorization: `Bearer ${tokenOf(from)}`}
    // Never read, so the server's writes back up.
    const pages = await Promise.all(Array.from({length: 16}, () => open('/api/stream', headers)))
    for (const page of pages) page.on('error', () => {})
    expect((await send('/api/stream', headers)).status).toBe(429)
    const began = Date.now()
    await from.close()
    expect(Date.now() - began).toBeLessThan(5_000)
  })
})

it('parses events split anywhere', () => {
  const text = ': still here\n\nid: 1.2\nevent: activity\ndata: [{"text":"a: b"}]\n\nevent: status\ndata: {}\n\n'
  const parse = createEventParser()
  expect([...text].flatMap(character => parse(character))).toEqual([
    {id: '1.2', event: 'activity', data: [{text: 'a: b'}]},
    {id: undefined, event: 'status', data: {}},
  ])
})
