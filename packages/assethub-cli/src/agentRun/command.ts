// `assethub agent <subcommand>`: a coding agent runs a saved Agent Builder
// agent and reports each step (internal). A person approves review steps on the
// web; there is deliberately no command for that here.
import {createHash, randomUUID} from 'node:crypto'
import {mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {basename, dirname, join, resolve} from 'node:path'
import {AssetHubApiError} from '@assethub/api-client'

import {personalAccount, resolveAuth} from '../cli/auth.js'
import {UUID_PATTERN, type CommandContext, type Flags} from '../cli/types.js'
import {redactText} from '../hooks/redact.js'
import {
  findRunDir,
  makeRunDir,
  makeRunsDir,
  readRunFile,
  runFileFrom,
  runsDir,
  writeAtomic,
  writeBrief,
  writeRunFile,
  type RunFile,
} from './files.js'
import {parseResults, standing, standingLines} from './evaluate.js'
import {pictureExtension, readPicture} from './pictures.js'
import {api, append, flush, isRefusal, isSignIn, readOutbox, withLock, type Entry, type EvaluationResult, type Flush} from './outbox.js'
import {
  agentRunsPath,
  NOTE_LENGTH,
  PICTURES_PER_REPORT,
  TITLE_LENGTH,
  type ReportKind,
  type RunDetail,
  type RunSnapshot,
  type RunStatus,
  type Step,
  type Visibility,
} from './types.js'

export type AgentRunDeps = {
  cwd?: string
  home?: string
  env?: NodeJS.ProcessEnv
  write?: (text: string) => void
  writeErr?: (text: string) => void
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

const USAGE = `Usage (internal):
  assethub agent list --project <id> [--private]
  assethub agent run <agent-id> --project <id> [--private] --title <text> [--input <file>]... [--revision <n>] [--client claude|codex|other]
  assethub agent step <run-id> <step-id> start|done|fail|skip [--note <text>] [--picture <file>]...
  assethub agent note <run-id> <step-id> --note <text> [--picture <file>]...
  assethub agent evaluate <run-id> <step-id> --by check|ai --file <results.json>
  assethub agent wait <run-id> [--timeout <seconds>]   (exit 0 approved, 3 changes requested, 2 still waiting)
  assethub agent resume <run-id>
  assethub agent finish <run-id> [--failed | --cancel] --note <text>
  Every command takes --json and --profile <name>.`

const POLL_MS = 5000
const WAIT_SECONDS = 540
const BOOLEAN_FLAGS = new Set(['json', 'private', 'failed', 'cancel'])
const STEP_ACTIONS: Record<string, ReportKind> = {start: 'running', done: 'done', fail: 'failed', skip: 'skipped'}

const parse = (argv: string[]) => {
  const words: string[] = []
  const flags: Flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (!arg.startsWith('--')) {
      words.push(arg)
      continue
    }
    const [name, inline] = arg.slice(2).split(/=(.*)/s, 2) as [string, string?]
    let value: string | true = true
    // A value may start with "-" (a note), but not with another flag.
    if (inline !== undefined) value = inline
    else if (!BOOLEAN_FLAGS.has(name) && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('--')) value = argv[++i]!
    const previous = flags[name]
    flags[name] = previous === undefined ? value : [previous, value].flat().map(String)
  }
  return {words, flags}
}

const text = (flags: Flags, name: string): string | undefined => {
  const value = flags[name]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`--${name} takes one value`)
  return value
}
const many = (flags: Flags, name: string): string[] => {
  const value = flags[name]
  if (value === true) throw new Error(`--${name} takes a value`)
  return value === undefined || value === false ? [] : [value].flat()
}
const need = (value: string | undefined, what: string): string => {
  if (!value?.trim()) throw new Error(`Missing ${what}`)
  return value
}
const uuid = (value: string | undefined, what: string): string => {
  if (!value || !UUID_PATTERN.test(value)) throw new Error(`The ${what} must be a UUID`)
  return value.toLowerCase()
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What leaves this computer: no keys, no home folder, bounded. */
export const clean = (value: string, home: string, limit = NOTE_LENGTH): string => {
  const safe = redactText(value)
    .replace(new RegExp(`${escape(home)}(?![A-Za-z0-9_-])`, 'g'), '~')
    .trim()
  return safe.length > limit ? `${safe.slice(0, limit - 1)}…` : safe
}

type Picture = {bytes: Buffer; extension: string; name: string}

const picture = async (full: string, given: string, home: string): Promise<Picture> => {
  const bytes = await readPicture(full, given)
  return {bytes, extension: pictureExtension(bytes)!, name: clean(basename(full), home, TITLE_LENGTH)}
}

const readPictures = async (paths: string[], cwd: string, home: string) => {
  if (paths.length > PICTURES_PER_REPORT) throw new Error(`At most ${PICTURES_PER_REPORT} pictures per report`)
  const pictures: Picture[] = []
  for (const path of paths) pictures.push(await picture(resolve(cwd, path), path, home))
  return pictures
}

const detectClient = (env: NodeJS.ProcessEnv) => {
  if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX || env.CODEX_CI) return 'codex'
  return env.CLAUDECODE || env.CLAUDE_CODE_SESSION_ID ? 'claude' : 'other'
}

type Session = {
  auth: CommandContext['auth']
  cwd: string
  home: string
  env: NodeJS.ProcessEnv
  json: boolean
  now: () => number
  sleep: (ms: number) => Promise<void>
  write: (text: string) => void
  warn: (text: string) => void
  out: (human: string[], data: object) => void
  command: (rest: string) => string
}

const stamp = (s: Session) => new Date(s.now()).toISOString()

const readDetail = async (s: Session, runId: string) =>
  api<RunDetail>(s.auth, 'GET', `${agentRunsPath}/${runId}`)

const workspaceId = async (s: Session): Promise<string | undefined> =>
  s.auth.workspaceId ?? (await personalAccount(s.auth))?.workspaces.find(w => w.active)?.id

const runUrl = async (s: Session, detail: RunDetail): Promise<string> => {
  const origin = s.auth.baseUrl.replace(/\/+$/, '')
  const workspace = await workspaceId(s)
  const scope = detail.private ? '' : '&scope=organization'
  const page = `${origin}/production-agents?view=project${scope}&run=${detail.id}`
  return workspace
    ? `${page}#account/${workspace}/${detail.projectId}/agents/@library/agents/saved-${detail.agentId}`
    : page
}

/** Keep run.json current: the hook reads its status and time. */
const touch = async (s: Session, dir: string, status?: RunStatus) => {
  const run = await readRunFile(dir)
  if (run) await writeRunFile(dir, {...run, status: status ?? run.status, updatedAt: stamp(s)})
}

const showStep = (
  s: Session,
  runId: string,
  step: Pick<Step, 'id' | 'title' | 'instruction' | 'mode'>,
  started = false,
): string[] => [
  `Step ${step.id}: ${step.title} (${step.mode})`,
  step.instruction || '(no instruction)',
  step.mode === 'skip'
    ? `Report: ${s.command(`agent step ${runId} ${step.id} skip --note "<why>"`)}`
    : `Report: ${started ? '' : `${s.command(`agent step ${runId} ${step.id} start`)}, then `}${s.command(`agent step ${runId} ${step.id} done --note "<what was made>" --picture <file>`)}`,
]

const warnFlush = (s: Session, runId: string, result: Flush) => {
  for (const {entry, error} of result.refused) {
    const code = error instanceof AssetHubApiError ? `${error.code}: ` : ''
    s.warn(`Refused and dropped: ${entry.kind}${entry.stepId ? ` of step ${entry.stepId}` : ''}. ${code}${error.message}`)
    const open = error instanceof AssetHubApiError ? error.details?.steps : undefined
    if (Array.isArray(open)) {
      s.warn('Open steps:')
      for (const step of open as Step[]) s.warn(`  ${step.id} (${step.state}) ${step.title}`)
    }
    const rules = error instanceof AssetHubApiError ? error.details?.rules : undefined
    if (Array.isArray(rules)) {
      s.warn('Rules not yet evaluated:')
      for (const rule of rules as {id: string; title: string}[]) s.warn(`  ${rule.id}  ${rule.title}`)
      s.warn(`Evaluate them, then hand in again: ${s.command(`agent evaluate ${runId} ${entry.stepId} --by ai --file <results.json>`)}`)
    }
    if (entry.evaluation && error instanceof AssetHubApiError && error.status === 404)
      s.warn('The server did not accept the evaluation. An older version has no look rules; the rest of the run works.')
    const state = error instanceof AssetHubApiError ? error.details?.state : undefined
    if (typeof state === 'string') s.warn(`The step is now: ${state}`)
  }
  if (result.pending)
    s.warn(
      `WARNING: ${result.pending} report(s) not sent yet (${result.failure?.message}). They are kept and the next command sends them first. Keep working.`,
    )
  if (isSignIn(result.failure)) s.warn('Sign in again with `assethub auth login`.')
}

// ---- Commands ----

const list = async (s: Session, flags: Flags) => {
  const projectId = uuid(text(flags, 'project'), '--project id')
  const visibility: Visibility = flags.private ? 'private' : 'organization'
  const result = await api<{data: Record<string, {card: {name: string; revision: number}}>}>(
    s.auth,
    'GET',
    `/production/agents/workspace?${new URLSearchParams({op: 'read', area: 'agents', projectId, visibility})}`,
  )
  const agents = Object.entries(result.data).map(([id, {card}]) => ({id, name: card.name, revision: card.revision}))
  s.out(
    agents.length ? agents.map(a => `${a.id}  r${a.revision}  ${a.name}`) : ['No saved agents here.'],
    {agents},
  )
  return 0
}

const run = async (s: Session, flags: Flags, agentWord: string | undefined) => {
  const agentId = uuid(agentWord, 'agent id')
  const projectId = uuid(text(flags, 'project'), '--project id')
  const visibility: Visibility = flags.private ? 'private' : 'organization'
  const title = clean(need(text(flags, 'title'), '--title'), s.home, TITLE_LENGTH)
  const revision = text(flags, 'revision')
  if (revision !== undefined && !/^[1-9]\d*$/.test(revision)) throw new Error('--revision must be a positive number')
  const client = text(flags, 'client') ?? detectClient(s.env)
  if (!['claude', 'codex', 'other'].includes(client)) throw new Error('--client must be claude, codex or other')
  const inputs: string[] = []
  for (const input of many(flags, 'input')) {
    const full = resolve(s.cwd, input)
    await stat(full)
    inputs.push(full)
  }
  const session = client === 'codex' ? s.env.CODEX_THREAD_ID : client === 'claude' ? s.env.CLAUDE_CODE_SESSION_ID : undefined
  const request = {
    projectId,
    visibility,
    agentId,
    ...(revision && {revision: Number(revision)}),
    title,
    client,
    evaluates: true,
    ...(session && {clientSessionId: session.slice(0, 200)}),
  }

  s.warn(
    visibility === 'private'
      ? 'This run is visible only to you.'
      : `This run is visible to everyone in the workspace who can see project ${projectId}: steps, notes and pictures.`,
  )
  // The run has no id yet, so the operation id of the start waits next to the runs.
  const root = runsDir(s.cwd)
  await makeRunsDir(root)
  const pending = join(root, `start-${createHash('sha256').update(JSON.stringify(request)).digest('hex').slice(0, 16)}.json`)
  const operationId =
    (await readFile(pending, 'utf8').then(value => (JSON.parse(value) as {operationId: string}).operationId, () => undefined)) ??
    randomUUID()
  await writeAtomic(pending, `${JSON.stringify({operationId})}\n`)
  let started: {id: string; url: string}
  try {
    started = await api(s.auth, 'POST', agentRunsPath, {...request, operationId})
  } catch (error) {
    if (isRefusal(error)) await rm(pending, {force: true})
    else s.warn('The start may not have arrived. Run the same command again: it will not start a second run.')
    throw error
  }
  const runId = uuid(started.id, 'run id the server returned')
  const dir = join(root, runId)
  await makeRunDir(dir)
  await rm(pending, {force: true})
  const detail = await readDetail(s, runId)
  const file = runFileFrom(detail, {url: started.url, inputs, updatedAt: stamp(s)})
  await writeRunFile(dir, file)
  await writeBrief(dir, file)
  const first = detail.steps[0]!
  s.out(
    [
      `Started run ${runId}: "${detail.agentName}" revision ${detail.revision}`,
      `Watch it: ${started.url}`,
      `All steps: ${join(dir, 'brief.md')}`,
      '',
      ...showStep(s, runId, first),
    ],
    {
      runId,
      url: started.url,
      visibility,
      revision: detail.revision,
      files: {run: join(dir, 'run.json'), brief: join(dir, 'brief.md')},
      firstStep: first,
    },
  )
  return 0
}

/** Queue one report, send everything queued, then say what comes next. */
const report = async (
  s: Session,
  flags: Flags,
  runId: string,
  entry: Omit<Entry, 'operationId' | 'pictures' | 'note'>,
) => {
  const note = clean(text(flags, 'note') ?? '', s.home)
  const pictures = await readPictures(many(flags, 'picture'), s.cwd, s.home)
  if (entry.stepId === undefined && pictures.length) throw new Error('--picture belongs to a step')
  const operationId = randomUUID()
  const copies = pictures.map((p, index) => ({...p, file: `${operationId}-${index}.${p.extension}`}))
  return submit(s, runId, {...entry, operationId, note}, copies)
}

/** Copy the pictures, queue the entry and send the queue. */
const submit = async (
  s: Session,
  runId: string,
  entry: Omit<Entry, 'pictures'>,
  pictures: (Picture & {file: string})[],
) => {
  const dir = await findRunDir(s.cwd, runId)
  await makeRunDir(dir)
  const result = await withLock(dir, async () => {
    if (pictures.length) await mkdir(join(dir, 'pictures'), {recursive: true, mode: 0o700})
    for (const p of pictures) await writeFile(join(dir, 'pictures', p.file), p.bytes, {mode: 0o600})
    await append(dir, {...entry, pictures: pictures.map(({file, name}) => ({file, name}))})
    return flush(s.auth, dir, runId)
  })
  await touch(s, dir, result.change?.status)
  warnFlush(s, runId, result)
  const refused = result.refused.find(r => r.entry.operationId === entry.operationId)
  return {dir, result, refused, queued: result.pending > 0, exit: result.refused.length ? 1 : 0}
}

const evaluate = async (s: Session, flags: Flags, runId: string, stepId: string) => {
  const by = need(text(flags, 'by'), '--by check|ai')
  if (by === 'person') throw new Error('People judge on the web. Use --by check for a tool or --by ai for an AI reviewer.')
  if (by !== 'check' && by !== 'ai') throw new Error('--by must be check or ai')
  const file = resolve(s.cwd, need(text(flags, 'file'), '--file <results.json>'))
  const rows = parseResults(await readFile(file, 'utf8'))
  const dir = await findRunDir(s.cwd, runId)
  // The rules copied at the start, else the server's. Offline, the server checks later.
  let rules = (await readRunFile(dir))?.rules
  if (!rules) {
    const detail = await readDetail(s, runId).catch(error => {
      if (isRefusal(error)) throw error
      return undefined
    })
    if (detail && !detail.rules)
      throw new Error('This server is an older version with no look rules. There is nothing to evaluate; carry on with the run.')
    rules = detail?.rules
  }
  const unknown = rules && rows.find(row => !rules.some(rule => rule.id === row.ruleId))
  if (unknown) throw new Error(`Unknown rule "${unknown.ruleId}". Rules of this run: ${rules!.map(r => r.id).join(', ')}`)

  const operationId = randomUUID()
  // One copy, and so one upload, per distinct picture.
  const copies = new Map<string, Picture & {file: string}>()
  const keep = async (given: string) => {
    const p = await picture(resolve(dirname(file), given), given, s.home)
    const name = `${operationId}-${createHash('sha256').update(p.bytes).digest('hex').slice(0, 24)}.${p.extension}`
    if (!copies.has(name)) copies.set(name, {...p, file: name})
    return name
  }
  const results: EvaluationResult[] = []
  for (const {reference, picture: shown, reason, fix, ...row} of rows)
    results.push({
      ...row,
      reason: clean(reason, s.home),
      ...(fix && {fix: clean(fix, s.home)}),
      ...(reference && {reference: await keep(reference)}),
      ...(shown && {picture: await keep(shown)}),
    })
  const {refused, queued, exit, result} = await submit(
    s,
    runId,
    {operationId, kind: 'evaluate', stepId, note: '', evaluation: {evaluator: by, results}},
    [...copies.values()],
  )
  if (refused) {
    if (s.json) s.out([], errorBody(refused.error))
    return 1
  }
  const detail = queued ? undefined : await readDetail(s, runId).catch(() => undefined)
  const state = detail && standing(detail)
  s.out(
    [
      queued ? `Queued: ${results.length} verdict(s) on step ${stepId}.` : `Recorded ${results.length} verdict(s) on step ${stepId}.`,
      ...(state ? standingLines(state) : queued ? [] : [`The current state could not be read; see ${s.command(`agent resume ${runId}`)}`]),
    ],
    {runId, stepId, queued, pending: result.pending, ...state},
  )
  return exit
}

const stepReport = async (s: Session, flags: Flags, runId: string, stepId: string, kind: ReportKind) => {
  if ((kind === 'failed' || kind === 'skipped' || kind === 'note') && !text(flags, 'note')?.trim())
    throw new Error('This report needs --note <text>')
  const {dir, result, refused, queued, exit} = await report(s, flags, runId, {kind, stepId})
  if (refused) {
    if (s.json) s.out([], errorBody(refused.error))
    return 1
  }
  const file = await readRunFile(dir)
  // Server truth when it can be read, else the steps copied at the start.
  const detail = queued ? undefined : await readDetail(s, runId).catch(() => undefined)
  const steps: (Pick<Step, 'id' | 'title' | 'instruction' | 'mode'> & {state?: string})[] =
    detail?.steps ?? file?.steps ?? []
  const at = steps.findIndex(item => item.id === stepId)
  const current = steps[at]
  const lines = [queued ? `Queued: ${kind} of step ${stepId}.` : `Reported: ${kind} of step ${stepId}.`]
  let next: (typeof steps)[number] | undefined
  let approval: {url?: string; wait: string} | undefined
  if (kind === 'done' && current?.mode === 'review') {
    approval = {url: file?.url, wait: s.command(`agent wait ${runId}`)}
    lines.push(
      `A person must approve this step on the web${queued ? ' (it is not handed in until the report is sent)' : ''}: ${approval.url ?? ''}`,
      `Then run: ${approval.wait}`,
    )
  } else if (kind === 'running' && current) {
    lines.push('', ...showStep(s, runId, current, true))
  } else if (kind !== 'note') {
    next = detail
      ? steps.find(item => item.id !== stepId && ['pending', 'running', 'changes_requested'].includes(item.state!))
      : steps[at + 1]
    if (kind === 'failed') lines.push(`Retry with: ${s.command(`agent step ${runId} ${stepId} start`)}, or ${s.command(`agent finish ${runId} --failed --note "<why>"`)}`)
    if (next) lines.push('', 'Next:', ...showStep(s, runId, next))
    else if (kind !== 'failed') lines.push(`No step left to start. ${s.command(`agent finish ${runId} --note "<summary>"`)}`)
  }
  s.out(lines, {runId, stepId, kind, queued, pending: result.pending, ...(next && {next}), ...(approval && {approval})})
  return exit
}

type Decision = {code: number; decision: string; stepId?: string; reason?: string; message: string}

/** Undefined while a person has not answered. */
const decide = (detail: RunDetail): Decision | undefined => {
  if (detail.status === 'failed' || detail.status === 'cancelled')
    return {code: 1, decision: detail.status, message: `The run is ${detail.status}.`}
  if (detail.steps.some(step => step.state === 'waiting')) return undefined
  const rejected = detail.steps.find(step => step.state === 'changes_requested')
  const decisions = detail.events.filter(e => e.kind === 'approved' || e.kind === 'changes_requested')
  const last = decisions.sort((a, b) => a.seq - b.seq).at(-1)
  if (rejected) {
    const reason = [...decisions].reverse().find(e => e.stepId === rejected.id)?.note ?? rejected.note
    return {code: 3, decision: 'changes_requested', stepId: rejected.id, reason, message: `Changes requested on step ${rejected.id}: ${reason}`}
  }
  const unsubmitted = detail.steps.find(step => step.mode === 'review' && step.state === 'running')
  const approved = detail.steps.find(step => step.id === last?.stepId && step.state === 'done')
  if (!unsubmitted && last?.kind === 'approved' && approved)
    return {code: 0, decision: 'approved', stepId: approved.id, message: `Step ${approved.id} (${approved.title}) was approved.`}
  if (detail.status === 'completed') return {code: 0, decision: 'completed', message: 'The run is completed.'}
  return {
    code: 1,
    decision: 'nothing_waiting',
    message: 'Nothing is waiting for approval. Hand in the review step with `agent step … done` first.',
  }
}

const wait = async (s: Session, flags: Flags, runId: string) => {
  const given = text(flags, 'timeout')
  if (given !== undefined && !/^\d+$/.test(given)) throw new Error('--timeout takes seconds')
  const deadline = s.now() + Math.min(Number(given ?? WAIT_SECONDS), WAIT_SECONDS) * 1000
  const dir = await findRunDir(s.cwd, runId)
  let detail: RunDetail | undefined
  let warned = false
  for (;;) {
    let unsent = 0
    if ((await readOutbox(dir)).length) {
      const result = await withLock(dir, () => flush(s.auth, dir, runId))
      unsent = result.pending
      if (result.refused.length || !warned) warnFlush(s, runId, result)
      warned ||= unsent > 0
      if (result.refused.length) return 1
    }
    // While a report is unsent the server's answer is about older work.
    if (!unsent) {
      try {
        const after = detail ? `?after=${detail.seq}` : ''
        const snapshot = await api<RunSnapshot>(s.auth, 'GET', `${agentRunsPath}/${runId}${after}`)
        if (!('unchanged' in snapshot))
          detail = {...snapshot, events: [...(detail?.events ?? []), ...snapshot.events]}
        const found = decide(detail!)
        if (found) {
          await touch(s, dir, detail!.status)
          const {code, message, ...data} = found
          s.out([message], {runId, ...data})
          return code
        }
      } catch (error) {
        if (isRefusal(error)) throw error
        if (!warned) s.warn(`Could not read the run (${(error as Error).message}). Still trying.`)
        warned = true
      }
    }
    if (s.now() >= deadline) break
    await s.sleep(Math.min(POLL_MS, deadline - s.now()))
  }
  await touch(s, dir, detail?.status)
  const file = await readRunFile(dir)
  s.out(
    [`Still waiting for a person to decide on the web: ${file?.url ?? ''}`, `Run again: ${s.command(`agent wait ${runId}`)}`],
    {runId, decision: 'waiting', url: file?.url},
  )
  return 2
}

const resume = async (s: Session, runId: string) => {
  const dir = await findRunDir(s.cwd, runId)
  await makeRunDir(dir)
  const result = await withLock(dir, () => flush(s.auth, dir, runId))
  warnFlush(s, runId, result)
  const detail = await readDetail(s, runId)
  const previous = await readRunFile(dir)
  const file = runFileFrom(detail, {
    url: previous?.url ?? (await runUrl(s, detail)),
    inputs: previous?.inputs ?? [],
    updatedAt: stamp(s),
  })
  await writeRunFile(dir, file)
  await writeBrief(dir, file)
  const open = detail.steps.filter(step => step.state !== 'done' && step.state !== 'skipped')
  const last = [...detail.events].reverse().find(e => e.kind === 'approved' || e.kind === 'changes_requested')
  const next = open[0]
  const finished = !['running', 'waiting'].includes(detail.status)
  const nextCommand = finished
    ? undefined
    : detail.status === 'waiting'
      ? s.command(`agent wait ${runId}`)
      : !next
        ? s.command(`agent finish ${runId} --note "<summary>"`)
        : next.state === 'running'
          ? s.command(`agent step ${runId} ${next.id} done --note "<what was made>" --picture <file>`)
          : s.command(`agent step ${runId} ${next.id} ${next.mode === 'skip' ? 'skip --note "<why>"' : 'start'}`)
  const state = standing(detail)
  s.out(
    [
      `Run ${runId}: ${detail.title} (${detail.status})`,
      file.url,
      `All steps: ${join(dir, 'brief.md')}`,
      ...(open.length ? ['Open steps:', ...open.map(step => `  ${step.id} (${step.state}) ${step.title}`)] : ['No open steps.']),
      ...(last ? [`Last decision: ${last.kind} on ${last.stepId}${last.note ? `: ${last.note}` : ''}`] : []),
      ...(state ? standingLines({...state, passed: []}) : []),
      ...(next && !finished ? ['', next.instruction] : []),
      ...(nextCommand ? [`Next: ${nextCommand}`] : []),
    ],
    {...state, runId, status: detail.status, url: file.url, openSteps: open, ...(last && {lastDecision: last}), next: nextCommand},
  )
  return result.refused.length ? 1 : 0
}

const finish = async (s: Session, flags: Flags, runId: string) => {
  if (flags.failed && flags.cancel) throw new Error('Use --failed or --cancel, not both')
  need(text(flags, 'note'), '--note')
  const kind = flags.failed ? 'run_failed' : flags.cancel ? 'cancelled' : 'completed'
  const {result, refused, queued, exit} = await report(s, flags, runId, {kind})
  if (refused) {
    if (s.json) s.out([], errorBody(refused.error))
    return 1
  }
  const status = queued ? undefined : result.change?.status
  s.out(
    [queued ? 'The finish is queued; run `agent resume` to send it.' : `Run ${runId} is ${status}.`],
    {runId, status, queued},
  )
  return exit
}

const errorBody = (error: unknown) => ({
  error:
    error instanceof AssetHubApiError
      ? {code: error.code, message: error.message, status: error.status, ...(error.details && {details: error.details})}
      : {code: 'CLI_ERROR', message: error instanceof Error ? error.message : String(error)},
})

export const runAgentCommand = async (argv: string[], deps: AgentRunDeps = {}): Promise<number> => {
  const write = deps.write ?? ((value: string) => void process.stdout.write(value))
  const writeErr = deps.writeErr ?? ((value: string) => void process.stderr.write(value))
  const warn = (value: string) => writeErr(`${value}\n`)
  const {words, flags} = parse(argv)
  const json = flags.json === true
  const out = (human: string[], data: object) => write(`${json ? JSON.stringify(data) : human.join('\n')}\n`)
  const [sub, first, second, third] = words
  try {
    if (!['list', 'run', 'step', 'note', 'evaluate', 'wait', 'resume', 'finish'].includes(sub ?? '')) {
      warn(USAGE)
      return 1
    }
    const runId = sub === 'list' || sub === 'run' ? '' : uuid(first, 'run id')
    const profile = text(flags, 'profile')
    const s: Session = {
      auth: await resolveAuth(flags),
      cwd: deps.cwd ?? process.cwd(),
      home: deps.home ?? homedir(),
      env: deps.env ?? process.env,
      json,
      now: deps.now ?? Date.now,
      sleep: deps.sleep ?? (ms => new Promise(done => setTimeout(done, ms))),
      write,
      warn,
      out,
      command: rest => `assethub ${rest}${profile ? ` --profile ${profile}` : ''}`,
    }
    if (sub === 'list') return await list(s, flags)
    if (sub === 'run') return await run(s, flags, first)
    if (sub === 'wait') return await wait(s, flags, runId)
    if (sub === 'resume') return await resume(s, runId)
    if (sub === 'finish') return await finish(s, flags, runId)
    const stepId = need(second, 'step id')
    if (sub === 'evaluate') return await evaluate(s, flags, runId, stepId)
    if (sub === 'note') return await stepReport(s, flags, runId, stepId, 'note')
    const kind = STEP_ACTIONS[third ?? '']
    if (!kind) throw new Error('Use step <run-id> <step-id> start|done|fail|skip')
    return await stepReport(s, flags, runId, stepId, kind)
  } catch (error) {
    // Never exit 2 or 3 here: `wait` gives those a meaning.
    const body = errorBody(error)
    warn(body.error.message)
    if (error instanceof AssetHubApiError && error.status === 404)
      warn('Agent runs are for AssetHub staff with a personal key. Check the id, the project and --profile.')
    if (json) out([], body)
    return 1
  }
}
