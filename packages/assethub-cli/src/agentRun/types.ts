// The part of apps/frontend/src/feature/productionAgentRun/contract.ts the CLI
// reads and writes. That file is the shape; this package cannot import it.

export const agentRunsPath = '/production/agents/runs'
export const PICTURES_PER_REPORT = 4
export const PICTURE_BYTES = 4 * 1024 * 1024
export const NOTE_LENGTH = 1000
// A model state: what the 3D model looks like now.
export const CAPTION_LENGTH = 200
export const MODEL_BYTES = 12 * 1024 * 1024
export const STATE_ROUNDS = 200
export const TITLE_LENGTH = 160

export type Visibility = 'organization' | 'private'
export type RunStatus = 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled'
export type StepState =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'done'
  | 'failed'
  | 'skipped'
  | 'changes_requested'

export type Step = {
  id: string
  title: string
  instruction: string
  mode: 'agent' | 'review' | 'skip'
  detail: {
    phase?: string
    check?: {name: string; detail?: string}
    method?: {description: string; steps: string[]; reviewItems?: string[]}
  }
  state: StepState
  attempt: number
  note: string
}

export type RunEvent = {seq: number; kind: string; stepId: string | null; note: string}

export type Verdict = 'pass' | 'fail' | 'unknown'
export type RunRule = {id: string; subject: string; must: string; avoid: string; standard: boolean}
export type RunEvaluation = {
  round: number
  ruleId: string
  stepId: string
  attempt: number
  evaluator: 'check' | 'ai' | 'person'
  verdict: Verdict
  reason: string
}

export type RunDetail = {
  id: string
  agentId: string
  agentName: string
  revision: number
  title: string
  client: 'claude' | 'codex' | 'other'
  status: RunStatus
  seq: number
  projectId: string
  private: boolean
  steps: Step[]
  events: RunEvent[]
  /** Absent on a server from before look rules. */
  rules?: RunRule[]
  evaluations?: RunEvaluation[]
}
export type RunSnapshot = RunDetail | {id: string; seq: number; status: RunStatus; unchanged: true}
export type RunChange = {seq: number; status: RunStatus; replay: boolean}

export type ReportKind =
  | 'note'
  | 'running'
  | 'done'
  | 'failed'
  | 'skipped'
  | 'completed'
  | 'cancelled'
  | 'run_failed'
