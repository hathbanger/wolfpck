import type { Pack } from '../store.ts'
import { issueBuildPath } from './issue-build.ts'
import { prRepairPath } from './pr-repair.ts'
import { workshopReviewPath } from './workshop-review.ts'

// What a job type changes about a turn. Stages read these answers and never ask which type is running.
// Each type states its differences in one file; anything it leaves out follows the ordinary path.
export type JobPath = {
  // Usage is recorded under this heading.
  surface: 'task' | 'build'
  // Facts later turns read from this turn's segment.
  manifest: { prJob?: true; buildConsultation?: true; workshopReview?: string }
  // Can be a one-on-one owner chat, with its notebook, working note and learned preferences.
  personal: boolean
  // Session, history and saved file belong to this task.
  ownSession: boolean
  // Reads earlier messages from this task only, even in a session shared with the chat.
  ownMessages: boolean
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
  // The prompt is the assignment, without linked context, saved memory or guidance about the chat.
  assignmentOnly: boolean
  // Gets the files attached to it.
  attachments: boolean
  // Gets the general guidance on carrying work through with the toolkit.
  workGuidance: boolean
  // Gets the built-in chat tools as well as the toolkit.
  chatTools: boolean
  // Works without teammates, host shortcuts or the owner reply policy.
  alone: boolean
  // Answers from what it is given, without the toolkit.
  answerOnly: boolean
  // Loses its tools when its text asks for an answer without them.
  readsToolLimits: boolean
  // Keeps the toolkit after a card on it is answered.
  keepsTools: boolean
  // Is offered the review-execution skill first.
  reviewSkill: boolean
  // Its reply is kept out of the briefs written for other teammates.
  privateReply: boolean
  // Runs at the light tier whatever tier was asked for.
  light: boolean
  // Can move to another model when its plan runs out.
  changesModel: boolean
  // Added to the system prompt. Read once, as the turn starts.
  guidance?: () => string
  // Replaces the ordinary prompt.
  prompt?: (inputLimit: number) => string
  // Records a finished turn itself. False leaves it to the ordinary reply.
  settle?: (text: string, finish: (state: 'completed' | 'blocked') => void) => boolean
  // Records a stopped turn itself. False leaves it to the ordinary error.
  stopped?: (how: { budgetLimit: boolean; aborted: boolean }) => boolean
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
  ownMessages: false,
  sessionKey: [],
  savesSession: true,
  ownOperations: false,
  ownAccount: false,
  homebase: true,
  resumes: true,
  history: true,
  assignmentOnly: false,
  attachments: true,
  workGuidance: true,
  chatTools: true,
  alone: false,
  answerOnly: false,
  readsToolLimits: true,
  keepsTools: false,
  reviewSkill: false,
  privateReply: false,
  light: false,
  changesModel: true,
}

export function readJobPath(p: Pack, t: Record<string, any>): JobPath {
  return { ...ordinaryPath, ...issueBuildPath(p, t), ...prRepairPath(p, t), ...workshopReviewPath(p, t) }
}
