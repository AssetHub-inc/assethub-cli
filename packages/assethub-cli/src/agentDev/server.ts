// The loopback server behind `assethub agent dev`. It serves the viewer page
// and streams recorded activity to it. It has no other data, no write
// endpoint, and keeps no request log.
//
// The page holds no secret, so it is served to any local request. Activity
// needs the session token in an Authorization header, which no other website
// can send here. The token travels to the page in the URL fragment, which
// browsers never put in a request, and never as a cookie, which every other
// port on 127.0.0.1 would receive.

import {createHash, randomBytes, timingSafeEqual} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {type IncomingMessage, type ServerResponse, createServer} from 'node:http'
import {fileURLToPath} from 'node:url'

import {PAGE_HTML, PAGE_STYLE} from './page.js'
import type {RecorderStatus} from './recorder.js'
import type {ActivityStore} from './store.js'

export type SessionInfo = {client: 'claude' | 'codex'; sessionId?: string; project?: string}

/** Static assets supplied by the embedding application at startup, never by HTTP. */
export type ActivityViewer = Readonly<{html: string; style: string; script: string}>

export type ActivityServer = {
  origin: string
  /** Reusable link, for the person at the terminal. */
  url: string
  /**
   * Link for launching the browser. Its code works once: other users of this
   * computer can see the arguments of the launched process.
   */
  launchUrl: string
  /** Send what is new to every open page. */
  update: () => void
  /** Tell every page that recording stopped, then close. */
  close: () => Promise<void>
}

const HOST = '127.0.0.1'
const LAUNCH_CODE_TTL_MS = 2 * 60_000
const HEARTBEAT_MS = 15_000
const MAX_STREAMS = 16
const BATCH = 200

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
}

const SCRIPTS = ['viewer.js', 'timeline.js', 'connection.js']

const newSecret = (): string => randomBytes(32).toString('base64url')
const digest = (value: string): Buffer => createHash('sha256').update(value).digest()
const sameSecret = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b))
const bearer = (request: IncomingMessage): string => /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''

/** `<epoch>.<seq>` of the last activity a reconnecting page already has. */
const parseCursor = (value: string | string[] | undefined): {epoch: number; seq: number} => {
  const match = /^(\d{1,15})\.(\d{1,15})$/.exec(String(value ?? ''))
  return match ? {epoch: Number(match[1]), seq: Number(match[2])} : {epoch: 0, seq: 0}
}

export const startActivityServer = async (options: {
  store: Pick<ActivityStore, 'after'>
  session: SessionInfo
  status: () => RecorderStatus
  /** Folder with the compiled viewer scripts; the tests point it at dist. */
  scriptDir?: string
  viewer?: ActivityViewer
  heartbeatMs?: number
  now?: () => number
}): Promise<ActivityServer> => {
  const now = options.now ?? Date.now
  const scriptDir = options.scriptDir ?? fileURLToPath(new URL('.', import.meta.url))
  const assets = new Map<string, {type: string; body: string}>([
    ['/', {type: 'text/html; charset=utf-8', body: options.viewer?.html ?? PAGE_HTML}],
    ['/style.css', {type: 'text/css; charset=utf-8', body: options.viewer?.style ?? PAGE_STYLE}],
  ])
  for (const name of SCRIPTS) {
    const body = name === 'viewer.js' && options.viewer ? options.viewer.script : await readFile(`${scriptDir}/${name}`, 'utf8')
    assets.set(`/${name}`, {type: 'text/javascript; charset=utf-8', body})
  }

  const token = newSecret()
  let launchCode: string | undefined = newSecret()
  const launchExpires = now() + LAUNCH_CODE_TTL_MS
  const streams = new Set<{pump: () => void; end: () => void}>()
  let origin = ''

  const reply = (response: ServerResponse, status: number, body: unknown): void => {
    response.writeHead(status, {...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8'})
    response.end(JSON.stringify(body))
  }

  const openStream = (request: IncomingMessage, response: ServerResponse): void => {
    if (streams.size >= MAX_STREAMS) return reply(response, 429, {error: 'Too many open pages.'})
    let {epoch, seq} = parseCursor(request.headers['last-event-id'])
    let sentStatus = ''
    let blocked = false
    let closed = false
    // JSON.stringify leaves no raw newline, so activity text cannot forge an event.
    const send = (event: string, data: unknown, id?: string): void => {
      const ok = response.write(`${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      if (ok || blocked) return
      blocked = true
      response.once('drain', () => {
        blocked = false
        pump()
      })
    }
    // Pages are fed from the database, so nothing is shown that is not saved,
    // and a slow page holds back only itself.
    const pumpAll = (): void => {
      while (!closed && !blocked) {
        const status = options.status()
        if (status.epoch !== epoch) {
          epoch = status.epoch
          seq = 0
          send('reset', {}, `${epoch}.0`)
          continue
        }
        const activities = options.store.after(seq, BATCH)
        if (activities.length > 0) {
          seq = activities[activities.length - 1].seq
          send('activity', activities, `${epoch}.${seq}`)
          // The synchronous SELECT and write have no intervening appends.
          // A short batch has already reached the end of the current log.
          if (activities.length === BATCH || blocked) continue
        }
        const next = JSON.stringify(status)
        if (next !== sentStatus) {
          sentStatus = next
          send('status', status)
        }
        return
      }
    }
    const pump = (): void => {
      try {
        pumpAll()
      } catch {
        // The database could not be read. The page reconnects and resumes.
        response.destroy()
      }
    }
    response.writeHead(200, {...SECURITY_HEADERS, 'content-type': 'text/event-stream; charset=utf-8', 'x-accel-buffering': 'no'})
    const heartbeat = setInterval(() => {
      if (!blocked) response.write(': still here\n\n')
    }, options.heartbeatMs ?? HEARTBEAT_MS)
    const stream = {
      pump,
      end: () => {
        if (!closed) response.end('event: end\ndata: {}\n\n')
      },
    }
    streams.add(stream)
    response.on('error', () => {})
    response.on('close', () => {
      closed = true
      clearInterval(heartbeat)
      streams.delete(stream)
    })
    send('session', options.session)
    pump()
  }

  const server = createServer((request, response) => {
    request.resume()
    // A page on another site can only reach this port through its own host name
    // (DNS rebinding) or with its own Origin.
    if (request.headers.host !== origin.slice('http://'.length)) return reply(response, 403, {error: 'Forbidden.'})
    if (request.headers.origin !== undefined && request.headers.origin !== origin) return reply(response, 403, {error: 'Forbidden.'})
    const path = request.url ?? '/'
    const isLaunch = path === '/api/launch'
    if (request.method !== (isLaunch ? 'POST' : 'GET')) return reply(response, 405, {error: 'Method not allowed.'})
    const asset = assets.get(path)
    if (asset) {
      response.writeHead(200, {...SECURITY_HEADERS, 'content-type': asset.type})
      response.end(asset.body)
      return
    }
    if (!isLaunch && path !== '/api/stream') return reply(response, 404, {error: 'Not found.'})
    const site = request.headers['sec-fetch-site']
    if (site !== undefined && site !== 'same-origin') return reply(response, 403, {error: 'Forbidden.'})
    if (isLaunch) {
      if (!launchCode || now() > launchExpires || !sameSecret(bearer(request), launchCode))
        return reply(response, 401, {error: 'This link was already used or has expired.'})
      launchCode = undefined
      return reply(response, 200, {token})
    }
    if (!sameSecret(bearer(request), token)) return reply(response, 401, {error: 'Not authorized.'})
    openStream(request, response)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, HOST, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The local viewer has no port.')
  origin = `http://${HOST}:${address.port}`

  return {
    origin,
    url: `${origin}/#token=${token}`,
    launchUrl: `${origin}/#launch=${launchCode}`,
    update: () => {
      for (const stream of streams) stream.pump()
    },
    close: async () => {
      const closed = new Promise<void>(resolve => server.close(() => resolve()))
      for (const stream of streams) stream.end()
      server.closeIdleConnections()
      // A page that stopped reading must not keep the command running.
      const force = setTimeout(() => server.closeAllConnections(), 500)
      await closed
      clearTimeout(force)
    },
  }
}
