import { alreadyUnanswered, evidenceIsNotTheirs, startedByAgent, wentUnanswered } from '../../unanswered-questions.ts'
import type { ToolHandler } from './index.ts'
import { recordChoice, recordScreened, replaceScreened } from '../../open-questions.ts'
import { screenQuestion, type Question } from '../../question-screen.ts'
import { clipSummary } from '../../extensions/registry.ts'
import { recordedQuestionAnswers } from '../../deck-question-reconciliation.ts'
import { proposeAccess } from '../../access-proposals.ts'
import { proposeDen } from '../../dens.ts'
import { ownerNamedHire, withOwnerHireHint } from '../../owner-named-hire.ts'
import { capacityHire, capacityHiringEnabled } from '../../pack-capacity-hire.ts'
import { packSecondContacts } from '../../command-center-home.ts'
import {
  openSession,
  retireCase,
  saveCase,
  submitProposal,
  therapyBoard,
  therapyTurn,
  TherapyError,
} from '../../agent-therapy.ts'
import { readTherapyTriage } from '../../therapy-triage.ts'
import {
  checkSharing,
  consultTeammate,
  prepareConsultation,
  leaveOriginalMessage,
  SharingQuestion,
} from '../../goal-consultation.ts'
import { recordAssignmentLaunch, stageAssignmentApproval } from '../../assignment-approval.ts'
import { asksForAssignmentApproval } from '../../consultation.ts'
import { holdBuilderQuestion } from '../../issue-builder-view.ts'
import { holdOutdatedQuestion } from '../../update-refusals.ts'
import { scrub, deny, KitError, readOnlyEffects, type Row } from '../contracts.ts'
import { holdForSource, sharedSourceBlocker, tagSourceCard } from '../source-recovery.ts'
import { handoffTier, setTaskTier } from '../../model-usage.ts'
import { therapyAsk, access, withIssueLookup, type InvokeState } from '../host.ts'

async function appsDelegateTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, key, signal, result } = inv
  access(p, c, 'apps.author')
  access(p, c, 'team.consult')
  p.one(
    "select id from app_builds where id=? and builder=? and thread=? and status in ('draft','failed')",
    a.draft,
    c.member,
    c.session,
  )
  const brief = { member: a.member, topic: a.topic, focus: 'recommendation' }
  const sharing = await checkSharing(p, c, prepareConsultation(p, c, brief, { appDraft: a.draft }), signal)
  access(p, c, 'apps.author')
  access(p, c, 'team.consult')
  const child = consultTeammate(p, c, brief, key, { appDraft: a.draft, sharing })
  result.data = child
  result.summary = 'Draft delegated to the selected Pack builder.'
  result.provenance = ['task/' + child.child]
  return 'settled'
}

async function therapyTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, result, tool: t } = inv
  const lead = packSecondContacts(p)
  if (
    c.actor !== 'agent' ||
    !((c.packCapacityAlpha && lead.alpha?.member === c.member) || (c.packSecond && lead.second?.member === c.member))
  )
    deny()
  const who = { actor: 'agent' as const, member: c.member }
  try {
    if (t === 'team.therapy_list') {
      if (a.triage === true) {
        if (a.dismiss !== undefined) throw new TherapyError('Triage is read-only. Do not combine triage with dismiss.')
        const triage = readTherapyTriage(p)
        result.data = { triage }
        result.summary = `${triage.analyzedFlags} denial flags in ${triage.incidentGroups} groups${triage.truncated ? ' (sample capped)' : ''}. No flags changed.`
        return 'settled'
      }
      if (a.dismiss?.length && (c.readOnlyTask || readOnlyEffects(c))) deny()
      const board = therapyBoard(p, a as { dismiss?: string[] })
      result.data = board
      result.summary = `${board.flags.length} flag${board.flags.length === 1 ? '' : 's'}, ${board.sessions.length} open session${board.sessions.length === 1 ? '' : 's'}, ${board.watches.length} fix${board.watches.length === 1 ? '' : 'es'} under watch.`
    } else if (t === 'team.therapy_open') {
      const opened = openSession(p, who, a as { member: string; tasks?: string[]; flag?: string; note: string })
      result.data = opened
      result.summary = `Opened therapy with ${opened.name} on ${opened.incident.runs.length} run${opened.incident.runs.length === 1 ? '' : 's'}. Continue with team.therapy_turn session=${opened.session}.`
      result.provenance = ['member/' + opened.member]
    } else if (t === 'team.therapy_turn') {
      const s = a as { session: string; message: string }
      const member = String(p.one('select member from therapy_sessions where id=?', s.session).member)
      const turn = await therapyTurn(p, who, s, therapyAsk(p, member))
      result.data = turn
      result.summary = turn.proposal
        ? turn.proposal.rehearsal.length
          ? `Proposal ${turn.proposal.passed ? 'passed' : 'failed'} rehearsal (${turn.proposal.rehearsal.filter((r: { pass: boolean }) => r.pass).length}/${turn.proposal.rehearsal.length}). Cause: ${turn.cause ?? 'unclear'}.`
          : `Proposal not rehearsed: there is no regression check yet. Ask the teammate for one or save it with team.therapy_case, then continue. Cause: ${turn.cause ?? 'unclear'}.`
        : `Reply received. Cause: ${turn.cause ?? 'unclear'}. No edit proposed yet.`
    } else if (t === 'team.therapy_case') {
      const input = a as { session: string; prompt?: string; expect?: unknown; retire?: string }
      const saved = input.retire
        ? retireCase(p, who, { session: input.session, case: input.retire })
        : saveCase(p, who, { ...input, expect: input.expect })
      result.data = saved
      result.summary = input.retire
        ? `Retired that regression case; ${saved.cases} remain for this teammate.`
        : `Saved regression case ${saved.cases} for this teammate.`
    } else {
      const s = a as { session: string; summary: string }
      const member = String(p.one('select member from therapy_sessions where id=?', s.session).member)
      const submitted = await submitProposal(p, who, s, therapyAsk(p, member))
      result.data = submitted
      result.summary =
        submitted.state === 'applied'
          ? 'Applied under the owner’s auto-apply policy.'
          : 'Submitted for the owner to apply.'
    }
  } catch (error) {
    if (error instanceof TherapyError) throw new KitError('denied', error.message, 'context')
    throw error
  }
  return 'settled'
}

async function teamLeaveMessageTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, key, signal, result } = inv
  result.data = await leaveOriginalMessage(p, c, a, key, signal, () => access(p, c, 'team.leave_message'))
  result.summary = 'Scheduled private composition and delivery.'
  result.provenance = ['task/' + (result.data as Row).task]
  return 'settled'
}

async function teamAskOwnerTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, key, result } = inv
  const task = p.one("select t.* from tasks t join segments s on s.task=t.id where s.id=? and t.state='running'", c.run)
  if (a.sourceBlocker) {
    result.data = p.tx(() => {
      c.guard()
      return holdForSource(p, task, c, a.sourceBlocker)
    })
    result.summary = 'Waiting for the approved homebase through Toolkit → Sources. No chat approval is needed.'
    return 'settled'
  }
  if (c.issueBuild && c.consultationMembers?.length) {
    try {
      access(p, c, 'team.consult')
      const handoff = consultTeammate(p, c, {}, key, { builderQuestion: a.question })
      result.data = { build: task.id, ...handoff }
      result.summary = 'Queued the blocker for the backlog lead. This build will resume after the consultation.'
      result.provenance = ['task/' + handoff.child]
      return 'settled'
    } catch (error) {
      if (!(error instanceof KitError) || !['denied', 'conflict', 'limited'].includes(error.outcome)) throw error
    }
  }
  if (a.choice) {
    const recorded = p.tx(() => {
      c.guard()
      return !!a.screened && recordChoice(p, task.id, a.screened, scrub(a.choice))
    })
    if (!recorded) throw new KitError('failed', 'Set screened to the ID returned when this question was settled.')
    result.data = { recorded: a.screened }
    result.summary = 'Your choice is recorded where the owner can see and change it. Continue the work.'
    return 'settled'
  }
  // Runs once to see whether anything already settles the question, and again to post it.
  const decide = (post: boolean) =>
    p.tx(() => {
      c.guard()
      const held = holdBuilderQuestion(p, task, a.question)
      if (held) return held
      if (
        a.answerLabels &&
        (a.answerLabels.length !== a.answers?.length ||
          new Set(a.answers).size !== a.answers.length ||
          new Set(a.answerLabels).size !== a.answerLabels.length)
      )
        throw new KitError('failed', 'Supply one distinct label for each distinct answer.')
      const matches = recordedQuestionAnswers(p, { id: task.id, thread: task.thread }, a)
      const answered = matches.length === 1 ? matches[0] : undefined
      if (answered) return { card: answered.id, alreadyAnswered: true }
      const blocker = sharedSourceBlocker(p, task, c, a.question)
      if (!blocker && wentUnanswered(p, task.id)) throw new KitError('limited', alreadyUnanswered)
      if (!blocker && !a.answers && startedByAgent(p, task.root)) throw new KitError('limited', evidenceIsNotTheirs)
      if (!post && !blocker) {
        const outdated = !a.screened && holdOutdatedQuestion(p, c.run, key, { root: task.root, member: task.owner })
        return outdated ? { outdated } : undefined
      }
      if (a.answer) {
        const target = p.ownerQuestionTarget(task)
        p.event(target.thread, task.id, target.author, 'text', {
          text: scrub(a.answer),
          ...(target.routedBuildQuestion && { routedBuildQuestion: true }),
        })
      }
      if (blocker?.asked) return holdForSource(p, task, c, blocker.token)
      const card = p.askOwner(task, a.question, a.answers, a.nextStep, a.context, a.answerLabels)
      if (blocker) {
        tagSourceCard(p, card, blocker.token)
        p.finish(task, 'waiting_for_input')
        return { card }
      }
      replaceScreened(p, task.id, a.question, a.screened)
      return { card, open: true }
    })
  let settled: Row | undefined = decide(false)
  if (!settled) {
    const screen = a.screened ? undefined : await screenQuestion(p, task, a as Question, inv.signal)
    settled = screen
      ? p.tx(() => {
          c.guard()
          return { settled: recordScreened(p, task, p.questionScope(task, a as Question), screen), ...screen }
        })
      : decide(true)!
  }
  const data = settled as Row
  result.data = data
  const unposted =
    (data.settled || data.outdated) && a.answer
      ? ' Your answer text was not posted either, so include it in your reply.'
      : ''
  result.summary = data.outdated
    ? 'Not posted. Wolfpack was updated since this job was refused or failed at: ' +
      data.outdated +
      '. If your question depends on one of those results, check the current state and try it again first. If it does not, or the new attempt fails too, ask again and the question is posted.'
    : data.decision === 'already_answered'
      ? 'Not posted. The owner already said: “' +
        clipSummary(data.quote, 240) +
        '”' +
        (data.answering ? ' when asked “' + clipSummary(data.answering, 160) + '”' : '') +
        '. Continue from those words. They are information, not approval: any action still passes its own check. If they do not settle it, ask again with screened set to ' +
        data.settled +
        '.'
      : data.decision === 'agent_can_settle'
        ? 'Not posted. You can settle this: ' +
          clipSummary(data.reason, 200) +
          ' Decide, record it with screened=' +
          data.settled +
          ' and choice, and continue. If only the owner can decide, ask again with screened alone.'
        : data.alreadyAnswered
          ? 'The owner already answered this question on this assignment. Read the recorded decision and continue the authorized work. A separate action still needs its own approval when required.'
          : 'build' in data
            ? 'Recorded the blocker for the backlog lead to review.'
            : data.open
              ? 'The owner has your question. Keep working: finish everything that does not depend on the answer, and do not assume it or take the action you asked about. The answer appears as ownerAnswers in a later tool result. If nothing else is left, end your turn with one short line; the answer will continue this assignment.'
              : 'Your question is waiting in the owner’s conversation.'
  result.summary += unposted
  return 'settled'
}

async function teamDenTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, result } = inv
  const draft = proposeDen(p, c, a)
  result.data = draft
  result.summary =
    'Den proposed. The exact roster and a Create Den action will appear with your reply. The owner can choose it or answer yes. Never ask them to type a code. No wolves or schedules created.'
  return 'settled'
}

async function teamAccessTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, result } = inv
  const draft = proposeAccess(p, c, a)
  result.data = draft
  result.summary = draft.settings.length
    ? 'Nothing is open yet. Your reply will show the exact list with one button that opens it all and continues this chat. Say in a sentence what the access is for. Do not repeat the list or add other steps for the owner.'
    : 'Those tools are already on, so there is nothing to open. If one still fails, the cause is something else.'
  return 'settled'
}

async function teamHireTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, result } = inv
  const input = { skill: a.skill, name: a.name, role: a.role }
  const hire = ownerNamedHire(p, c, input) ?? withOwnerHireHint(p, c, input.name, () => capacityHire(p, c, input))
  const member = { id: hire.member, name: hire.name }
  if (!c.consultationMembers?.some((m) => m.id === hire.member))
    c.consultationMembers = [...(c.consultationMembers ?? []), member]
  if (c.consultationScope?.kind === 'eligible' && !c.consultationScope.members.some((m) => m.id === hire.member))
    c.consultationScope = { kind: 'eligible', members: [...c.consultationScope.members, member] }
  result.data = hire
  result.summary = `${hire.reused ? 'Reused' : 'Recruited'} ${hire.name} for ${hire.skill}. Assign new work using team.consult member=${hire.member}.`
  result.provenance = ['member/' + hire.member]
  return 'settled'
}

async function teamConsultTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, key, signal, result } = inv
  inv.inConsultation = true
  const origin = p.rows('select t.input from tasks t join segments s on s.task=t.id where s.id=?', c.run)[0]
  const approval = a.approval === true || (!!origin && asksForAssignmentApproval(origin.input))
  const draft = await withIssueLookup(p, c, signal, () => prepareConsultation(p, c, a))
  const sharing = await checkSharing(p, c, draft, signal)
  signal.throwIfAborted()
  access(p, c, 'team.consult')
  const send = () => {
    if (!approval) return consultTeammate(p, c, a, key, { sharing })
    const plan = prepareConsultation(p, c, a, { sharing })
    const staged = stageAssignmentApproval(p, c, plan, a, key, sharing)
    if (staged.state === 'pending') return
    return consultTeammate(
      p,
      c,
      a,
      key,
      staged.state === 'allowed'
        ? {
            sharing,
            approval: { finish: (child) => recordAssignmentLaunch(p, plan.task, staged.details, key, child) },
          }
        : { sharing },
    )
  }
  let group
  try {
    group = await withIssueLookup(p, c, signal, send)
  } catch (error) {
    if (!(error instanceof SharingQuestion)) throw error
    p.tx(() => {
      c.guard()
      result.data = { card: error.ask(p) }
    })
    result.outcome = 'waiting_for_authorization'
    result.summary = 'Asked the owner whether this teammate may help. The work resumes with their answer.'
    return 'settled'
  }
  if (!group) {
    result.outcome = 'waiting_for_authorization'
    result.summary = 'Waiting for the owner to approve the background assignment.'
    return 'settled'
  }
  result.data = group
  const children = [group, ...(group.additional ?? [])]
  const handedOn =
    p.rows('select 1 from segments s join tasks t on t.id=s.task where s.id=? and t.parent is not null', c.run).length >
    0
  const tiers = [a, ...(a.additional ?? [])].map((spec: Parameters<typeof handoffTier>[0]) =>
    c.swarmRole === 'coordinator' ? ('standard' as const) : handoffTier(spec, a.mode, handedOn),
  )
  children.forEach((child, i) => {
    if (child?.child && !child.capacity?.reused) setTaskTier(p, child.child, tiers[i])
  })
  const route = group.capacity
  if (route) {
    const reason = {
      available: 'the preferred qualified teammate was available',
      available_backup: 'an eligible backup was available ahead of busier or ineligible choices',
      qualified_pool_busy: 'all eligible candidates were busy; this is the least-loaded eligible queue',
      pack_paused: 'the Pack is paused; the work will wait for resume',
    }[route.reason]
    result.summary = route.reused
      ? `Reused the existing assignment to ${route.member.name}; no new work was queued.`
      : `Queued with ${route.member.name}: ${reason}.`
    if (route.shortage) {
      result.summary += ` ${route.shortage.roots} distinct ${route.shortage.skill} requests queued while the qualified pool was busy in the last ${route.shortage.windowDays} days.`
      result.summary += capacityHiringEnabled(p, c.member)
        ? ' Owner-enabled automatic recruitment allows one additional specialist with team.hire; no specialist has been created yet.'
        : ' Automatic recruitment is off. Recommend one additional specialist to the owner; no specialist has been created.'
    }
  } else
    result.summary =
      'updated' in group && group.updated
        ? 'Your new wording was sent to the teammate who already has this assignment. No second assignment was started.'
        : group.mode === 'assign'
          ? 'Background work queued. Continue this assignment. Reports will arrive in this conversation.'
          : children.length === 1
            ? 'Queued a question for the teammate.'
            : 'Queued questions for ' + children.length + ' specialists.'
  result.provenance = children.map((child) => 'task/' + child.child)
  return 'settled'
}

export const teamHandlers = {
  'apps.delegate': appsDelegateTool,
  'team.therapy_list': therapyTool,
  'team.therapy_open': therapyTool,
  'team.therapy_turn': therapyTool,
  'team.therapy_case': therapyTool,
  'team.therapy_submit': therapyTool,
  'team.leave_message': teamLeaveMessageTool,
  'team.ask_owner': teamAskOwnerTool,
  'team.access': teamAccessTool,
  'team.den': teamDenTool,
  'team.hire': teamHireTool,
  'team.consult': teamConsultTool,
} satisfies Record<string, ToolHandler>
