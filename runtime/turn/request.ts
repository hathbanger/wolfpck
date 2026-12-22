import { chiefReviewTurn, guardChiefSummaryOrigin, chiefSlackContext, chiefPrincipal } from '../command-center.ts'
import { telegramTaskScope } from '../telegram-owner.ts'
import { guidanceContext } from '../workshop/memory-reviews.ts'
import { publicRoster } from '../teammate-profile.ts'
import { assignmentBrief } from '../first-assignment.ts'
import { consultationBrief, scheduledModelEvaluationOrigin } from '../goal-consultation.ts'
import { notebook } from '../private-memory.ts'
import {
  asksForAssignmentApproval,
  delegationTarget,
  namedTeammates,
  indirectConsultation,
  wantsQuestionDraft,
  type Teammate,
} from '../consultation.ts'
import { workingHead } from '../working-note.ts'
import { taskOperatorLane } from '../operator-lane.ts'
import type { Turn, TurnSelection, TurnJob, TurnWorkspace, TurnConversation } from './plan.ts'

export function readRequest(turn: Turn, plan: TurnSelection & TurnJob & TurnWorkspace & TurnConversation) {
  const { p, t } = turn
  const {
    ch,
    document,
    retiredAnswer,
    live,
    selectedReview,
    buildChat,
    group,
    followup,
    composing,
    assignment,
    agent,
    taskScopedContext,
    workFollowup,
    modelEvaluationBinding,
  } = plan
  const { binding } = live
  const careJob = p.rows('select watch from watch_care_jobs where task=?', t.id)[0]
  const prJob =
    !!careJob ||
    p.rows(
      `select 1 from issue_batch_items where worker=?
        union all select 1 from issue_batch_reviews where task=?
        union all select 1 from issue_batch_repairs where task=? limit 1`,
      t.id,
      t.id,
      t.id,
    ).length > 0
  const workingRequest = !!p.rows(
    "select 1 from events where task=? and thread=? and author='owner' and kind='text' and json_extract(body,'$.workingRequest')=1 and json_extract(body,'$.text')=?",
    t.id,
    ch.id,
    t.input,
  ).length
  const editing = !!document && !t.parent && !retiredAnswer
  const telegramContext = telegramTaskScope(p, t.root)
  const telegramRepository = telegramContext?.repository
  const chiefReview = chiefReviewTurn(p, t.id)
  if (chiefReview) guardChiefSummaryOrigin(p, t.id)
  const chiefSlack = chiefSlackContext(p, t.id)
  const chiefConnector =
    chiefPrincipal(p, t) &&
    !!p.rows(
      `select 1 from events where task=coalesce((select lead from chief_review_turns where task=?),?) and author='owner'
        and json_extract(body,'$.chiefConnector') is not null limit 1`,
      t.id,
      t.id,
    ).length
  const privateDeckTasks = "select task from segments where json_extract(manifest,'$.chiefDeckReview')=1"
  const privateDeckHistory = chiefConnector && !!p.rows(privateDeckTasks + ' limit 1').length
  if (telegramRepository && String(binding.provider) === 'codex-local')
    throw Error('Use a managed provider for Telegram owner work.')
  const claudeMode = String(binding.provider) === 'claude-code'
  const antigravityMode = String(binding.provider) === 'antigravity'
  const accountMode = String(binding.provider) === 'codex-account'
  const nativeMode = accountMode || String(binding.provider) === 'codex-local'
  const directory =
    !selectedReview && !buildChat && nativeMode && !ch.peer && !group && !followup && !composing
      ? (publicRoster(p, t.owner) as (Teammate & { role: string })[])
      : []
  const brief = assignment && !ch.peer && !group && !t.parent ? assignmentBrief(p, t.owner, t.id, t.thread) : undefined
  const scheduledModelComparison = scheduledModelEvaluationOrigin(p, t.id)
  const canShareBrief = !!scheduledModelComparison || !brief || !!consultationBrief(brief, agent.name)
  const ownerRequest =
    !assignment &&
    !telegramRepository &&
    accountMode &&
    !workingRequest &&
    directory.length &&
    p.rows(
      "select id from events where thread=? and task=? and kind='text' and author='owner' and json_extract(body,'$.text')=? limit 1",
      ch.id,
      t.id,
      t.input,
    )[0]
  const named = ownerRequest ? namedTeammates(t.input, directory) : []
  const reviewLaunch = asksForAssignmentApproval(t.input)
  const sendQuestion = !reviewLaunch && indirectConsultation(t.input, named, agent.name)
  const candidates = !editing && !reviewLaunch && (sendQuestion || wantsQuestionDraft(t.input)) ? named : []
  const draftRecipient = !sendQuestion && candidates.length === 1 ? candidates[0].id : undefined
  const roster = p.rows('select id,name from roster_agents') as Teammate[]
  const delegation =
    !selectedReview &&
    !buildChat &&
    !assignment &&
    !reviewLaunch &&
    !telegramRepository &&
    !workingRequest &&
    !followup &&
    delegationTarget(t.input, roster, agent.name)
  const namedDelegate = delegation ? delegation.id : undefined
  const personal = !prJob && !editing && !group && !ch.peer && !composing && !candidates.length && !delegation
  const personalContext = personal && !taskScopedContext
  const profile = taskScopedContext ? [] : p.profileFacts(t.owner, t.input)
  const memory = taskScopedContext || telegramRepository ? {} : notebook(p, t.owner)
  const { learned, learnedVersion } =
    personalContext && !telegramRepository
      ? guidanceContext(p, t.owner, t.input)
      : { learned: [], learnedVersion: null }
  const personalWork = personal && !followup && !t.parent
  const operatorLane = !ch.peer && !group && !t.parent ? taskOperatorLane(p, t.id) : undefined
  const personalWorkContext = personalWork && personalContext
  const handoffContinuation = personal && !t.parent && !!workFollowup
  const working = personalWorkContext && !telegramRepository && !chiefSlack ? workingHead(p, t.owner) : undefined
  const workingRevision = working && !working.stale && working.body ? working.id : null
  // Only an original owner message can route an entire text response into this private note.
  const composeWorking = personalWorkContext && workingRequest
  // The host already supplies the current notebook. A standalone read has
  // no reason to dispatch a tool or create a working note as a side effect.
  // Compound instructions retain their normal tools and full task context.
  const readNotebookOnly =
    personalWorkContext &&
    !telegramRepository &&
    !composeWorking &&
    /\b(?:private|personal) notebook\b/i.test(t.input) &&
    /\b(?:read|quote|show|recall|repeat|retrieve|return|what|look up|which|check)\b/i.test(t.input) &&
    !/\b(?:save|write|edit|update|replace|change|clear|delete|create|store|share|send|ask|consult|compare|publish|search|run|open|use (?:the )?(?:tool|toolkit))\b/i.test(
      t.input,
    )
  const privateRevision = personalContext && memory.body ? memory.id : null
  const noTools =
    !!modelEvaluationBinding ||
    (!selectedReview &&
      !careJob &&
      /\b(?:no tools|without (?:using )?tools|do not use (?:any )?tools|don[’']t use (?:any )?tools)\b/i.test(t.input))

  return {
    careJob,
    prJob,
    editing,
    telegramContext,
    telegramRepository,
    chiefReview,
    chiefSlack,
    chiefConnector,
    privateDeckTasks,
    privateDeckHistory,
    claudeMode,
    antigravityMode,
    accountMode,
    nativeMode,
    directory,
    brief,
    scheduledModelComparison,
    canShareBrief,
    ownerRequest,
    reviewLaunch,
    sendQuestion,
    candidates,
    draftRecipient,
    roster,
    delegation,
    namedDelegate,
    personal,
    personalContext,
    profile,
    memory,
    learned,
    learnedVersion,
    personalWork,
    operatorLane,
    personalWorkContext,
    handoffContinuation,
    working,
    workingRevision,
    composeWorking,
    readNotebookOnly,
    privateRevision,
    noTools,
  }
}
