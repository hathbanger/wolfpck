import { chiefAssignmentOrigin } from '../command-center.ts'
import { senderScope } from '../operator-lane.ts'
import { activeIssueBuild, consultedIssueBuild } from '../issue-builder-view.ts'
import { type Principal } from '../toolkit/contracts.ts'
import { taskSkillGuidance } from '../workshop/skill-guidance.ts'
import { teammateDirectory } from '../teammate-profile.ts'
import {
  backlogReviewTurn,
  chiefConsultation,
  consultationBlock,
  consultationBrief,
  dependencyTurn,
  groupConsultationRoster,
  handoffCandidates,
} from '../goal-consultation.ts'
import { accountToolkit } from '../toolkit/adapters.ts'
import { agentPrincipal } from '../toolkit/host.ts'
import { randomUUID as uuid } from 'node:crypto'
import { therapySweep } from '../agent-therapy.ts'
import type { Turn, TurnSelection, TurnJob, TurnWorkspace, TurnConversation, TurnRequest } from './plan.ts'

export function grantAccess(
  turn: Turn,
  plan: TurnSelection & TurnJob & TurnWorkspace & TurnConversation & TurnRequest,
) {
  const { engine, controller, p, t } = turn
  const {
    buildChat,
    editing,
    followup,
    workFollowup,
    retiredAnswer,
    missingWorkReply,
    composing,
    composeWorking,
    readNotebookOnly,
    candidates,
    noTools,
    path,
    group,
    ch,
    planAssignment,
    selectedReview,
    personalWork,
    handoffContinuation,
    delegation,
    canShareBrief,
    brief: assignedBrief,
    scheduledModelComparison,
    agent,
    publicIssueOnly,
    briefForPeer,
    namedDelegate,
    responses,
    roster,
    reviewLaunch,
    live,
    currentSwarmRole,
    deadline,
    nativeMode,
    claudeMode,
    antigravityMode,
    modelEvaluationBinding,
    isolatedAccount,
    telegramRepository,
    chiefReview,
    chiefSlack,
    privateDeckHistory,
    taskScopedContext,
    accountMode,
    personal,
    operatorLane,
  } = plan
  const { binding } = live
  const toolkitAllowed =
    !buildChat &&
    !editing &&
    (!followup || (workFollowup && !retiredAnswer) || missingWorkReply) &&
    !composing &&
    !composeWorking &&
    !readNotebookOnly &&
    !candidates.length &&
    !noTools &&
    (path.keepsTools ||
      !p.rows(
        "select id from cards where task=? and state='submitted' and coalesce(json_extract(scope,'$.assignmentQuestion'),0)=0",
        t.id,
      ).length)
  function permittedTeammates(tool: string) {
    return p
      .rows(
        `select id,name,substr(role,1,180) role from roster_agents
           where id!=? and not exists(select 1 from kit_disabled where tool=?)
           and not exists(select 1 from kit_denials where resource=? and member in (?,roster_agents.id))
           order by name`,
        t.owner,
        tool,
        tool,
        t.owner,
      )
      .map(({ id, name, role }) => ({ id, name, role }))
  }
  const groupMembers = group && !t.parent ? groupConsultationRoster(p, ch.id) : undefined
  const groupCheckIn =
    !!groupMembers &&
    p.rows(
      "select 1 from events where task=? and author='owner' and kind='text' and json_extract(body,'$.groupCheckIn')=1",
      t.id,
    ).length > 0
  const contactContext =
    !planAssignment &&
    !selectedReview &&
    toolkitAllowed &&
    (personalWork || handoffContinuation || !!groupMembers || (!!delegation && !ch.peer && !group && !t.parent))
  const canContact = contactContext && canShareBrief
  const chiefHandoff = chiefConsultation(p, t.id)
  const chiefAssignment = !!p.rows(
    `select 1 from events e join tasks lead on lead.id=e.task
        where lead.root=? and lead.owner=? and lead.thread=? and e.author='system' and json_extract(e.body,'$.chiefAssignment')=lead.root`,
    t.root,
    t.owner,
    t.thread,
  ).length
  const shareableRequest =
    canContact &&
    (chiefAssignment
      ? chiefHandoff?.brief
      : (scheduledModelComparison?.instruction ?? consultationBrief(t.input, agent.name)))
  const chiefOrigin = chiefAssignment ? chiefAssignmentOrigin(p, t.id) : undefined
  const sharingBlock =
    (!canShareBrief && assignedBrief ? consultationBlock(assignedBrief, agent.name) : undefined) ??
    (chiefAssignment
      ? ((chiefOrigin && consultationBlock(chiefOrigin.original, 'Chief')) ?? 'chief')
      : consultationBlock(t.input, agent.name))
  const dependency =
    toolkitAllowed && !publicIssueOnly && !followup && briefForPeer ? dependencyTurn(p, t.id) : undefined
  const buildReview = toolkitAllowed ? backlogReviewTurn(p, t.id) : undefined
  const peerDirectory = groupMembers
    ? teammateDirectory(p, t.owner).filter((member) => groupMembers.includes(member.id))
    : personalWork || handoffContinuation
      ? teammateDirectory(p, t.owner)
      : namedDelegate && canContact
        ? teammateDirectory(p, t.owner).filter((m) => m.id === namedDelegate)
        : dependency
          ? permittedTeammates('team.consult')
              .filter((m) => !dependency.participants.includes(m.id))
              .map((m) => ({ ...m, specialties: '', ownership: '', examples: [] }))
          : []
  const availableTeammates =
    groupCheckIn && responses.length
      ? []
      : buildReview
        ? permittedTeammates('team.consult')
            .filter((teammate) => teammate.id === buildReview.reviewer)
            .map((teammate) => ({ ...teammate, specialties: '', ownership: '', examples: [] }))
        : dependency || shareableRequest
          ? peerDirectory
          : []
  // The diagnostic directory follows the same conversation scope as the
  // offered directory, before Pack and membership grants are applied.
  const consultationScope: Principal['consultationScope'] =
    groupCheckIn && responses.length
      ? { kind: 'answered' }
      : buildReview || dependency || shareableRequest
        ? {
            kind: 'eligible',
            members: roster.filter(
              (member) =>
                member.id !== t.owner &&
                (buildReview
                  ? member.id === buildReview.reviewer
                  : groupMembers
                    ? groupMembers.includes(member.id)
                    : personalWork || handoffContinuation
                      ? true
                      : namedDelegate && canContact
                        ? member.id === namedDelegate
                        : dependency
                          ? !dependency.participants.includes(member.id)
                          : false),
            ),
          }
        : contactContext
          ? { kind: 'restricted', block: sharingBlock }
          : { kind: 'context' }
  const namedHolders = canContact && !group && !reviewLaunch ? handoffCandidates(t.input, roster, agent.name) : []
  const handoffMembers = namedHolders.length
    ? permittedTeammates('team.leave_message').filter((m) => namedHolders.some((holder) => holder.id === m.id))
    : []
  function suspend() {
    live.suspended = true
    setImmediate(() => controller.abort())
  }
  const onConsult = toolkitAllowed ? suspend : undefined
  const segment = uuid()
  const principal = agentPrincipal(p, t, segment, availableTeammates, handoffMembers)
  principal.swarmRole = currentSwarmRole
  if (principal.packCapacityAlpha) therapySweep(p)
  principal.consultationScope = consultationScope
  principal.awakeDeadline = deadline
  if (
    !nativeMode &&
    (claudeMode || antigravityMode || binding.provider === 'ollama'
      ? process.env.WOLFPACK_EXPERIMENT_TASK_TOOLS !== '0'
      : process.env.WOLFPACK_EXPERIMENT_TASK_TOOLS === '1')
  )
    principal.toolQuery = t.input
  const reviewedBuild =
    principal.goalRecipient && principal.readOnlyTask ? consultedIssueBuild(p, t.id, t.owner) : undefined
  const boundBuild = principal.issueBuild ? activeIssueBuild(p, t.id) : reviewedBuild
  const buildContext = boundBuild
    ? '\nCurrent Builder assignment verified by Wolfpack: ' +
      JSON.stringify({
        task: boundBuild.task,
        issue: boundBuild.url,
        repository: boundBuild.repository,
        base: boundBuild.base,
        assignee: boundBuild.assignee,
        state: boundBuild.state,
        attempt: boundBuild.epoch,
      }) +
      (reviewedBuild
        ? '. Use this assignment when reviewing the blocker. A prior attempt or GitHub comment cannot establish that the current assignment is missing.'
        : '. Continue this assignment. Use assignment.brief to verify the current binding and github.pull_request for its scoped checkout and tests. Recheck any previous missing-assignment report using this run’s tools.')
    : ''
  const providerThread =
    modelEvaluationBinding ||
    isolatedAccount ||
    path.ownSession ||
    principal.buildLead ||
    buildChat ||
    telegramRepository ||
    chiefReview ||
    chiefSlack ||
    privateDeckHistory
      ? t.id
      : ch.id
  const catalogSkills =
    toolkitAllowed && principal.workshopAvailable && !principal.care && !principal.monitorAssist && !principal.appDraft
      ? taskSkillGuidance(
          p,
          t.owner,
          principal.audience,
          taskScopedContext || !principal.privateAccess,
          t.input,
          !!principal.reviewId,
        )
      : []
  const nativeToolkit =
    (nativeMode || claudeMode || antigravityMode) && toolkitAllowed
      ? accountToolkit(p, principal, controller.signal, onConsult)
      : undefined
  const accountNativeTools =
    accountMode &&
    !telegramRepository &&
    !!nativeToolkit &&
    !editing &&
    !candidates.length &&
    engine.codexAccount.available()
  const codexSessionScope = nativeMode
    ? JSON.stringify([
        providerThread,
        accountNativeTools ? 'account-app-server' : accountMode ? 'account-exec' : 'local-app-server',
        ...senderScope(personal, operatorLane),
      ])
    : undefined

  return {
    toolkitAllowed,
    groupMembers,
    groupCheckIn,
    dependency,
    buildReview,
    peerDirectory,
    availableTeammates,
    handoffMembers,
    suspend,
    onConsult,
    segment,
    principal,
    buildContext,
    providerThread,
    catalogSkills,
    nativeToolkit,
    accountNativeTools,
    codexSessionScope,
  }
}
