import {describe, expect, it} from 'vitest'

import {type Activity, MAX_TEXT_CHARS, activityFromEntry} from '../agentDev/activity.js'
import {createTimeline, formatDuration} from '../agentDev/timeline.js'
import {SECRET, claude, codex} from './agentDevFixtures.js'

const c = claude('/work/app')
const x = codex('/work/app')
const fromClaude = (...entries: unknown[]): Activity[] => entries.flatMap(entry => activityFromEntry(entry, 'claude'))
const fromCodex = (...entries: unknown[]): Activity[] => entries.flatMap(entry => activityFromEntry(entry, 'codex'))

describe('Claude Code activity', () => {
  it('masks a bearer token split between adjacent text blocks', () => {
    const content = ['Authorization: Bearer ', 'opaqueValue12345'].map(text => ({type: 'text', text}))
    const result = fromClaude({type: 'user', message: {role: 'user', content}})
    expect(result).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain('opaqueValue12345')
  })

  it('reads prompts, replies, tool calls and results in order', () => {
    expect(
      fromClaude(
        c.prompt('fix the bug', 0),
        c.reply('Looking.', 1),
        c.tool('t1', 'Bash', {command: 'npm test', description: 'Run tests'}, 2),
        c.result('t1', [{type: 'text', text: '1 failed'}], 4, true),
      ),
    ).toEqual([
      {kind: 'prompt', at: '2026-01-01T10:00:00.000Z', text: 'fix the bug'},
      {kind: 'reply', at: '2026-01-01T10:00:01.000Z', text: 'Looking.'},
      {kind: 'tool', at: '2026-01-01T10:00:02.000Z', toolId: 't1', toolName: 'Bash', title: 'Run tests', text: 'npm test'},
      {kind: 'result', at: '2026-01-01T10:00:04.000Z', toolId: 't1', failed: true, text: '1 failed'},
    ])
  })

  it('shows API errors with their retry and no request details', () => {
    const [error] = fromClaude(c.apiError())
    expect(error).toMatchObject({kind: 'error', text: 'The model API returned an error (HTTP 529); retry 2 of 10.'})
    expect(JSON.stringify(error)).not.toContain(SECRET)
    expect(fromClaude(c.reply('API Error: overloaded', 1, {isApiErrorMessage: true}))[0].kind).toBe('error')
  })

  it('separates summaries, slash commands, interruptions, images and subagents from prompts', () => {
    expect(fromClaude(c.prompt('earlier work', 0, {isCompactSummary: true}))[0].kind).toBe('summary')
    expect(fromClaude(c.prompt('<command-name>/review</command-name><command-args>42</command-args>'))[0]).toMatchObject({kind: 'prompt', text: '/review 42'})
    expect(fromClaude(c.prompt('<local-command-stdout>ok</local-command-stdout>'))).toEqual([])
    expect(fromClaude({...c.prompt(''), message: {role: 'user', content: [{type: 'text', text: '[Request interrupted by user]'}]}})[0].kind).toBe('notice')
    expect(fromClaude({...c.prompt(''), message: {role: 'user', content: [{type: 'image', source: {media_type: 'image/png', data: 'AAAA'}}]}})[0]).toMatchObject({kind: 'prompt', text: '[image]'})
    expect(fromClaude(c.prompt('look for x', 0, {isSidechain: true}))[0].subagent).toBe(true)
  })

  it('drops system context, thinking and unknown lines', () => {
    expect(
      fromClaude(
        {type: 'attachment', data: 'x'},
        c.prompt('injected', 0, {isMeta: true}),
        {...c.reply(''), message: {role: 'assistant', content: [{type: 'thinking', thinking: 'private'}]}},
        null, 'text', 7, [], {type: 'user'},
      ),
    ).toEqual([])
    expect(fromClaude(c.prompt('hi <system-reminder>CLAUDE.md</system-reminder>'))[0].text).toBe('hi')
  })
})

describe('Codex activity', () => {
  it('detects a failed Codex result after an image or another text block', () => {
    const result = fromCodex(x.result('c1', [
      {type: 'input_image', image_url: 'data:image/png;base64,AA=='},
      {type: 'input_text', text: 'Rendering'},
      {type: 'input_text', text: 'Exit code: 2\nOutput:\nMissing file'},
    ]))
    expect(result[0]).toMatchObject({kind: 'result', toolId: 'c1', failed: true})
  })

  it('reads prompts, replies, tool calls and results, and drops its context', () => {
    expect(
      fromCodex(
        x.meta(),
        x.prompt('<environment_context>secret setup</environment_context>'),
        x.prompt('add a test', 1),
        x.tool('c1', 'exec_command', {cmd: 'ls -la'}, 2),
        x.result('c1', 'Exit code: 0\nWall time: 1s\nOutput:\nExit code: 9', 3),
        x.reply('Done.', 4),
      ).map(({kind, text, failed}) => ({kind, text, failed})),
    ).toEqual([
      {kind: 'prompt', text: 'add a test', failed: undefined},
      {kind: 'tool', text: 'ls -la', failed: undefined},
      {kind: 'result', text: 'Exit code: 0\nWall time: 1s\nOutput:\nExit code: 9', failed: undefined},
      {kind: 'reply', text: 'Done.', failed: undefined},
    ])
  })

  it.each([
    ['header', 'Exit code: 1\nWall time: 1s\nOutput:\nno', true],
    ['unified exec header', 'Chunk ID: a\nProcess exited with code 2\nOutput:\nno', true],
    ['metadata', JSON.stringify({output: 'no', metadata: {exit_code: 1}}), true],
    ['patch failure', 'apply_patch verification failed: no such line', true],
    ['success metadata', JSON.stringify({output: 'Exit code: 1', metadata: {exit_code: 0}}), false],
    ['plain output', 'all good\nExit code: 1', false],
  ])('finds failures from the %s', (_name, output, failed) => {
    expect(fromCodex(x.result('c1', output))[0].failed === true).toBe(failed)
  })

  it('shows stream errors and interrupted turns', () => {
    expect(fromCodex(x.event({type: 'stream_error', message: `retrying 1/5 key ${SECRET}`}))[0]).toMatchObject({kind: 'error', text: 'retrying 1/5 key [REDACTED]'})
    expect(fromCodex(x.event({type: 'turn_aborted'}))[0].kind).toBe('notice')
    expect(fromCodex(x.event({type: 'agent_message', message: 'repeat'}))).toEqual([])
  })
})

describe('masking', () => {
  it('masks secrets in prompts, commands, nested inputs, keys and output', () => {
    const activities = [
      ...fromClaude(
        c.prompt(`key ${SECRET}`),
        c.tool('t1', 'Bash', {command: `API_KEY=${SECRET} run`}),
        c.tool('t2', 'Call', {deep: [{password: 'hunter2hunter2', [SECRET]: 1}]}),
        c.tool('t3', 'Call', {command: ['curl', '-H', 'Authorization: Bearer', 'opaque-value-123']}),
        c.tool('t4', 'Call', {args: ['-H', 'X-Api-Key:', 'split-value-456', 'https://example.test/kept']}),
        c.result('t1', `-----BEGIN PRIVATE KEY-----\nAAAABBBB`),
      ),
      ...fromCodex(x.tool('c1', 'exec', {env: {token: 'plain-value'}}), x.result('c1', `Bearer ${SECRET}`)),
    ]
    const stored = JSON.stringify(activities)
    for (const secret of [SECRET, 'hunter2hunter2', 'opaque-value-123', 'split-value-456', 'AAAABBBB', 'plain-value']) expect(stored).not.toContain(secret)
    expect(activities).toHaveLength(8)
    expect(stored).toContain('https://example.test/kept')
  })

  it('keeps a line that masking the raw JSON would break', () => {
    expect(fromClaude(c.tool('t1', 'Grep', {pattern: 'TOKEN=', path: 'src'}))).toHaveLength(1)
  })

  it('shortens long text only after masking it', () => {
    const [activity] = fromClaude(c.prompt(`${'a '.repeat(MAX_TEXT_CHARS / 2 - 5)}${SECRET}`))
    expect(activity.truncated).toBeUndefined()
    expect(activity.text.endsWith('[REDACTED]')).toBe(true)
    expect(fromClaude(c.prompt('b'.repeat(MAX_TEXT_CHARS + 1)))[0]).toMatchObject({truncated: true, text: 'b'.repeat(MAX_TEXT_CHARS)})
  })
})

describe('timeline', () => {
  it('joins results to calls and counts failures once', () => {
    const timeline = createTimeline()
    const activities = fromClaude(
      c.prompt('one', 0),
      c.tool('t1', 'Bash', {command: 'a'}, 1),
      c.tool('t2', 'Bash', {command: 'b'}, 1),
      c.result('t2', 'bad', 3, true),
      c.apiError(4),
      c.prompt('two', 5),
      c.result('t1', 'late', 6),
      c.tool('t3', 'Bash', {command: 'c'}, 7),
    )
    const changes = activities.map((activity, seq) => timeline.add({...activity, seq}))
    expect(changes[3].items[0].item.tool).toMatchObject({state: 'failed', durationMs: 2000})
    // Still open when the next prompt came, then answered late.
    expect(changes[5].items[0].item).toBe(changes[1].items[0].item)
    expect(changes[1].items[0].item.tool?.state).toBe('done')
    expect(timeline.totals()).toMatchObject({turns: 2, tools: 3, failures: 2, running: 1})
  })

  it('has a place for activity before the first prompt, and for results without a call', () => {
    const timeline = createTimeline()
    const {turn, items} = timeline.add({seq: 1, kind: 'result', text: 'x', toolId: 'gone', failed: true})
    expect(turn?.prompt).toBeUndefined()
    expect(items).toHaveLength(1)
    expect(timeline.totals().failures).toBe(1)
  })

  it('formats durations', () => {
    expect([5, 1500, 65_000, 3_900_000].map(formatDuration)).toEqual(['5 ms', '1.5 s', '1 min 5 s', '1 h 5 min'])
  })
})
