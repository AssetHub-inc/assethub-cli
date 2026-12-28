// Synthetic Claude Code and Codex sessions for the `assethub agent dev` tests.

import {fileURLToPath} from 'node:url'

/** The browser scripts exist only after a build. */
export const SCRIPT_DIR = fileURLToPath(new URL('../../dist/agentDev', import.meta.url))

export const SECRET = 'ah_live_abcdef1234567890' // gitleaks:allow

export const jsonl = (...entries: unknown[]): string => entries.map(entry => `${JSON.stringify(entry)}\n`).join('')

const at = (second: number): string => new Date(Date.UTC(2026, 0, 1, 10, 0, second)).toISOString()

/** `session` builds the entries of one session started in `cwd`. */
export const claude = (cwd: string, sessionId = '11111111-aaaa-4bbb-8ccc-000000000001') => {
  const entry = (type: string, second: number, content: unknown, extra: object = {}): object => ({
    type, sessionId, cwd, timestamp: at(second), message: {role: type, content}, ...extra,
  })
  return {
    sessionId,
    prompt: (text: string, second = 0, extra: object = {}) => entry('user', second, text, extra),
    reply: (text: string, second = 0, extra: object = {}) => entry('assistant', second, [{type: 'text', text}], extra),
    tool: (id: string, name: string, input: object, second = 0) => entry('assistant', second, [{type: 'tool_use', id, name, input}]),
    result: (id: string, content: unknown, second = 0, failed = false) =>
      entry('user', second, [{type: 'tool_result', tool_use_id: id, content, ...(failed ? {is_error: true} : {})}]),
    apiError: (second = 0) => ({
      type: 'system', subtype: 'api_error', sessionId, cwd, timestamp: at(second),
      error: {status: 529, headers: {authorization: SECRET}}, retryAttempt: 2, maxRetries: 10,
    }),
  }
}

export const codex = (cwd: string, sessionId = '22222222-aaaa-4bbb-8ccc-000000000002') => {
  const line = (type: string, payload: object, second = 0): object => ({type, timestamp: at(second), payload})
  return {
    sessionId,
    meta: () => line('session_meta', {id: sessionId, cwd, base_instructions: 'You are Codex.'}),
    prompt: (text: string, second = 0) => line('response_item', {type: 'message', role: 'user', content: [{type: 'input_text', text}]}, second),
    reply: (text: string, second = 0) => line('response_item', {type: 'message', role: 'assistant', content: [{type: 'output_text', text}]}, second),
    tool: (id: string, name: string, input: object, second = 0) =>
      line('response_item', {type: 'function_call', call_id: id, name, arguments: JSON.stringify(input)}, second),
    result: (id: string, output: unknown, second = 0) => line('response_item', {type: 'function_call_output', call_id: id, output}, second),
    event: (payload: object, second = 0) => line('event_msg', payload, second),
  }
}

export const until = async (check: () => unknown, what = 'condition'): Promise<void> => {
  const deadline = Date.now() + 10_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
