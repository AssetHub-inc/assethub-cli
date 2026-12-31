// `assethub agent dev`: record one Claude Code or Codex session on this
// computer, with the person's consent, and show it live in the browser.
// It needs no login or hooks and makes no request to AssetHub. Session hooks
// (../hooks) are separate: where they are set up, they upload as they always do.

import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {basename, join, resolve} from 'node:path'
import {parseArgs} from 'node:util'

import {cliHome} from '../agentSetup.js'
import {openInBrowser} from '../browserLogin.js'
import type {HookClient} from '../hooks/types.js'
import {confirmNo, promptLine} from '../setupCommand.js'
import {clip, sanitizeText} from './activity.js'
import {type TranscriptFile, discoverTranscripts, inspectTranscript} from './discover.js'
import {createRecorder} from './recorder.js'
import {type ActivityViewer, startActivityServer} from './server.js'
import {agentDevRoot, openActivityStore} from './store.js'

/** Increment when the served connection, timeline or event contract becomes incompatible. */
export const AGENT_DEV_VIEWER_PROTOCOL = 1

export type AgentDevDeps = {
  home?: string
  cwd?: string
  env?: NodeJS.ProcessEnv
  interactive?: boolean
  prompt?: (question: string) => Promise<string>
  confirm?: (question: string) => Promise<boolean>
  openBrowser?: (url: string) => Promise<void> | void
  /** Messages for the person; the link goes to `writeLink`. */
  write?: (text: string) => void
  writeLink?: (text: string) => void
  /** Folder with the compiled viewer scripts; the tests point it at dist. */
  scriptDir?: string
  /** A trusted host may supply its own built presentation. Never read this from a transcript or the working directory. */
  viewer?: ActivityViewer
}

export const AGENT_DEV_USAGE = `Usage: assethub agent dev [--file <transcript.jsonl> [--yes]] [--client claude|codex] [--no-open]

Records one Claude Code or Codex session on this computer and shows it live in
your browser. No login or hooks are needed. This command uploads nothing, but
session hooks you set up separately can still upload the same session.

  (no options)      Choose from the sessions started in this folder.
  --file <path>     Record this transcript instead.
  --client <name>   Only list claude or codex sessions. With --file, says which
                    agent writes a transcript that is still empty.
  --yes             Agree to record the --file transcript without being asked.
  --no-open         Print the link and do not open a browser.

Press Ctrl+C to stop.
`

const MAX_CHOICES = 10
const CLIENT_NAME: Record<HookClient, string> = {claude: 'Claude Code', codex: 'Codex'}

let activeStop: AbortController | undefined

/** Ctrl+C: stop recording cleanly. False when nothing is running, or it was already asked to stop. */
export const stopActiveAgentDev = (): boolean => {
  if (!activeStop) return false
  activeStop.abort()
  activeStop = undefined
  return true
}

// File names and session ids are not ours: they must not move the cursor,
// recolor the terminal or reverse the text around them.
const TERMINAL_CONTROLS = /[\p{Cc}\p{Cf}]/gu
const forTerminal = (text: string): string => text.replace(TERMINAL_CONTROLS, '?')

const formatSize = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

const formatAge = (date: Date): string => {
  const minutes = Math.floor((Date.now() - date.getTime()) / 60_000)
  if (minutes < 1) return 'active just now'
  if (minutes < 60) return `active ${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `active ${hours} h ago` : `active ${Math.floor(hours / 24)} days ago`
}

const describe = (file: TranscriptFile): string =>
  forTerminal(
    `${CLIENT_NAME[file.client]}, ${formatAge(file.modifiedAt)}, ${formatSize(file.size)}, session ${file.sessionId ?? basename(file.path, '.jsonl')}`,
  )

const parseOptions = (args: string[]): {file?: string; client?: HookClient; yes: boolean; open: boolean} => {
  const {values} = parseArgs({
    args,
    options: {
      file: {type: 'string'},
      client: {type: 'string'},
      yes: {type: 'boolean', default: false},
      'no-open': {type: 'boolean', default: false},
    },
  })
  const {client} = values
  if (client !== undefined && client !== 'claude' && client !== 'codex') throw new Error('--client must be claude or codex.')
  if (values.file !== undefined && !values.file.trim()) throw new Error('--file needs a path.')
  // Consent is for one known session, never for whichever one happens to be found.
  if (values.yes && values.file === undefined) throw new Error('--yes needs --file: name the one session you agree to record.')
  return {file: values.file, client, yes: values.yes, open: !values['no-open']}
}

const chooseTranscript = async (
  files: TranscriptFile[],
  cwd: string,
  write: (text: string) => void,
  prompt: (question: string) => Promise<string>,
): Promise<TranscriptFile> => {
  const shown = files.slice(0, MAX_CHOICES)
  write(`Sessions started in ${forTerminal(cwd)}:\n`)
  shown.forEach((file, index) => write(`  ${index + 1}) ${describe(file)}\n`))
  if (files.length > shown.length) write(`  (${files.length - shown.length} older sessions not listed; use --file)\n`)
  const answer = (await prompt(`Which session do you want to watch? [1-${shown.length}]: `)).trim()
  const chosen = /^\d+$/.test(answer) ? shown[Number(answer) - 1] : undefined
  if (!chosen) throw new Error('No session chosen. Nothing was recorded.')
  return chosen
}

// A private temporary redirect keeps the launch code out of process listings.
export const openLocalPreview = async (url: string, launch = openInBrowser): Promise<void> => {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/#launch=[A-Za-z0-9_-]+$/.test(url)) throw new Error('Invalid preview URL')
  const dir = await mkdtemp(join(tmpdir(), 'assethub-preview-'))
  const page = join(dir, 'open.html')
  try {
    await writeFile(page, `<meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${url}">`, {mode: 0o600, flag: 'wx'})
    await launch(pathToFileURL(page).href)
  } finally {
    setTimeout(() => void rm(dir, {recursive: true, force: true}).catch(() => {}), 30_000).unref()
  }
}

/** Record the agreed transcript and serve the viewer until `signal`. */
const recordAndShow = async (
  transcript: TranscriptFile,
  {home, open, write, writeLink, signal}: {
    home: string
    open: boolean
    write: (text: string) => void
    writeLink: (text: string) => void
    signal: AbortSignal
  },
  deps: Pick<AgentDevDeps, 'openBrowser' | 'scriptDir' | 'viewer'>,
): Promise<void> => {
  const store = await openActivityStore({
    home,
    client: transcript.client,
    transcriptPath: transcript.path,
    fileId: transcript.fileId,
    sessionId: transcript.sessionId,
  })
  try {
    if (signal.aborted) return
    let update = (): void => {}
    const recorder = createRecorder({
      path: transcript.path,
      client: transcript.client,
      expectedFileId: transcript.fileId,
      sessionId: transcript.sessionId,
      store,
      onChange: () => update(),
    })
    const project = transcript.cwd?.split(/[\\/]/).filter(Boolean).at(-1)
    const server = await startActivityServer({
      store,
      status: recorder.status,
      scriptDir: deps.scriptDir,
      viewer: deps.viewer,
      session: {
        client: transcript.client,
        ...(transcript.sessionId ? {sessionId: clip(sanitizeText(transcript.sessionId), 100).text} : {}),
        ...(project ? {project: clip(sanitizeText(project), 100).text} : {}),
      },
    })
    update = server.update
    try {
      if (signal.aborted) return
      recorder.start()
      write(
        open
          ? 'Opening the live activity in your browser. If it does not open, use this link:\n'
          : 'Open this link in a browser on this computer:\n',
      )
      writeLink(`${server.url}\n`)
      write('Keep the link private: it shows this session while the command runs.\nPress Ctrl+C to stop.\n')
      if (open && !signal.aborted) await Promise.resolve((deps.openBrowser ?? openLocalPreview)(server.launchUrl)).catch(() => {})
      if (!signal.aborted) await new Promise<void>(done => signal.addEventListener('abort', () => done(), {once: true}))
    } finally {
      await recorder.stop()
      await server.close()
    }
    write(`Recording stopped. It is saved in ${forTerminal(store.path)}\n`)
  } finally {
    store.close()
  }
}

/** `args` is what follows `agent dev`. */
export const commandAgentDev = async (args: string[], deps: AgentDevDeps = {}): Promise<void> => {
  const writeLink = deps.writeLink ?? ((text: string) => void process.stdout.write(text))
  if (args.includes('--help')) return writeLink(AGENT_DEV_USAGE)
  const options = parseOptions(args)
  const env = deps.env ?? process.env
  const home = deps.home ?? cliHome()
  const cwd = deps.cwd ?? process.cwd()
  const write = deps.write ?? ((text: string) => void process.stderr.write(text))
  const interactive = deps.interactive ?? Boolean(process.stdin.isTTY && process.stderr.isTTY)
  if (!interactive && !options.yes)
    throw new Error(
      'Recording a session needs your agreement. Run this in a terminal, or name the session with --file <transcript.jsonl> --yes.',
    )

  let transcript: TranscriptFile
  if (options.file !== undefined) {
    transcript = await inspectTranscript(resolve(cwd, options.file), options.client)
  } else {
    const files = await discoverTranscripts({
      cwd,
      client: options.client,
      claudeDir: env.CLAUDE_CONFIG_DIR?.trim() || join(home, '.claude'),
      codexDir: env.CODEX_HOME?.trim() || join(home, '.codex'),
    })
    if (files.length === 0)
      throw new Error(
        'No Claude Code or Codex session was started in this folder. Start one here, or name a transcript with --file <transcript.jsonl>.',
      )
    transcript = await chooseTranscript(files, cwd, write, deps.prompt ?? promptLine)
  }

  const supervised = env.ASSETHUB_PREVIEW_SESSION
  if (supervised && transcript.sessionId?.toLowerCase() !== supervised)
    throw new Error('Session changed before recording. Nothing was recorded.')

  if (!options.yes) {
    write(
      `\nRecord this one session?\n  ${describe(transcript)}\n  ${forTerminal(transcript.path)}\n\n` +
        'Its prompts, replies, tool calls and tool output are copied, from the start of the session\n' +
        `and until you press Ctrl+C, to ${forTerminal(agentDevRoot(home))} on this computer.\n` +
        'This command uploads nothing. Session hooks you set up separately (assethub hooks) can still\n' +
        'upload this session; your answer here does not change them.\n' +
        'Recognised secrets are masked, but masking cannot catch everything.\n' +
        'The recording stays there until you delete it.\n',
    )
    if (!(await (deps.confirm ?? confirmNo)('Record it?'))) {
      write('Nothing was recorded.\n')
      return
    }
  }

  // Only from here on: a signal at one of the questions above just ends the command.
  const stop = new AbortController()
  const {signal} = stop
  const onSignal = (): void => stop.abort()
  // The skill keeps this pipe open. Even SIGKILL of the helper closes it.
  if (supervised) {
    process.stdin.once('end', onSignal)
    process.stdin.resume()
    if (process.stdin.readableEnded) stop.abort()
  }
  activeStop = stop
  process.once('SIGTERM', onSignal)
  process.once('SIGHUP', onSignal)
  try {
    await recordAndShow(transcript, {home, open: options.open, write, writeLink, signal}, deps)
  } finally {
    if (supervised) {
      process.stdin.off('end', onSignal)
      process.stdin.pause()
    }
    process.off('SIGTERM', onSignal)
    process.off('SIGHUP', onSignal)
    if (activeStop === stop) activeStop = undefined
  }
}
