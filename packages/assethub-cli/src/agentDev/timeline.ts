// The viewer's model: recorded activity grouped into turns, with each tool
// call joined to its result. Runs in the browser and has no DOM.

import type {RecordedActivity} from './activity.js'

/** `no-result`: a later turn started and the transcript never recorded one. */
export type ToolState = 'running' | 'done' | 'failed' | 'no-result'

export type TimelineItem = {
  activity: RecordedActivity
  tool?: {state: ToolState; result?: RecordedActivity; durationMs?: number}
}

export type Turn = {number: number; prompt?: RecordedActivity; at?: string; items: TimelineItem[]}

export type Totals = {turns: number; tools: number; failures: number; running: number; firstAt?: string; lastAt?: string}

export type Timeline = {
  /** Returns what changed: a new turn, or new or updated items, each with its turn. */
  add: (activity: RecordedActivity) => {turn?: Turn; items: {turn: Turn; item: TimelineItem}[]}
  totals: () => Totals
}

const elapsed = (from?: string, to?: string): number | undefined => {
  const ms = from && to ? Date.parse(to) - Date.parse(from) : Number.NaN
  return ms >= 0 ? ms : undefined
}

export const createTimeline = (): Timeline => {
  const turns: Turn[] = []
  const calls = new Map<string, {turn: Turn; item: TimelineItem}>()
  const open = new Set<{turn: Turn; item: TimelineItem}>()
  let tools = 0
  let failures = 0
  let firstAt: string | undefined
  let lastAt: string | undefined

  const startTurn = (prompt?: RecordedActivity, at?: string): Turn => {
    const turn: Turn = {number: turns.length + 1, prompt, at, items: []}
    turns.push(turn)
    return turn
  }

  return {
    add: activity => {
      firstAt ??= activity.at
      lastAt = activity.at ?? lastAt
      // A subagent's prompt is written by the agent, inside the person's turn.
      if (activity.kind === 'prompt' && !activity.subagent) {
        const abandoned = [...open]
        open.clear()
        for (const {item} of abandoned) item.tool = {...item.tool, state: 'no-result'}
        return {turn: startTurn(activity, activity.at), items: abandoned}
      }
      if (activity.kind === 'result') {
        const call = activity.toolId ? calls.get(activity.toolId) : undefined
        if (call) {
          if (activity.failed && call.item.tool?.state !== 'failed') failures += 1
          open.delete(call)
          call.item.tool = {
            state: activity.failed ? 'failed' : 'done',
            result: activity,
            durationMs: elapsed(call.item.activity.at, activity.at),
          }
          return {items: [call]}
        }
      }
      const isNew = turns.length === 0
      const turn = turns.at(-1) ?? startTurn(undefined, activity.at)
      const item: TimelineItem = {activity}
      const entry = {turn, item}
      if (activity.kind === 'tool') {
        tools += 1
        item.tool = {state: 'running'}
        open.add(entry)
        if (activity.toolId) calls.set(activity.toolId, entry)
      } else if (activity.kind === 'error' || activity.failed) {
        failures += 1
      }
      turn.items.push(item)
      return {...(isNew ? {turn} : {}), items: [entry]}
    },
    totals: () => ({turns: turns.length, tools, failures, running: open.size, firstAt, lastAt}),
  }
}

export const formatDuration = (ms: number): string => {
  if (ms < 1000) return `${Math.round(ms)} ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)} s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ${Math.floor(seconds % 60)} s`
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}
