import type { Pack } from '../store.ts'
import { prRepairPath } from './pr-repair.ts'

// What a job type changes about a turn. Stages read these answers and never ask which type is running.
// Each type states its differences in one file; anything it leaves out follows the ordinary path.
export type JobPath = {
  // Usage is recorded under this heading.
  surface: 'task' | 'build'
  // Facts later turns read from this turn's segment.
  manifest: { prJob?: true }
  // Can be a one-on-one owner chat, with its notebook, working note and learned preferences.
  personal: boolean
  // Session, history and saved file belong to this task and leave the chat's own session alone.
  ownSession: boolean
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
  // Keeps its tools whatever its text says and after a card on it is answered.
  keepsTools: boolean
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
  homebase: true,
  resumes: true,
  history: true,
  assignmentOnly: false,
  chatTools: true,
  keepsTools: false,
}

export function readJobPath(p: Pack, t: Record<string, any>): JobPath {
  return { ...ordinaryPath, ...prRepairPath(p, t) }
}
