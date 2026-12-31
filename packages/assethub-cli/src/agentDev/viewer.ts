// The `assethub agent dev` page. Runs in the browser.
//
// Everything in a transcript is untrusted: text reaches the page only through
// textContent, never as markup, a link or a style.

import type {RecordedActivity} from './activity.js'
import {type ConnectionState, followActivity, obtainToken} from './connection.js'
import type {RecorderStatus} from './recorder.js'
import type {SessionInfo} from './server.js'
import {type TimelineItem, type ToolState, type Turn, createTimeline, formatDuration} from './timeline.js'

const MAX_STRIP_MARKS = 240

const byId = (id: string): HTMLElement => {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Missing #${id}`)
  return element
}

const make = (tag: string, className = '', text = ''): HTMLElement => {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text) element.textContent = text
  return element
}

const TOOL_LABEL: Record<ToolState, string> = {
  running: '◌ Running',
  done: '✓ Done',
  failed: '✕ Failed',
  'no-result': '– No result recorded',
}

const CONNECTION_LABEL: Record<ConnectionState, string> = {
  connecting: 'Connecting…',
  live: 'Live',
  reconnecting: 'Disconnected. Retrying…',
  disconnected: 'Connection lost',
  stopped: 'Recording stopped',
  denied: 'Not authorized',
}

const RECORDER_LABEL: Record<RecorderStatus['state'], string> = {
  reading: 'Reading the session so far…',
  watching: 'Live',
  paused: 'Source changed or unavailable. Restart to choose a session.',
  missing: 'Transcript file not found. Waiting for it…',
  unreadable: 'Transcript cannot be read. Retrying…',
  'not-saved': 'Activity cannot be saved. Retrying…',
}

const KIND_LABEL: Partial<Record<RecordedActivity['kind'], string>> = {
  prompt: 'Subagent prompt',
  reply: 'Agent',
  result: 'Tool result',
  summary: 'Conversation summary',
  error: '✕ Error',
  notice: 'Note',
}

let timeline = createTimeline()
let connection: ConnectionState = 'connecting'
let recorder: RecorderStatus | undefined
let itemElements = new Map<TimelineItem, HTMLElement>()
let markElements = new Map<TimelineItem, HTMLElement>()
let turnElements = new Map<Turn, HTMLElement>()

const clock = (at?: string): string => (at ? new Date(at).toLocaleTimeString() : '')

const showStatus = (): void => {
  const troubled = connection === 'live' && recorder !== undefined && recorder.state !== 'watching' && recorder.state !== 'reading'
  const label = connection === 'live' && recorder ? RECORDER_LABEL[recorder.state] : CONNECTION_LABEL[connection]
  const status = byId('status')
  status.dataset.tone = troubled || ['reconnecting', 'disconnected', 'denied'].includes(connection) ? 'warning' : connection === 'live' ? 'good' : 'idle'
  // Rewritten only when it changes, so a screen reader is not interrupted.
  if (byId('status-text').textContent !== label) byId('status-text').textContent = label
  const skipped = recorder?.skipped ?? 0
  byId('skipped').hidden = skipped === 0
  byId('skipped').textContent = `${skipped} transcript ${skipped === 1 ? 'line' : 'lines'} could not be read and ${skipped === 1 ? 'was' : 'were'} skipped.`
  const help = byId('help')
  help.hidden = !['denied', 'stopped', 'disconnected'].includes(connection)
  help.textContent =
    connection === 'denied'
      ? 'This link was already used or has expired. Open the link printed in your terminal.'
      : connection === 'disconnected'
        ? 'Reconnection paused. Check the terminal and reload this page to try again.'
        : 'Recording has stopped. Run assethub agent dev again to continue. What is shown here stays until you close or reload this page.'
}

const showTotals = (): void => {
  const totals = timeline.totals()
  byId('turns').textContent = String(totals.turns)
  byId('tools').textContent = String(totals.tools)
  byId('failures').textContent = String(totals.failures)
  byId('failures-tile').dataset.tone = totals.failures > 0 ? 'critical' : ''
  byId('span').textContent =
    totals.firstAt && totals.lastAt ? formatDuration(Math.max(0, Date.parse(totals.lastAt) - Date.parse(totals.firstAt))) : '–'
  byId('empty').hidden = totals.turns > 0
  byId('strip-section').hidden = totals.tools === 0
  byId('strip-title').textContent = totals.tools > MAX_STRIP_MARKS ? `Last ${MAX_STRIP_MARKS} tool calls` : 'Tool calls'
}

const textBlock = (label: string, activity: Pick<RecordedActivity, 'text' | 'truncated'>): HTMLElement => {
  const block = make('div', 'text-block')
  block.append(make('div', 'label', label), make('pre', '', activity.text || '(empty)'))
  if (activity.truncated) block.append(make('div', 'label', 'Shortened. The full text is only in the transcript.'))
  return block
}

const renderTool = (item: TimelineItem, element: HTMLElement): void => {
  const {activity, tool} = item
  if (!tool) return
  element.dataset.state = tool.state
  // The details summary owns keyboard focus. Keep it mounted across live updates.
  const summary = element.querySelector('summary') ?? make('summary')
  summary.replaceChildren(
    make('span', 'state', TOOL_LABEL[tool.state]),
    make('span', 'tool-name', activity.toolName),
    make('span', 'tool-title', activity.title),
    make('span', 'time', tool.durationMs === undefined ? clock(activity.at) : formatDuration(tool.durationMs)),
  )
  if (activity.subagent) summary.append(make('span', 'label', 'Subagent'))
  const body = make('div', 'tool-body')
  // Filled when opened: a long session has thousands of calls.
  const fill = (): void => {
    if (!(element as HTMLDetailsElement).open || body.childElementCount > 0) return
    body.append(textBlock('Input', activity))
    if (tool.result) body.append(textBlock(tool.state === 'failed' ? 'Error output' : 'Output', tool.result))
  }
  element.ontoggle = () => {
    fill()
    if ((element as HTMLDetailsElement).open) stopFollowing()
  }
  if (!summary.parentElement) element.append(summary)
  const previous = element.querySelector('.tool-body')
  if (previous) previous.replaceWith(body)
  else element.append(body)
  fill()
}

const renderItem = (item: TimelineItem): HTMLElement => {
  const {activity} = item
  if (item.tool) {
    const element = make('details', 'item tool')
    renderTool(item, element)
    return element
  }
  const failed = activity.kind === 'error' || activity.failed
  const element = make('div', `item ${activity.kind}`)
  element.dataset.state = failed ? 'failed' : ''
  const heading = make('div', 'item-heading')
  heading.append(make('span', 'label', activity.kind === 'reply' && activity.subagent ? 'Subagent' : (KIND_LABEL[activity.kind] ?? '')), make('span', 'time', clock(activity.at)))
  element.append(heading, make('div', 'prose', activity.text))
  if (activity.truncated) element.append(make('div', 'label', 'Shortened. The full text is only in the transcript.'))
  return element
}

const renderTurn = (turn: Turn): HTMLElement => {
  const element = make('section', 'turn')
  element.dataset.failed = 'false'
  const heading = make('div', 'turn-heading')
  heading.append(make('h2', '', turn.prompt ? `Turn ${turn.number}` : 'Before the first prompt'), make('span', 'time', clock(turn.at)))
  element.append(heading)
  if (turn.prompt) {
    element.append(make('div', 'prompt prose', turn.prompt.text))
    if (turn.prompt.truncated) element.append(make('div', 'label', 'Shortened. The full text is only in the transcript.'))
  }
  return element
}

const stopFollowing = (): void => {
  ;(byId('follow') as HTMLInputElement).checked = false
}

// The strip is one tab stop, even as calls arrive. The timeline remains
// independently accessible through the summaries of the individual calls.
const setupStrip = (): void => {
  const strip = byId('strip')
  strip.addEventListener('focusin', event => {
    const mark = event.target
    if (!(mark instanceof HTMLButtonElement)) return
    const previous = strip.querySelector<HTMLButtonElement>('button[tabindex="0"]')
    if (previous && previous !== mark) previous.tabIndex = -1
    mark.tabIndex = 0
  })
  strip.addEventListener('keydown', event => {
    const mark = event.target
    if (!(mark instanceof HTMLButtonElement) || event.altKey || event.metaKey || event.ctrlKey) return
    let next: Element | null
    switch (event.key) {
      case 'ArrowLeft':
        next = mark.previousElementSibling ?? strip.lastElementChild
        break
      case 'ArrowRight':
        next = mark.nextElementSibling ?? strip.firstElementChild
        break
      case 'Home':
        next = strip.firstElementChild
        break
      case 'End':
        next = strip.lastElementChild
        break
      default:
        return
    }
    event.preventDefault()
    stopFollowing()
    if (next instanceof HTMLButtonElement) next.focus()
  })
}

const showMark = (item: TimelineItem): void => {
  if (!item.tool) return
  let mark = markElements.get(item)
  if (!mark) {
    // Its call left the strip already.
    if (item.tool.state !== 'running') return
    mark = document.createElement('button')
    mark.setAttribute('type', 'button')
    mark.className = 'mark'
    mark.tabIndex = markElements.size ? -1 : 0
    mark.addEventListener('click', () => {
      setFilter(false)
      stopFollowing()
      const row = itemElements.get(item)
      row?.scrollIntoView({block: 'center'})
      row?.querySelector('summary')?.focus({preventScroll: true})
    })
    markElements.set(item, mark)
    byId('strip').append(mark)
    if (markElements.size > MAX_STRIP_MARKS) {
      const [oldest, element] = markElements.entries().next().value as [TimelineItem, HTMLElement]
      const successor = element.nextElementSibling
      if (element.tabIndex === 0 && successor instanceof HTMLButtonElement) {
        if (document.activeElement === element) successor.focus({preventScroll: true})
        else successor.tabIndex = 0
      }
      element.remove()
      markElements.delete(oldest)
    }
  }
  mark.dataset.state = item.tool.state
  mark.title = `${item.activity.toolName}: ${TOOL_LABEL[item.tool.state]}`
  mark.setAttribute('aria-label', `Go to call ${item.activity.seq}, ${mark.title}`)
}

const addActivities = (activities: RecordedActivity[]): void => {
  const turns = byId('timeline')
  for (const activity of activities) {
    const {turn, items} = timeline.add(activity)
    if (turn) {
      const element = renderTurn(turn)
      turnElements.set(turn, element)
      turns.append(element)
    }
    for (const {turn: owner, item} of items) {
      const existing = itemElements.get(item)
      if (existing) renderTool(item, existing)
      else {
        const element = renderItem(item)
        itemElements.set(item, element)
        turnElements.get(owner)?.append(element)
      }
      if (itemElements.get(item)?.dataset.state === 'failed') {
        const element = turnElements.get(owner)
        if (element) element.dataset.failed = 'true'
      }
      showMark(item)
    }
  }
  showTotals()
  if ((byId('follow') as HTMLInputElement).checked) window.scrollTo({top: document.documentElement.scrollHeight})
}

const setFilter = (failuresOnly: boolean): void => {
  ;(byId('failures-only') as HTMLInputElement).checked = failuresOnly
  byId('timeline').dataset.filter = failuresOnly ? 'failures' : 'all'
}

const reset = (): void => {
  timeline = createTimeline()
  itemElements = new Map()
  markElements = new Map()
  turnElements = new Map()
  byId('timeline').replaceChildren()
  byId('strip').replaceChildren()
  showTotals()
}

const showSession = (session: SessionInfo): void => {
  const client = session.client === 'codex' ? 'Codex' : 'Claude Code'
  byId('session').textContent = [client, session.project, session.sessionId && `session ${session.sessionId.slice(0, 8)}`]
    .filter(Boolean)
    .join(' · ')
  document.title = `${session.project ?? client} – AssetHub agent activity`
}

const onEvent = ({event, data}: {event: string; data: unknown}): void => {
  if (event === 'session') showSession(data as SessionInfo)
  else if (event === 'reset') reset()
  else if (event === 'activity') addActivities(data as RecordedActivity[])
  else if (event === 'status') {
    recorder = data as RecorderStatus
    showStatus()
  }
}

const start = async (): Promise<void> => {
  const failures = byId('failures-only') as HTMLInputElement
  failures.addEventListener('change', () => setFilter(failures.checked))
  setupStrip()
  // Reading back up the page turns following off; it must not pull away.
  window.addEventListener('wheel', event => {
    if (event.deltaY < 0) stopFollowing()
  }, {passive: true})
  window.addEventListener('touchmove', stopFollowing, {passive: true})
  window.addEventListener('keydown', event => {
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) stopFollowing()
  })
  const onState = (state: ConnectionState): void => {
    connection = state
    showStatus()
  }
  const fragment = location.hash
  // Out of the address bar and the browser history before anything else.
  if (fragment) history.replaceState(null, '', location.pathname)
  const token = await obtainToken({fragment, storage: sessionStorage}).catch(() => undefined)
  if (!token) return onState('denied')
  await followActivity({token, onEvent, onState})
}

void start()
