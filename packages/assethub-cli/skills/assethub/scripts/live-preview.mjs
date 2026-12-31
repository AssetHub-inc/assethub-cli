#!/usr/bin/env node
/**
 * Live local preview of the coding-agent session that runs this script.
 *
 *   check            Can this session be previewed? Records and starts nothing.
 *   start --agreed   Preview it until stopped. Keep it running in the background.
 *   stop             Stop the preview of this session.
 *
 * Each prints JSON lines. The preview itself is `assethub agent dev`; this finds
 * the one transcript that belongs to this session, by its exact id and folder,
 * and refuses rather than guess. The preview link is never printed: what this
 * prints ends up in the conversation. It has no dependencies because the skill
 * is installed as plain files.
 */
import {execFile, spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {delimiter, join, resolve} from 'node:path'

const {env} = process
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const HEAD_BYTES = 1024 * 1024
const READY_MS = 30_000
const POLL_MS = 250
/** A running preview touches its state file at every poll. */
const STALE_MS = 15_000
const STOP_MS = 5_000
const LINK = /http:\/\/127\.0\.0\.1:\d+\/\S*/

const print = result => process.stdout.write(`${JSON.stringify(result)}\n`)
const wait = ms => new Promise(done => setTimeout(done, ms))

/** A reason the preview is not possible here; the task itself is unaffected. */
class Unavailable extends Error {}

// ── Which session is this? ───────────────────────────────────────────

const currentSession = () => {
  const codex = env.CODEX_THREAD_ID?.trim()
  const claude = env.CLAUDE_CODE_SESSION_ID?.trim()
  // One agent started from the other inherits its id, so neither can be trusted.
  if (codex && (claude || env.CLAUDECODE)) throw new Unavailable('ambiguous_session')
  const id = codex || claude
  if (!id || !UUID.test(id)) throw new Unavailable('no_session_id')
  return {client: codex ? 'codex' : 'claude', id: id.toLowerCase()}
}

const readHead = path => {
  const file = openSync(path, 'r')
  try {
    const buffer = Buffer.alloc(HEAD_BYTES)
    let length = 0
    for (;;) {
      const read = readSync(file, buffer, length, HEAD_BYTES - length, null)
      length += read
      if (read === 0 || length === HEAD_BYTES) break
    }
    return buffer.toString('utf8', 0, length).split('\n')
  } finally {
    closeSync(file)
  }
}

const parse = line => {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

/** The id and folder a transcript records for itself. Nothing else in it is used. */
const identity = (client, path) => {
  const lines = readHead(path)
  if (client === 'codex') {
    // Only the first line: a forked conversation repeats its parent's further down.
    const first = parse(lines[0])
    if (first?.type !== 'session_meta' || first.payload?.source?.subagent) return undefined
    return {id: first.payload?.id, cwd: first.payload?.cwd}
  }
  const entry = lines.map(parse).find(line => line?.sessionId && line.cwd)
  return entry && {id: entry.sessionId, cwd: entry.cwd}
}

const list = (dir, options) => {
  try {
    return readdirSync(dir, options)
  } catch {
    return []
  }
}

const sameFolder = (a, b) => {
  try {
    return realpathSync(a) === realpathSync(b)
  } catch {
    return false
  }
}

const findTranscript = ({client, id}) => {
  const root = client === 'codex'
    ? join(env.CODEX_HOME?.trim() || join(homedir(), '.codex'), 'sessions')
    : join(env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude'), 'projects')
  const found = client === 'codex'
    ? list(root, {recursive: true})
      .filter(name => /(?:^|[\\/])rollout-[^\\/]*$/.test(name) && name.toLowerCase().endsWith(`-${id}.jsonl`))
      .map(name => join(root, name))
    : list(root).map(project => join(root, project, `${id}.jsonl`)).filter(path => existsSync(path))
  if (found.length === 0) throw new Unavailable('transcript_not_found')
  if (found.length > 1) throw new Unavailable('ambiguous_session')
  const [path] = found
  const own = statSync(path).isFile() ? identity(client, path) : undefined
  if (typeof own?.id !== 'string' || own.id.toLowerCase() !== id) throw new Unavailable('session_mismatch')
  if (typeof own.cwd !== 'string' || !sameFolder(own.cwd, process.cwd())) throw new Unavailable('folder_mismatch')
  return realpathSync(path)
}

// ── Does the installed CLI have the preview? ─────────────────────────

/** How to run `assethub` without a shell; on Windows that means finding what the npm shim starts. */
const cliCommand = () => {
  if (process.platform !== 'win32') return ['assethub']
  const entry = (env.PATH ?? env.Path ?? '')
    .split(delimiter)
    .filter(dir => dir && existsSync(join(dir, 'assethub.cmd')))
    .flatMap(dir => [join(dir, 'node_modules'), ...(/[\\/]\.bin$/i.test(dir) ? [resolve(dir, '..')] : [])])
    .map(root => join(root, '@assethub', 'cli', 'dist', 'index.js'))
    .find(path => existsSync(path))
  if (!entry || !existsSync(entry)) throw new Unavailable('cli_not_found')
  return [process.execPath, entry]
}

/**
 * Reads `--help`, which every version answers without network or writes. An
 * older CLI must never be sent `agent dev`: it would sign in and check for
 * updates before finding out that it does not know the command.
 */
const supportedCli = async () => {
  const [file, ...args] = cliCommand()
  const help = await new Promise((done, fail) => {
    execFile(file, [...args, '--help'], {timeout: 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true}, (error, stdout) =>
      error ? fail(new Unavailable(error.code === 'ENOENT' ? 'cli_not_found' : 'cli_failed')) : done(stdout))
  })
  const usage = help.split('\n').find(line => /^\s*assethub agent dev(?:\s|$)/.test(line)) ?? ''
  if (!['--file', '--yes', '--client'].every(flag => usage.includes(flag))) throw new Unavailable('cli_without_preview')
  return [file, ...args]
}

// ── One preview per session ──────────────────────────────────────────

const statePaths = ({client, id}) => {
  const dir = join(resolve(env.ASSETHUB_CLI_HOME || homedir()), '.assethub', 'live-preview')
  return {dir, state: join(dir, `${client}-${id}.json`), output: join(dir, `${client}-${id}.log`)}
}

const read = path => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

const isRunning = ({state}) => {
  try {
    return Date.now() - statSync(state).mtimeMs < STALE_MS
  } catch {
    return false
  }
}

/** False when another start owns this session. */
const claim = (paths, token) => {
  mkdirSync(paths.dir, {recursive: true, mode: 0o700})
  chmodSync(paths.dir, 0o700)
  // Never unlink a concurrent claimant when the path was initially absent.
  if (existsSync(paths.state)) {
    if (isRunning(paths)) return false
    rmSync(paths.state, {force: true})
  }
  try {
    writeFileSync(paths.state, token, {flag: 'wx', mode: 0o600})
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
}

const start = async (noOpen = false) => {
  const session = currentSession()
  const paths = statePaths(session)
  if (isRunning(paths)) return print({status: 'already_running'})
  const transcript = findTranscript(session)
  const [file, ...args] = await supportedCli()
  const token = randomUUID()
  if (!claim(paths, token)) return print({status: 'already_running'})

  let child
  let live = false
  let exited = false
  let stopping = false
  const stopChild = () => {
    stopping = true
    if (!child || exited) return
    child.kill('SIGTERM')
    setTimeout(() => exited || child.kill('SIGKILL'), STOP_MS).unref()
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stopChild)

  try {
    rmSync(paths.output, {force: true})
    const output = openSync(paths.output, 'wx', 0o600)
    let failure
    try {
      const preview = [...args, 'agent', 'dev', '--file', transcript, '--client', session.client, '--yes']
      if (noOpen) preview.push('--no-open')
      child = spawn(file, preview, {
        env: {...env, ASSETHUB_PREVIEW_SESSION: session.id},
        stdio: ['pipe', output, output],
        windowsHide: true,
      })
    } finally {
      closeSync(output)
    }
    child.on('error', error => {
      failure = error.message
      exited = true
    })
    child.on('exit', () => {
      exited = true
    })
    if (stopping) stopChild()
    const deadline = Date.now() + READY_MS
    while (!exited) {
      // `stop` removes the state file; a newer start replaces what is in it.
      if (!stopping && read(paths.state) !== token) stopChild()
      if (!stopping) utimesSync(paths.state, new Date(), new Date())
      if (!live && !stopping) {
        if (LINK.test(read(paths.output) ?? '')) {
          live = true
          print({status: 'live', privateOutput: paths.output})
        } else if (Date.now() > deadline) {
          failure = 'The preview did not become ready.'
          stopChild()
        }
      }
      await wait(POLL_MS)
    }
    if (live || (stopping && !failure)) return print({status: 'stopped'})
    failure ??= (read(paths.output) ?? '').replace(new RegExp(LINK, 'g'), '[private link]').trim().slice(0, 300)
    print({status: 'failed', reason: failure || 'The preview ended before it was ready.'})
    process.exitCode = 1
  } finally {
    if (child && !exited) child.kill('SIGKILL')
    // The output holds the private link. Leave both files to a newer owner.
    const owner = read(paths.state)
    if (owner === undefined || owner === token) {
      rmSync(paths.output, {force: true})
      rmSync(paths.state, {force: true})
    }
  }
}

const stop = async () => {
  const paths = statePaths(currentSession())
  const running = isRunning(paths)
  rmSync(paths.state, {force: true})
  if (!running && !existsSync(paths.output)) {
    return print({status: 'not_running'})
  }
  const deadline = Date.now() + STOP_MS * 2
  while (existsSync(paths.output) && Date.now() < deadline) await wait(POLL_MS)
  if (!existsSync(paths.output)) return print({status: 'stopped'})
  print({status: 'failed', reason: 'The preview did not confirm that it stopped. End its background command.'})
  process.exitCode = 1
}

const main = async ([command, ...rest]) => {
  if (command === 'check' && rest.length === 0) {
    const session = currentSession()
    if (isRunning(statePaths(session))) return print({status: 'already_running'})
    findTranscript(session)
    await supportedCli()
    return print({status: 'ready'})
  }
  // The flag is the caller's statement that the person agreed; nothing here can check it.
  if (command === 'start' && rest[0] === '--agreed') {
    if (rest.length === 1) return start()
    if (rest.length === 2 && rest[1] === '--no-open') return start(true)
  }
  if (command === 'stop' && rest.length === 0) return stop()
  throw new Error('Use: live-preview.mjs check | start --agreed [--no-open] | stop. Start only after the person agreed to record this session.')
}

main(process.argv.slice(2)).catch(error => {
  if (error instanceof Unavailable) return print({status: 'unavailable', reason: error.message})
  print({status: 'failed', reason: error.message})
  process.exitCode = 1
})
