// The viewer's connection to `assethub agent dev`. Runs in the browser.
//
// EventSource cannot send an Authorization header, so this reads the event
// stream with fetch and does EventSource's part itself: parsing, resuming
// from the last event, and reconnecting.

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'disconnected' | 'stopped' | 'denied'

export type StreamEvent = {event: string; data: unknown}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>

const TOKEN_KEY = 'assethub-agent-dev-token'
const FIRST_RETRY_MS = 500
const MAX_RETRY_MS = 15_000
const MAX_RETRIES = 7
const STABLE_MS = 30_000
/** The server writes at least every 15 seconds. */
const SILENCE_MS = 40_000

/**
 * The session token: from the link's fragment, or kept by this tab from before
 * a reload. A launch link carries a code that is exchanged for it once.
 */
export const obtainToken = async (options: {
  fragment: string
  storage: Storage
  fetchImpl?: typeof fetch
  origin?: string
}): Promise<string | undefined> => {
  const params = new URLSearchParams(options.fragment.replace(/^#/, ''))
  let token = params.get('token')
  const launch = params.get('launch')
  if (!token && launch) {
    const response = await (options.fetchImpl ?? fetch)(`${options.origin ?? ''}/api/launch`, {
      method: 'POST',
      headers: {authorization: `Bearer ${launch}`},
    })
    if (response.ok) token = ((await response.json()) as {token: string}).token
  }
  if (token) options.storage.setItem(TOKEN_KEY, token)
  return token ?? options.storage.getItem(TOKEN_KEY) ?? undefined
}

/** Incremental text/event-stream parser; returns the events completed by `chunk`. */
export const createEventParser = (): ((chunk: string) => (StreamEvent & {id?: string})[]) => {
  let rest = ''
  return chunk => {
    const blocks = (rest + chunk).split('\n\n')
    rest = blocks.pop() ?? ''
    const events: (StreamEvent & {id?: string})[] = []
    for (const block of blocks) {
      const fields = new Map<string, string>()
      for (const line of block.split('\n')) {
        const colon = line.indexOf(': ')
        if (colon > 0) fields.set(line.slice(0, colon), line.slice(colon + 2))
      }
      const data = fields.get('data')
      if (data !== undefined) events.push({event: fields.get('event') ?? 'message', data: JSON.parse(data) as unknown, id: fields.get('id')})
    }
    return events
  }
}

/** Follow the activity stream until it ends, is refused, or `signal` aborts. */
export const followActivity = async (options: {
  token: string
  onEvent: (event: StreamEvent) => void
  onState: (state: ConnectionState) => void
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  origin?: string
  silenceMs?: number
  firstRetryMs?: number
}): Promise<void> => {
  const firstRetry = options.firstRetryMs ?? FIRST_RETRY_MS
  let lastId: string | undefined
  let retries = 0
  options.onState('connecting')
  while (!options.signal?.aborted) {
    const attempt = new AbortController()
    let connectedAt: number | undefined
    const abort = (): void => attempt.abort()
    options.signal?.addEventListener('abort', abort, {once: true})
    let silence: ReturnType<typeof setTimeout> | undefined
    const heard = (): void => {
      clearTimeout(silence)
      silence = setTimeout(abort, options.silenceMs ?? SILENCE_MS)
    }
    try {
      heard()
      const response = await (options.fetchImpl ?? fetch)(`${options.origin ?? ''}/api/stream`, {
        headers: {authorization: `Bearer ${options.token}`, ...(lastId ? {'last-event-id': lastId} : {})},
        signal: attempt.signal,
      })
      if (response.status === 401 || response.status === 403) {
        options.onState('denied')
        return
      }
      if (response.ok && response.body) {
        connectedAt = Date.now()
        options.onState('live')
        const parse = createEventParser()
        const decoder = new TextDecoder()
        const reader = response.body.getReader()
        for (;;) {
          const {done, value} = await reader.read()
          if (done) break
          heard()
          for (const {id, event, data} of parse(decoder.decode(value, {stream: true}))) {
            if (event === 'end') {
              options.onState('stopped')
              return
            }
            options.onEvent({event, data})
            // Only after it was handled, so a failure asks for it again.
            if (id) lastId = id
          }
        }
      }
    } catch {
      // The command was closed, the computer slept, or the stream went silent.
    } finally {
      clearTimeout(silence)
      abort()
      options.signal?.removeEventListener('abort', abort)
    }
    if (options.signal?.aborted) return
    // A flapping endpoint can send a session greeting on every connection.
    // Replenish the budget only after a sustained stream.
    if (!attempt.signal.aborted && connectedAt !== undefined && Date.now() - connectedAt >= STABLE_MS) retries = 0
    if (retries >= MAX_RETRIES) {
      options.onState('disconnected')
      return
    }
    options.onState('reconnecting')
    const delay = Math.min(firstRetry * 2 ** retries++, MAX_RETRY_MS)
    await new Promise<void>(resolve => {
      const done = (): void => {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, delay)
      if (options.signal?.aborted) done()
      else options.signal?.addEventListener('abort', done, {once: true})
    })
  }
}
