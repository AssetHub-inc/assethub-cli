// The spending limit of a benchmark trial. Inside a trial folder a paid command
// first takes its approved price out of the trial's budget, or does not run.
// It guards against mistakes: an agent that calls the API without this CLI, or
// edits the trial file, is outside it.
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'

import {writeAtomic} from '../agentRun/files.js'
import {withLock} from '../agentRun/outbox.js'
import {getFlag, hasFlag, readJsonArgument} from '../cli/args.js'
import type {Flags} from '../cli/types.js'

export type TrialFile = {
  trial: string
  /** The one workspace that may hold the art and the results. */
  workspaceId: string
  maxCredits: number
  prices: Record<string, number>
  spent: {operationId: string; command: string; credits: number}[]
  closed: boolean
}

export const trialFile = (folder: string) => join(folder, '.assethub', 'bench-trial.json')

/** Commands that never start paid work. Everything else needs a price. */
const FREE = new Set([
  'agent', 'capabilities', 'files',
  'canvas create', 'canvas download', 'canvas graph-id', 'canvas list', 'canvas nodes', 'canvas open', 'canvas use',
  'evaluations get', 'evaluations list', 'evaluations submit', 'graph image', 'graph list', 'graph node', 'graph snapshot',
  'jobs get', 'jobs watch', 'mesh download', 'mesh get', 'mesh list', 'mesh-review repair-region',
  'models comparison', 'models get', 'models list', 'models routing',
  'runs get', 'runs list', 'runs wait', 'runs watch', 'skills get', 'skills list',
])
/** About this computer or the login, not about the asset: no workspace is added. */
const LOCAL = new Set(['auth', 'doctor', 'env', 'hooks', 'init', 'setup', 'update', 'workspace', 'skills pull', 'skills use'])
/** They send --operation-id to the server, so a repeat is answered, not made again. */
const REPLAYED = new Set(['image generate', 'mesh generate'])

const nearestTrial = async (cwd: string): Promise<{folder: string; text: string} | undefined> => {
  for (let folder = resolve(cwd); ; folder = dirname(folder)) {
    const text = await readFile(trialFile(folder), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
      throw error
    })
    if (text !== undefined) return {folder, text}
    if (dirname(folder) === folder) return undefined
  }
}

export const parseTrial = (text: string, folder: string): TrialFile => {
  try {
    const trial = JSON.parse(text) as TrialFile
    if (typeof trial.workspaceId === 'string' && Number.isSafeInteger(trial.maxCredits) && Array.isArray(trial.spent) && typeof trial.prices === 'object') return trial
  } catch {}
  throw new Error(`${trialFile(folder)} cannot be read, so the spending limit is unknown. Nothing was started.`)
}

export const spentBy = (trial: TrialFile): number => trial.spent.reduce((sum, call) => sum + call.credits, 0)

/** How many results one call asks for. The approved price is for one. */
const resultsOf = async (flags: Flags): Promise<number> => {
  if (flags.node !== undefined)
    throw new Error('In a benchmark trial, generate one result at a time: a canvas node can start many paid meshes in one call.')
  const json = flags['input-json']
  if (json === '@-') throw new Error('In a benchmark trial, give --input-json as text or @file, so its size can be checked before it is paid.')
  const count = typeof json === 'string' ? (await readJsonArgument(json, '--input-json')).batchSize : flags['batch-size']
  const results = Number(count ?? 1)
  if (!Number.isSafeInteger(results) || results < 1) throw new Error('The batch size must be a whole number of at least 1.')
  return results
}

/**
 * Inside a trial folder: takes the price of a paid command out of the budget or
 * throws, and returns the workspace the command must use. Elsewhere: nothing.
 */
export const guardTrialSpend = async (words: string[], flags: Flags, cwd = process.cwd()): Promise<string | undefined> => {
  const command = words.slice(0, 2).join(' ')
  const listed = (names: Set<string>) => names.has(words[0] ?? '') || names.has(command)
  if (listed(LOCAL)) return
  const found = await nearestTrial(cwd)
  if (!found) return
  const {folder} = found
  const {workspaceId} = parseTrial(found.text, folder)
  if (flags.workspace !== undefined && flags.workspace !== workspaceId)
    throw new Error(`This benchmark may use workspace ${workspaceId} only. The art must not go to another one.`)
  // Match the one-shot branch exactly: mission runs still require a budget.
  if (command === 'production run' && getFlag(flags, 'image') != null && hasFlag(flags, 'estimate')) return workspaceId
  if (listed(FREE)) return workspaceId
  if (command === 'production batch')
    throw new Error('Production batch can start multiple paid analyses. Run individual analyses in a benchmark trial.')
  const results = await resultsOf(flags)
  await withLock(join(folder, '.assethub'), async () => {
    const trial = parseTrial(await readFile(trialFile(folder), 'utf8'), folder)
    if (trial.closed) throw new Error('This benchmark trial was handed in. Nothing more can be spent on it.')
    const each = Object.hasOwn(trial.prices, command) ? trial.prices[command]! : undefined
    if (each === undefined)
      throw new Error(`"assethub ${command}" has no approved price in this benchmark, so it was not started. Approved: ${Object.keys(trial.prices).join(', ') || 'none'}.`)
    const price = each * results
    const given = flags['operation-id']
    const operationId = typeof given === 'string' && REPLAYED.has(command) ? given : randomUUID()
    const earlier = trial.spent.find(call => call.operationId === operationId)
    if (earlier) {
      // The server answers a repeated operation id with the first result.
      if (earlier.command === command) return
      throw new Error(`Operation id ${operationId} was already used for "assethub ${earlier.command}".`)
    }
    const spent = spentBy(trial)
    if (spent + price > trial.maxCredits)
      throw new Error(`STOP: ${spent} of ${trial.maxCredits} credits are used and "assethub ${command}" may need ${price} more. It was not started. Report this; do not raise the limit.`)
    trial.spent.push({operationId, command, credits: price})
    await writeAtomic(trialFile(folder), `${JSON.stringify(trial, null, 2)}\n`)
  })
  return workspaceId
}
