import {createHash} from 'node:crypto'

import {outcomeOf, type State} from './report.js'
import {conditionsOf, type Suite} from './suite.js'

/** Upload only the current baseline. Old trials and comparison runs cannot supply reviews or change the receipt. */
export function uploadBaseline(suite: Suite, state: State): State {
  if (!suite.repeatability) {
    throw new Error('Legacy trials do not pin the project, workspace and reference. Keep this report local. For a new benchmark, declare repeatability before starting.')
  }
  const {baseline} = suite
  const trials = suite.cases.flatMap(one => {
    const conditions = conditionsOf(suite, one, baseline)
    const current = state.trials.filter(t => t.caseId === one.id && t.conditions === conditions &&
      t.variant.model === baseline.model && t.variant.wording === baseline.wording)
    if (current.length !== suite.repeats || current.some(t => t.state !== 'submitted' && t.state !== 'failed'))
      throw new Error('Finish every planned baseline trial before uploading.')
    return current
  })
  if (new Set(trials.map(t => t.id)).size !== trials.length) throw new Error('Duplicate baseline trial IDs.')
  return {trials, comparisons: []}
}

/** Aggregate evidence only. Never include prompts, asset paths, rights, run IDs or reviewer data. */
export function scorecard(suite: Suite, state: State, approved?: Set<string>) {
  const first = suite.cases[0]!
  const {agentId, revision, projectId} = first.agent
  const {baseline} = suite
  const {client, model} = suite.models[baseline.model]!
  const cases = suite.cases.map(one => {
    if (
      one.agent.agentId !== agentId ||
      one.agent.revision !== revision ||
      one.agent.projectId !== projectId ||
      one.rights.workspaceId !== first.rights.workspaceId ||
      one.agent.private !== first.agent.private
    )
      throw new Error('A scorecard needs one agent revision in one project and workspace. Split this suite before exporting.')
    const conditions = conditionsOf(suite, one, baseline)
    const trials = state.trials.filter(
      t =>
        t.caseId === one.id &&
        t.conditions === conditions &&
        t.variant.model === baseline.model &&
        t.variant.wording === baseline.wording &&
        t.state !== 'open',
    )
    const submitted = trials.filter(t => t.state === 'submitted')
    const passed = submitted.filter(t => outcomeOf(t, one.acceptance) === 'pass')
    const measured =
      one.reference && one.acceptance.some(c => c.id === 'silhouette-iou-percent')
        ? submitted.flatMap(t => t.measures?.['silhouette-iou-percent'] ?? [])
        : []
    if (measured.some(v => !Number.isFinite(v) || v < 0 || v > 100)) throw new Error('silhouette-iou-percent must be between 0 and 100.')
    return {
      id: one.id,
      planned: suite.repeats,
      finished: submitted.length,
      failed: trials.length - submitted.length,
      passed: passed.length,
      unknown: submitted.filter(t => outcomeOf(t, one.acceptance) === 'unknown').length,
      // A missing or unverified review is not an artist rejection.
      accepted:
        approved && passed.every(t => approved.has(t.id)) && submitted.every(t => outcomeOf(t, one.acceptance) !== 'unknown')
          ? passed.length
          : null,
      similarityCount: measured.length,
      similaritySum: measured.reduce((sum, v) => sum + v, 0),
      credits: trials.length && trials.every(t => t.credits !== undefined) ? trials.reduce((sum, t) => sum + t.credits!, 0) : null,
    }
  })
  return {
    schema: 'assethub.repeatability.v1',
    agentId,
    revision,
    generatedAt: new Date().toISOString(),
    config: {
      client,
      model,
      wordingSha256: createHash('sha256').update(suite.wordings[baseline.wording]!).digest('hex'),
      trialsPerCase: suite.repeats,
      conditions: suite.cases.map(one => ({id: one.id, sha256: conditionsOf(suite, one, baseline), maxCredits: one.maxCredits})),
      targetsPercent: suite.repeatability?.targetsPercent ?? {reliability: 95, similarity: 90, acceptance: 85},
      declaredSteps: suite.repeatability?.steps ?? null,
    },
    cases,
  }
}
