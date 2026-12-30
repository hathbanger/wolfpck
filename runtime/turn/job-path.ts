import type { runSlackChannelTask } from '../slack-channel-run.ts'
import type { Pack } from '../store.ts'
import type { finishIncompleteSwarmWorker } from '../swarm-board.ts'
import type { finishInterruptedSwarmWait, finishSwarmWorker, swarmRole } from '../swarm-state.ts'
import { oraclePath } from '../oracle/guidance.ts'
import { hostCheckPath } from './host-check.ts'
import { hostStartPath } from './host-start.ts'
import { isolatedWorkPath } from './isolated-work.ts'
import { issueBuildPath } from './issue-build.ts'
import { modelReviewPath } from './model-review.ts'
import { planWorkPath } from './plan-work.ts'
import { prRepairPath } from './pr-repair.ts'
import { publicIssuePath } from './public-issue.ts'
import { sideSessionPath } from './side-session.ts'
import { swarmRolePath } from './swarm-role.ts'
import { toollessReplyPath } from './toolless-reply.ts'
import { workshopReviewPath } from './workshop-review.ts'

type SlackRun = Parameters<typeof runSlackChannelTask>
type SwarmPrincipal = Parameters<typeof finishIncompleteSwarmWorker>[1]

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
  // The provider keeps no copy of the conversation on disk. Wolfpack's own record is the only one.
  keepsNoSession: boolean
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
  // A long reply is saved as a Wolfpack Page and the chat gets a link to it.
  longRepliesOnPages: boolean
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
  // Is one model reply without tools, instead of an ordinary turn.
  reply?: {
    // Its working folder, under the Pack's native folder.
    folder: string
    instructions: string
    // Undefined when nothing is left to answer.
    prompt(): string | undefined
    // Ends the task without asking a model.
    skip(): void
    save(text: string): void
  }
  // Runs without a model: the host does the work and records how it ended.
  check?: (signal: AbortSignal) => Promise<unknown>
  // Starts without the homebase or the teammate's own files, and sees only this task.
  bareWorkspace: boolean
  // Sees this task alone, without the chat's profile, notebook or earlier work.
  taskScoped: boolean
  // Never reopens the chat's saved session file.
  freshSession: boolean
  // Can bring in teammates or start a batch of issues.
  coordinates: boolean
  // Stops the turn when the saved work it depends on has changed.
  verify?: () => void
  // Each takes the job over and returns true, or returns false and leaves it to the next stage.
  channel: (host: {
    binding: SlackRun[2]
    agent: SlackRun[4]
    broker: SlackRun[5]
    signal: AbortSignal
    deadline: number
  }) => Promise<boolean>
  batch: (signal: AbortSignal) => Promise<boolean>
  routine: (signal: AbortSignal) => Promise<boolean>
  // Works only from its brief, without a saved-memory lookup or the teammates its brief came from.
  briefOnly: boolean
  // Uses the routine model when it is routine work.
  routineModel: boolean
  // Stops the turn when the route it was sent on has been withdrawn.
  authorize?: () => void
  // False once its reply can't be passed to the teammate who asked for it.
  replyAllowed?: (sender: string, recipient: string) => boolean
  // Came from a system finding, so its reply continues that finding instead of an owner's question.
  startedByFinding: boolean
  // Its part in a swarm, which the toolkit reads to offer the board tools.
  swarmRole?: ReturnType<typeof swarmRole>
  // Added to the instructions for this task's part in a swarm.
  roleGuidance?: string
  // Holds the goal's assessment until teammates' findings are in, and says so in the reply.
  assessment?: { ready: (principal: SwarmPrincipal) => boolean; missing: string }
  // How a task ends when its turn stopped while waiting on a teammate. Undefined leaves it to the ordinary error.
  interrupted?: () => ReturnType<typeof finishInterruptedSwarmWait>
  // How a finished worker's task ends. Undefined leaves it to the ordinary reply.
  workerState?: (
    principal: SwarmPrincipal,
    segment: string,
    text: string,
  ) => ReturnType<typeof finishSwarmWorker> | ReturnType<typeof finishIncompleteSwarmWorker>
  // Records a finished turn itself. False leaves it to the ordinary reply.
  settle?: (text: string, finish: (state: 'completed' | 'blocked') => void) => boolean
  // Its turn can finish without writing anything, and "ended" settles that. Otherwise that is an incomplete reply.
  wordless: boolean
  // Decides what the job does after its reply is posted, instead of completing.
  ended?: (text: string) => void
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

const ordinaryPath: Omit<JobPath, 'channel' | 'batch' | 'routine'> = {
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
  keepsNoSession: false,
  alone: false,
  answerOnly: false,
  readsToolLimits: true,
  keepsTools: false,
  reviewSkill: false,
  longRepliesOnPages: true,
  privateReply: false,
  light: false,
  changesModel: true,
  bareWorkspace: false,
  taskScoped: false,
  freshSession: false,
  coordinates: true,
  briefOnly: false,
  routineModel: true,
  startedByFinding: false,
  wordless: false,
}

export function readJobPath(p: Pack, t: Record<string, any>): JobPath {
  return {
    ...ordinaryPath,
    ...hostStartPath(p, t),
    ...planWorkPath(p, t),
    ...swarmRolePath(p, t),
    ...issueBuildPath(p, t),
    ...prRepairPath(p, t),
    ...workshopReviewPath(p, t),
    ...toollessReplyPath(p, t),
    ...hostCheckPath(p, t),
    ...isolatedWorkPath(p, t),
    ...modelReviewPath(p, t),
    ...publicIssuePath(p, t),
    ...oraclePath(p, t as { thread: string }),
    ...sideSessionPath(p, t),
  }
}

// What the teammate who asked needs to know about a finished task's reply.
export function readReplyPath(p: Pack, child: string): Pick<Partial<JobPath>, 'replyAllowed' | 'startedByFinding'> {
  const t = p.one('select * from tasks where id=?', child)
  return { ...modelReviewPath(p, t), ...publicIssuePath(p, t) }
}
