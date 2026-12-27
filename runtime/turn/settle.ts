import { confirmNotes } from '../watering-notes.ts'
import { finishSwarmWorker } from '../swarm-state.ts'
import { finishIncompleteSwarmWorker } from '../swarm-board.ts'
import { finishOwnerGoalTurn, goalForTask } from '../durable-goals.ts'
import { finishWorkWatchDelivery } from '../work-watches.ts'
import { guardChiefSummaryOrigin } from '../command-center.ts'
import { scopedScoutReceipt } from '../workshop/skill-scout.ts'
import { conversationDelivery, workForTask } from '../conversation-work.ts'
import { scrub } from '../toolkit/contracts.ts'
import { supersededReview } from '../task-inbox.ts'
import { finishBehaviorDecision, recordUnreportedCare } from '../apps/watch-care.ts'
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
import { requestedWolfpage, saveWolfpage } from '../wolfpage.ts'
import {
  matchingPublicReportPage,
  ownerPageOutcome,
  ownerReportDelivery,
  saveOwnerReportPage,
  substantialOwnerOutput,
} from '../owner-report-page.ts'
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
import { ReviewHeadChanged } from './review-head.ts'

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
    automaticReview,
    investigation,
    hostReply,
    prJob,
    buildConsultation,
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
    if (hostReply === undefined) confirmNotes(p, t.id, segment)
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
    if (
      principal.reviewId &&
      ['submitted', 'changes-requested'].includes(
        p.rows('select status from improvement_reviews where id=? and task=?', principal.reviewId, t.id)[0]?.status,
      )
    ) {
      if (!automaticReview)
        p.event(ch.id, t.id, 'system', 'error', {
          text: 'Dexter ended this turn before recording a review decision. Retry the review to continue with the same evidence.',
        })
      p.finish(t, 'blocked')
      return
    }
    if (investigation) {
      p.run('update dexter_investigations set diagnosis=? where task=?', scrub(result.text).slice(0, 4000), t.id)
      finish('completed')
      return
    }
    if (automaticReview) {
      finish('completed')
      return
    }
    if (principal.care) {
      const status = p.rows(
        'select disposition from watch_care where watch=? and task=?',
        principal.care.watch,
        t.id,
      )[0]
      if (status) {
        if (status.disposition === 'needs_decision' && finishBehaviorDecision(p, t)) return
        if (!status.disposition)
          recordUnreportedCare(
            p,
            t.id,
            'The repair ended without recording an outcome. Verify the current commit and any completed GitHub operations before retrying.',
          )
        finish(status.disposition ? 'completed' : 'blocked')
        p.run(
          "update github_watches set next_at=min(next_at,?) where id=? and status='watching'",
          Date.now(),
          principal.care.watch,
        )
      } else p.finish(t, 'cancelled')
      return
    }
    if (hostReply === undefined && !prJob && !buildConsultation && !principal.swarmRole && stillOwnsSelection())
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
    if (ch.peer && t.parent) {
      const swarmState =
        principal.swarmRole === 'worker' &&
        (finishSwarmWorker(p, { id: t.id, root: t.root }, segment) ??
          finishIncompleteSwarmWorker(p, principal, { id: t.id, thread: t.thread }, result.text))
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
    } else {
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
      const needsPage =
        delivery &&
        delivery.format !== 'chat' &&
        (delivery.format === 'page' || delivery.format === 'public' || substantialOwnerOutput(result.text))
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
      const page =
        !typed && needsPage && !actionBlocked
          ? saveOwnerReportPage(p, reportTask, segment, delivery.source, result.text)
          : undefined
      const publicPage =
        page && delivery?.format === 'public' ? matchingPublicReportPage(p, reportTask, result.text) : undefined
      const publicBlocked = !!page && delivery?.format === 'public' && !publicPage
      const pageBlocked = (!!needsPage || !!wolfpage) && !actionBlocked && !page && !typed
      const causal = p.event(ch.id, t.id, t.owner, 'text', {
        text: typed
          ? `[Open your Wolf${wolfpage}](${typed.url}) · Sign in to open.`
          : wolfpage && telegramContext && !actionBlocked
            ? `I couldn’t save that Wolf${wolfpage}. Please check the question and choices or the plan steps and try again.`
            : savedWorking
              ? 'Updated my working note.'
              : publicPage
                ? `${ownerPageOutcome(result.text)}[Open the full report on Wolfpack Pages](${publicPage}).`
                : page
                  ? `${publicBlocked ? 'Full public publication could not be verified. ' : ownerPageOutcome(result.text)}[Open the full result on your Wolfpack Page](#owner-page/${page}).`
                  : pageBlocked
                    ? 'The full result could not be saved to an authenticated Wolfpack Page. No report was delivered.'
                    : result.text,
        ...(page ? { ownerPage: page } : {}),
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
      if (actionBlocked || pageBlocked || publicBlocked) {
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
      !ch.peer && !t.parent && goalForTask(p, t.id)?.state !== 'done'
        ? p.rows(
            `select json_extract(manifest,'$.refusedAssignment') reason from segments
              where task=? and json_extract(manifest,'$.refusedAssignment') is not null
                and not exists(select 1 from segments where task=? and json_extract(manifest,'$.assigned') is not null)
              order by rowid desc limit 1`,
            t.id,
            t.id,
          )[0]
        : undefined
    if (refused) {
      const { name } = p.one('select name from agents where id=?', t.owner)
      p.event(t.thread, t.id, 'system', 'error', {
        text: `Blocked: ${name} was not permitted to assign work (team.consult), so nothing was assigned. ${refused.reason}`,
      })
      p.finish(t, 'blocked')
      return
    }
    if (noticeGithubSignIn(p, t, segment)) {
      p.finish(t, 'blocked')
      return
    }
    p.finish(t, ch.peer && t.parent && !consultation ? 'review_pending' : finishOwnerGoalTurn(p, t.id))
  })
}
