import { workBrief } from '../work-handoffs.ts'
import { expiredOutsideDocument } from '../document-proposals.ts'
import { hasLightModel, lightBinding, relayTurn, requestedTier } from '../model-usage.ts'
import { taskExpired } from '../source-context.ts'
import { isSideJob, sideOfThread } from '../side-sessions.ts'
import { savedWork } from '../toolkit/pr-drafts.ts'
import { readReplyPath } from './job-path.ts'
import type { Turn, TurnSelection, TurnWorkspace } from './plan.ts'
type Row = Record<string, any>

export function readConversation(turn: Turn, plan: TurnSelection & TurnWorkspace) {
  const { engine, p, t } = turn
  const { ch, historicalEdit, document, live } = plan
  const composing = p.rows(
    `select h.label, a.name, exists(select 1 from generated_handoffs g where g.task=h.task) generated, json_extract(original.body,'$.text') originalInstruction
         from message_handoffs h join active_agents a on a.id=h.recipient
         left join events e on e.task=h.task and e.author='owner' and json_extract(e.body,'$.heldInstruction') is not null
         left join events original on original.id=json_extract(e.body,'$.heldInstruction') and original.thread=e.thread and original.author='owner'
         where h.task=? and h.child is null`,
    t.id,
  )[0]
  const consultation = p.rows('select child from consultations where child=?', t.id)[0]
  const responses = p.rows(
    `select c.child answerTask,req.body request,ans.body response,ans.id answer,a.id member,a.name teammate,
          c.unavailable,child.input question, exists(select 1 from goal_consultations g where g.child=c.child) goalConsultation
          from consultations c join events req on req.id=c.request left join events ans on ans.id=c.answer
          join tasks child on child.id=c.child join agents a on a.id=child.owner
          where c.continuation=? and (c.answer is not null or c.unavailable is not null) order by c.rowid`,
    t.id,
  )
  // A side session gets its teammates' answers with its own record, and goes on working as before.
  if (isSideJob(sideOfThread(p, t.thread), t)) responses.length = 0
  else
    responses.push(
      ...p.rows(
        `select child.id answerTask,req.body request,ans.body response,ans.id answer,
        a.id member,a.name teammate,child.input question,1 delegatedWork
        from work_handoffs w join tasks child on child.id=w.child join agents a on a.id=child.owner
        join events req on req.id=w.request join events ans on ans.id=w.answer
        where child.parent=? and not exists(select 1 from consultations c where c.child=child.id) order by w.rowid`,
        t.id,
      ),
    )
  const briefForPeer = ch.peer && t.parent ? workBrief(p, t.id) : undefined
  if (ch.peer && t.parent && !briefForPeer && p.rows('select 1 from work_handoffs where child=?', t.id).length)
    throw Error('This handoff is no longer available to both participants.')
  const grouped = responses.length > 1
  function unavailable(r: Row) {
    if (r.unavailable) return r.unavailable
    if (readReplyPath(p, r.answerTask).replyAllowed?.(t.owner, r.member) === false) return 'Access unavailable'
    if (
      (grouped || r.goalConsultation) &&
      p.rows(
        `select 1 from removed_members where member=? union all
          select 1 from kit_denials where resource='team.consult' and member in (?,?) union all
          select 1 from kit_disabled where tool='team.consult' limit 1`,
        r.member,
        r.member,
        t.owner,
      ).length
    )
      return 'Access unavailable'
    if (historicalEdit ? expiredOutsideDocument(p, r.answerTask, document!.id, true) : taskExpired(p, r.answerTask))
      return 'Source changed; requires a fresh check'
  }
  const replies = responses.filter((r) => !unavailable(r))
  const followup = replies.at(-1) ?? responses.at(-1)
  const received = followup?.response && JSON.parse(followup.response)
  const { savedDrafts } = followup && !unavailable(followup) ? savedWork(p, followup.answerTask) : {}
  const draftsLeft = savedDrafts
    ? '\nUnpublished work saved by ' + followup!.teammate + ' (host record): ' + JSON.stringify(savedDrafts)
    : ''
  const findingFollowup = followup && readReplyPath(p, followup.answerTask).startedByFinding
  const specialistEvidence =
    grouped &&
    responses.map((r) => {
      const identity = { specialist: r.teammate, question: r.question }
      if (!replies.includes(r)) return { ...identity, unavailable: unavailable(r) }
      const answer: string = JSON.parse(r.response).text
      return {
        ...identity,
        answer: answer.slice(0, 4000),
        ...(answer.length > 4000 && { excerpt: true }),
        ...savedWork(p, r.answerTask),
      }
    })
  const workFollowup = followup?.goalConsultation || followup?.delegatedWork
  if (
    relayTurn({
      followup: !!followup,
      workFollowup: !!workFollowup,
      handoff: !!t.parent,
      requested: requestedTier(p, t.id),
    }) &&
    hasLightModel(p, String(live.binding.provider))
  ) {
    live.tier = 'light'
    live.binding = lightBinding(p, live.binding)
  }
  const retiredAnswer = !!followup && !grouped && !replies.length
  const missingWorkReply =
    workFollowup &&
    retiredAnswer &&
    !followup.answer &&
    ['Specialist blocked', 'Specialist interrupted'].includes(followup.unavailable)
  const ownerQuestion = followup && JSON.parse(followup.request).text
  // A bare request for a saved message is a readback. Interpretations and
  // transformations may legitimately use completely different wording.
  const expectedQuote =
    !grouped &&
    received?.verbatim &&
    !retiredAnswer &&
    !(t.conversationRevision > 1) &&
    /\bfor\s+(?:["“][^"”\n]+["”]|(?:the|that|my)\s+(?:message|note|line|phrase))\s*[.?!]*$/iu.test(ownerQuestion) &&
    !/\b(?:summari[sz]e|paraphrase|translate|interpret|rewrite|rephrase|gist|your (?:take|opinion))\b/iu.test(
      ownerQuestion,
    )
      ? String(received.text)
      : undefined
  if (ch.peer && t.parent && t.depth === 1) {
    const relay = p.relayFor(t.owner, ch.peer, t.input) ?? p.ownerRequestedHeldReply(t.id, t.owner)
    if (relay !== undefined) {
      p.tx(() => {
        p.guard(t)
        engine.contribute(p, t, relay, true)
        p.finish(t, consultation ? 'completed' : 'review_pending')
      })
      return
    }
  }

  return {
    composing,
    consultation,
    responses,
    briefForPeer,
    grouped,
    unavailable,
    replies,
    followup,
    received,
    draftsLeft,
    findingFollowup,
    specialistEvidence,
    workFollowup,
    retiredAnswer,
    missingWorkReply,
    ownerQuestion,
    expectedQuote,
  }
}
