import {spawn} from 'node:child_process'
import {createServer} from 'node:http'
import {fileURLToPath} from 'node:url'
import {expect, it} from 'vitest'

const json = (status: number, body: unknown) => ({status, body})

const serve = async (
  route: (url: string) => {status: number; body: unknown},
) => {
  const server = createServer((req, res) => {
    const {status, body} = route(req.url ?? '')
    res.writeHead(status, {'content-type': 'application/json'})
    res.end(JSON.stringify(body))
  })
  await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No address')
  return {server, baseUrl: `http://127.0.0.1:${address.port}`}
}

const runGet = (baseUrl: string, skillId: string) =>
  new Promise<{code: number | null; stderr: string}>((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL('../../dist/index.js', import.meta.url)),
        'skills',
        'get',
        skillId,
      ],
      {
        env: {
          ...process.env,
          ASSETHUB_API_BASE_URL: baseUrl,
          ASSETHUB_API_KEY: 'test-key',
          ASSETHUB_CLI_CONFIG: '/tmp/nonexistent-assethub-skill-config.json',
        },
      },
    )
    let stderr = ''
    child.stderr.on('data', chunk => {
      stderr += chunk
    })
    child.once('error', reject)
    child.once('close', code => done({code, stderr}))
    child.stdin.end()
  })

const forbidden = json(403, {
  success: false,
  error: {code: 'WORKSPACE_SKILL_FORBIDDEN', message: 'Workspace Skill access is denied'},
})
const emptyList = json(200, {success: true, data: {items: [], nextCursor: null}})

it('points a team skill id at skills pull instead of the step-skill 403', async () => {
  const {server, baseUrl} = await serve(url => {
    if (url.startsWith('/api/v2/workspace-skills/packages/rock-method'))
      return json(200, {
        success: true,
        data: {skillId: 'rock-method', revision: 8, author: 'sam', files: {}},
      })
    if (url.startsWith('/api/v2/workspace-skills/rock-method')) return forbidden
    return emptyList
  })
  try {
    const result = await runGet(baseUrl, 'rock-method')
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('rock-method is a team skill (rev 8, saved by sam)')
    expect(result.stderr).toContain('assethub skills pull')
    expect(result.stderr).not.toContain('WORKSPACE_SKILL_FORBIDDEN')
  } finally {
    server.close()
  }
})

it('keeps the original error when the id is not a team skill either', async () => {
  const {server, baseUrl} = await serve(url => {
    if (url.startsWith('/api/v2/workspace-skills/packages/'))
      return json(404, {success: false, error: {code: 'NOT_FOUND', message: 'Team skill not found'}})
    if (url.startsWith('/api/v2/workspace-skills/missing')) return forbidden
    return emptyList
  })
  try {
    const result = await runGet(baseUrl, 'missing')
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('WORKSPACE_SKILL_FORBIDDEN')
  } finally {
    server.close()
  }
})
