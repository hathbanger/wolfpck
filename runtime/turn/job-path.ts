import type { Pack } from '../store.ts'
import { issueBuildPath } from './issue-build.ts'
import { prRepairPath } from './pr-repair.ts'

// What a job type changes about a turn. Stages read these answers and never ask which type is running.
// Each type states its differences in one file; anything it leaves out follows the ordinary path.
export type JobPath = {
  // Usage is recorded under this heading.
  surface: 'task' | 'build'
  // Facts later turns read from this turn's segment.
  manifest: { prJob?: true; buildConsultation?: true }
  // Can be a one-on-one owner chat, with its notebook, working note and learned preferences.
  personal: boolean
  // Session, history and saved file belong to this task.
  ownSession: boolean
  // Can continue only a session recorded for this task ID, instead of the chat's latest.
  sessionTask?: string
  // Added to what a saved session must match before it can be continued.
  sessionKey: string[]
  // The chat's saved file moves to this turn's session when it completes.
  savesSession: boolean
  // Sees earlier operations from this task only, not from the whole assignment or chat.
  ownOperations: boolean
  // Can use a model account while the same teammate's other work is using it.
  ownAccount: boolean
  // The model starts in the Pack's homebase folder.
  homebase: boolean
  // Can continue an earlier provider session.
  resumes: boolean
  // Reads earlier messages, operations and deliveries.
  history: boolean
  // The prompt is the assignment, without attachments, linked context or general working guidance.
  assignmentOnly: boolean
  // Gets the built-in chat tools as well as the toolkit.
  chatTools: boolean
  // Answers from what it is given: no toolkit, teammates, host shortcuts or owner reply policy.
  answerOnly: boolean
  // Keeps its tools whatever its text says and after a card on it is answered.
  keepsTools: boolean
  // Runs at the light tier whatever tier was asked for.
  light: boolean
  // Added to the system prompt. Read once, as the turn starts.
  guidance?: () => string
  // Replaces the ordinary prompt.
  prompt?: (inputLimit: number) => string
  // Reports how it ended somewhere other than the chat.
  reports?: {
    // A decision is now waiting on the owner, and the task has been settled for it.
    decision(): boolean
    held(reason: string): void
    failed(e: unknown, stopped: { budgetLimit: boolean; aborted: boolean }): void
  }
}

const ordinaryPath: JobPath = {
  surface: 'task',
  manifest: {},
  personal: true,
  ownSession: false,
  sessionKey: [],
  savesSession: true,
  ownOperations: false,
  ownAccount: false,
  homebase: true,
  resumes: true,
  history: true,
  assignmentOnly: false,
  chatTools: true,
  answerOnly: false,
  keepsTools: false,
  light: false,
}

export function readJobPath(p: Pack, t: Record<string, any>): JobPath {
  return { ...ordinaryPath, ...issueBuildPath(p, t), ...prRepairPath(p, t) }
}
