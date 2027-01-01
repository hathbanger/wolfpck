import { confirmNotes } from '../watering-notes.ts'
import { finishOwnerGoalTurn, goalForTask } from '../durable-goals.ts'
import { unsettledState } from '../open-questions.ts'
import { noteStop, resumeNow } from '../run-stops.ts'
import { forgetRefusals } from '../refused-assignment.ts'
import { openRefusal } from './refused-assignment.ts'
import { confirmAnswers } from '../side-answers.ts'
import { finishWorkWatchDelivery } from '../work-watches.ts'
import { guardChiefSummaryOrigin } from '../command-center.ts'
import { scopedScoutReceipt } from '../workshop/skill-scout.ts'
import { conversationDelivery, workForTask } from '../conversation-work.ts'
import { scrub } from '../toolkit/contracts.ts'
import { supersededReview } from '../task-inbox.ts'
import { stageDocument } from '../document-proposals.ts'
import { chiefWorkerPages, deliverChiefOwnerReport } from '../goal-consultation.ts'
import { replyActions } from '../reply-actions.ts'
import { noticeToolLimit } from '../job-budget-renewals.ts'
import { githubSignInReason, noticeGithubSignIn } from '../github-sign-in.ts'
import { access } from '../toolkit/host.ts'
import { randomUUID as uuid } from 'node:crypto'
import { checkHeldMessageSources } from '../work-handoffs.ts'
import { submittedWorkBrief } from '../work-brief.ts'
import { accessPreview } from '../access-proposals.ts'
import { denPreview } from '../dens.ts'
import { requestedWolfpage, saveWolfpage, wolfpageName } from '../wolfpage.ts'
import { ownerReportDelivery, ownerReportReply } from '../owner-report-page.ts'
import { checkFollowUp } from '../follow-through.ts'
import { contextExpired, reconcileSources, taskExpired } from '../source-context.ts'
import { isCouncil } from '../council.ts'
import { agentWorking } from '../working-note.ts'
import type {
  Turn,
  TurnSelection,
  TurnWorkspace,
  TurnConversation,
  TurnRequest,
  TurnAccess,
  TurnManifest,
  TurnRequestPrompt,
  TurnGuidance,
  TurnPrompt,
  TurnSources,
  TurnHostReply,
  TurnReply,
} from './plan.ts'
import { confirmNews } from '../side-news.ts'
import { confirmReturns } from '../side-returns.ts'
import { settleRepair } from './pr-repair.ts'
import { ReviewHeadChanged } from './review-head.ts'

// A goal verdict can commit just before a crash. Reuse its exact answer, scope
// and delivery route. Never run another model turn or repeat a public write.
export function recoverGoalReply(p: Turn['p'], t: Turn['t']) {
  const verdict = p.rows(
    `select rowid, body from events where task=? and author='system'
    and kind='goal_assessment' and json_extract(body,'$.verdict')='met' order by rowid desc limit 1`,
    t.id,
  )[0]
  if (
    !verdict ||
    p.rows(`select 1 from events where task=? and author=? and kind='text' and rowid>?`, t.id, t.owner, verdict.rowid)
      .length
  )
    return
  const { finalText, run, nomination } = JSON.parse(verdict.body)
  if (!finalText) return
  // Older verdicts identified their segment only through the evidence nomination.
  const segment =
    run ??
    (nomination?.startsWith('deliverable:')
      ? nomination.slice('deliverable:'.length)
      : p.rows(
          `select json_extract(body,'$.run') run from events where task=? and id=? and kind='goal_evidence'`,
          t.id,
          nomination ?? null,
        )[0]?.run)
  const task = { id: t.id, thread: t.thread, root: t.root, owner: t.owner }
  reconcileSources(p)
  const delivery = ownerReportDelivery(p, task)
  if (
    !delivery ||
    !segment ||
    !p.rows('select 1 from segments where id=? and task=? and thread=?', segment, t.id, t.thread).length ||
    contextExpired(p, segment) ||
    taskExpired(p, t.id)
  ) {
    p.event(t.thread, t.id, 'system', 'error', {
      text: 'This answer needs a fresh check of its sources and destination.',
    })
    return 'blocked'
  }
  const report = ownerReportReply(p, task, segment, finalText, delivery)
  p.event(t.thread, t.id, t.owner, 'text', {
    text: report.text,
    segment,
    defaultView: 'full',
    ...(report.page && { ownerPage: report.page }),
  })
  if (report.blocked) return 'blocked'
  checkFollowUp(p, task, finalText, t.input)
}

export function settleTurn(
  turn: Turn,
  plan: TurnSelection &
    TurnWorkspace &
    TurnConversation &
    TurnRequest &
    TurnAccess &
    TurnManifest &
    TurnRequestPrompt &
    TurnGuidance &
    TurnPrompt &
    TurnSources &
    TurnHostReply &
    TurnReply,
) {
  const { engine, p, t } = turn
  const {
    segment,
    selectedReply,
    grouped,
    briefForPeer,
    workFollowup,
    taskUpdates,
    hasMemorySources,
    checkSources,
    result,
    composing,
    stillOwnsSelection,
    ch,
    principal,
    hostReply,
    path,
    editing,
    document,
    followup,
    draft,
    sendQuestion,
    ownerRequest,
    chiefWorker,
    scheduled,
    ownerAnswers,
    composeWorking,
    personal,
    toolkitAllowed,
    chiefReview,
    ownerPageEligible,
    reportTask,
    wolfpage,
    telegramContext,
    replyOrigin,
    replies,
    privateRevision,
    learnedVersion,
    operatorLane,
    consultation,
  } = plan
  // A path that would report success has to pass the GitHub sign-in check first.
  const finish = (state: Parameters<typeof p.finish>[1]) =>
    p.finish(t, state === 'completed' && noticeGithubSignIn(p, t, segment) ? 'blocked' : state)
  p.tx(() => {
    p.guard(t)
    if (hostReply === undefined) {
      confirmNotes(p, t.id, segment)
      confirmReturns(p, segment)
      confirmNews(p, segment)
      confirmAnswers(p, segment)
    }
    if (
      p.rows(
        `select 1 from kit_exposure x join kit_epoch e on x.member=e.member and x.resource=e.resource where x.context=? and x.epoch<e.epoch limit 1`,
        segment,
      ).length
    )
      throw Error('Access changed during this turn. Retry using the current permissions.')
    if (supersededReview(p, t)) throw new ReviewHeadChanged()
    if (selectedReply || grouped || briefForPeer || workFollowup || taskUpdates.length || hasMemorySources)
      checkSources()
    p.run('update segments set leaf=? where id=?', result.leaf, segment)
    if (composing) {
      const request = p.one(
        "select id from events where task=? and author='owner' and kind='text' order by rowid desc limit 1",
        t.id,
      )
      checkHeldMessageSources(p, t, segment)
      p.sendHeldMessage(t, request.id, result.text)
      if (stillOwnsSelection()) p.run('update threads set previous_binding=NULL where id=?', ch.id)
      return
    }
    if (path.settle?.(result.text, finish)) return
    if (settleRepair(p, t, principal, finish)) return
    if (hostReply === undefined && path.savesSession && stillOwnsSelection())
      p.run('update threads set file=?,previous_binding=NULL where id=?', result.file, ch.id)
    if (editing && document) {
      checkSources()
      stageDocument(p, t, document, result.text, segment, followup?.answer)
      return
    }
    if (draft && sendQuestion && ownerRequest) {
      p.consult(t, draft.recipient, ownerRequest.id, draft.question)
      p.finish(t, 'waiting_for_teammate')
      return
    }
    const unsettled = unsettledState(p, t.id)
    if (unsettled && t.parent) {
      // Whoever assigned this gets one result, once the owner's answer is in it.
      if (result.text.trim()) p.event(ch.id, t.id, t.owner, 'text', { text: result.text, segment })
      p.finish(t, unsettled)
      return
    }
    if (ch.peer && t.parent) {
      const swarmState = path.workerState?.(principal, segment, result.text)
      if (swarmState) {
        finish(swarmState)
        return
      }
      if (principal.prReview) {
        const { receipt } = p.one('select receipt from consultation_pr_reviews where child=?', t.id)
        if (!receipt) result.text = 'GitHub review publication is unconfirmed. ' + result.text
        else if (!result.text.includes(receipt))
          result.text = 'Posted my [GitHub review](' + receipt + ').\n\n' + result.text
      }
      if (chiefWorker?.hostedReport) {
        const links = chiefWorkerPages(p, t)
        if (!links.length) {
          let canPublish = false
          try {
            access(p, principal, 'pages.publish')
            canPublish = true
          } catch {}
          const budget = p.one('select request_limit,budget_windows,requests from roots where id=?', t.root)
          if (
            canPublish &&
            (budget.request_limit === null || budget.requests < budget.request_limit * budget.budget_windows) &&
            !p.rows(
              "select 1 from events where task=? and kind='task_continuation' and json_extract(body,'$.chiefReportRetry')=1",
              t.id,
            ).length
          ) {
            p.event(t.thread, t.id, 'system', 'task_continuation', {
              chiefReportRetry: 1,
              text:
                'The host has no published page for the requested report. You are the selected worker and own its publication. Use pages.publish with information cleared to share, then deliver the verified link. If you cannot, explain the actual blocker. Your prior draft findings (data): ' +
                scrub(result.text).slice(0, 6000),
            })
            p.finish(t, 'queued')
            return
          }
          result.text = 'The requested hosted report has no verified publication receipt.\n\n' + result.text
        } else {
          const missing = links.filter((link) => !result.text.includes(link))
          if (missing.length) result.text += '\n\nVerified hosted report:\n' + missing.join('\n')
        }
      }
      // The delegating agent reads this reply, so it has to say the work did not finish.
      const signIn = githubSignInReason(p, segment)
      if (signIn) result.text = signIn + '\n\n' + result.text
      const directReport = deliverChiefOwnerReport(p, t, result.text, segment)
      engine.contribute(
        p,
        t,
        result.text +
          (directReport
            ? '\n\nWolfpack delivered my report to the owner in my personal chat (receipt ' + directReport + ').'
            : ''),
      )
    } else if (!path.wordless || result.text.trim()) {
      const scout = scopedScoutReceipt(p, t.id)
      if (scout) {
        finish('completed')
        return
      }
      const brief = submittedWorkBrief(p, t.id)
      if (brief && principal.externalConversation) result.text = brief.slack
      else if (scheduled && (brief || (principal.workWatch && !ownerAnswers.length && !workFollowup))) {
        if (principal.workWatch) finishWorkWatchDelivery(p, t.id, segment)
        finish('completed')
        return
      }
      const savedWorking = composeWorking ? agentWorking(p, t, segment, result.text.trim()) : undefined
      const actions = personal && toolkitAllowed ? replyActions(p, t.id, ch.id, t.owner, segment) : {}
      if (chiefReview) guardChiefSummaryOrigin(p, t.id)
      const proposal =
        principal.packCapacityAlpha && principal.ownerPeople
          ? (denPreview(p, t.id) ?? accessPreview(p, t.id, result.text))
          : undefined
      const delivery =
        !proposal && ownerPageEligible && !savedWorking && !draft ? ownerReportDelivery(p, reportTask) : undefined
      const actionBlocked = 'replyBlocked' in actions && actions.replyBlocked === true
      const typed =
        wolfpage &&
        !proposal &&
        !savedWorking &&
        !draft &&
        !actionBlocked &&
        requestedWolfpage(p, reportTask) === wolfpage
          ? saveWolfpage(p, reportTask, wolfpage, result.text)
          : undefined
      const report =
        !typed && delivery && !actionBlocked
          ? ownerReportReply(p, reportTask, segment, result.text, delivery)
          : undefined
      const pageBlocked = !!wolfpage && !actionBlocked && !report?.page && !typed
      const causal = p.event(ch.id, t.id, t.owner, 'text', {
        text:
          typed && wolfpage
            ? `[Open your ${wolfpageName[wolfpage]}](${typed.url}) · Sign in to open.`
            : wolfpage && telegramContext && !actionBlocked
              ? wolfpage === 'release'
                ? 'I couldn’t save that WolfRelease. Please include a short summary, changes and verification, then try again.'
                : `I couldn’t save that Wolf${wolfpage}. Please check the question and choices or the plan steps and try again.`
              : savedWorking
                ? 'Updated my working note.'
                : pageBlocked
                  ? 'The full result could not be saved to an authenticated Wolfpack Page. No report was delivered.'
                  : (report?.text ?? result.text),
        ...(report?.page ? { ownerPage: report.page } : {}),
        ...(replyOrigin && {
          quote: { id: replyOrigin.id, author: 'owner', text: String(replyOrigin.text).slice(0, 160) },
        }),
        ...(scheduled
          ? {
              routineId: scheduled.routine,
              routine: 'Routine · ' + scheduled.slot + (scheduled.occurrences ? ' of ' + scheduled.occurrences : ''),
            }
          : {}),
        defaultView: 'full',
        ...(workForTask(p, t.id) ? {} : conversationDelivery(p, t.id)),
        ...(t.conversationRevision && { executionRevision: t.conversationRevision }),
        ...actions,
        ...proposal,
        ...(savedWorking ? { workingSaved: savedWorking } : {}),
        ...(followup?.answer && (!grouped || replies.length) ? { source: followup.answer } : {}),
        ...(grouped ? { sources: replies.map((r) => r.answer) } : {}),
        segment,
        ...(privateRevision ? { privateRevision } : {}),
        ...(learnedVersion && { learnedVersion }),
        ...(draft ? { draft } : {}),
        ...operatorLane,
      })
      if (personal && !t.parent) checkFollowUp(p, reportTask, result.text, t.input)
      if (principal.workWatch) finishWorkWatchDelivery(p, t.id, segment)
      if (workFollowup && !replies.some((r) => JSON.parse(r.response).verbatim))
        p.run(
          `insert into work_outcomes(task,event) select ?,? where exists
              (select 1 from work_handoffs w join tasks child on child.id=w.child where child.parent=?)
              on conflict(task) do update set event=excluded.event`,
          t.id,
          causal,
          t.id,
        )
      if (actionBlocked || pageBlocked || report?.blocked) {
        p.finish(t, 'blocked')
        return
      }
      const group = p.rows('select members from groups where id=?', ch.id)[0]
      if (group && !isCouncil(p, ch.id))
        for (const to of JSON.parse(group.members) as string[])
          if (to !== t.owner)
            p.queue({
              v: 1,
              pack: p.id,
              id: uuid(),
              kind: 'info',
              from: t.owner,
              to,
              root: t.root,
              thread: ch.id,
              task: t.id,
              parent: causal,
              text: result.text.slice(0, 8000),
              expires: Date.now() + 3600000,
            })
    }
    if (!ch.peer && !t.parent && goalForTask(p, t.id)?.state !== 'done' && noticeToolLimit(p, t, segment)) {
      p.finish(t, 'blocked')
      return
    }
    const refused =
      !ch.peer && !t.parent && !unsettled && goalForTask(p, t.id)?.state !== 'done' ? openRefusal(p, t) : undefined
    if (refused && resumeNow(p, t, 'unassigned')) {
      forgetRefusals(p, t.id)
      return
    }
    if (refused) {
      const { name } = p.one('select name from agents where id=?', t.owner)
      noteStop(p, t, 'unassigned')
      p.event(t.thread, t.id, 'system', 'error', {
        cause: 'unassigned',
        text: `${name} could not hand this work to a teammate, so nobody is working on it. Retry it, or tell ${name} how to go on.`,
        detail: refused,
      })
      p.finish(t, 'blocked')
      return
    }
    if (noticeGithubSignIn(p, t, segment)) {
      p.finish(t, 'blocked')
      return
    }
    if (path.ended && !unsettled) {
      path.ended(result.text)
      return
    }
    p.finish(t, unsettled ?? (ch.peer && t.parent && !consultation ? 'review_pending' : finishOwnerGoalTurn(p, t.id)))
  })
}
