import { ownerSetsMerge } from './apps/pr-finish.ts'
import { recordMergeDecision } from './apps/saved-merge-approval.ts'
import { resumeBehaviorDecision, unansweredDecision } from './apps/watch-care.ts'
import { conversationHasUnconfirmedEffects } from './conversation-work.ts'
import { postNextQuestion, renewSpentWindow } from './open-questions.ts'
import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'

const day = 86400000
export const answerWindows = { owner: 2 * day, agent: day }

export const unansweredContinuation =
  'The owner did not answer your question, and it has been withdrawn. Silence is not approval: do not take the action you asked about, and do not ask again. ' +
  'First check whether the blocker has already cleared. If it has, finish the work. Otherwise use the evidence you can read yourself, complete every part that does not need the answer, ' +
  'and close with what you found and what is still open. Verify the destination before repeating any external effect.'

export const evidenceIsNotTheirs =
  'The owner did not start this work and does not hold its records, so this question was not posted. Find the evidence with your own tools or ask the teammate who assigned it. ' +
  'If it cannot be found, finish with what you verified and name the gap. If only the owner can decide or approve something, ask again with two or three answers to choose from.'

export const alreadyUnanswered =
  'The owner already left your question on this assignment unanswered, so another one was not posted. Finish with what you can verify and say what is still open.'

// Work one agent handed to another, with nothing from the owner in it.
export function startedByAgent(p: Pack, root: string) {
  return !!p.one(
    `select exists(select 1 from events e join tasks t on t.id=e.task join agents a on a.id=e.author
      where t.root=? and e.kind='text' and e.rowid=(select min(x.rowid) from events x join tasks y on y.id=x.task where y.root=t.root and x.kind='text'))
    and not exists(select 1 from events e join tasks t on t.id=e.task where t.root=? and e.kind='text' and e.author='owner') yes`,
    root,
    root,
  ).yes
}

export function wentUnanswered(p: Pack, task: string) {
  return (
    p.rows(
      `select 1 from events e where e.task=? and e.kind='task_continuation' and e.author='system'
      and json_extract(e.body,'$.text')=? and not exists(select 1 from events n where n.task=e.task and n.rowid>e.rowid
        and n.author='owner' and n.kind='text')`,
      task,
      unansweredContinuation,
    ).length > 0
  )
}

// Questions that can be withdrawn without leaving a second question, a pause or an outside effect behind.
export function openQuestions(p: Pack, before = Number.MAX_SAFE_INTEGER) {
  return p
    .rows(
      `select c.id,c.version,c.scope,c.task,t.root,t.thread,max(e.at) at from cards c
    join tasks t on t.id=c.task join roots r on r.id=t.root join active_threads h on h.id=t.thread
    join events e on e.task=t.id and e.kind='card' and json_extract(e.body,'$.id')=c.id
    where c.state='pending' and c.kind='input' and t.state='waiting_for_input' and r.cancelled=0
      and json_extract(c.scope,'$.assignmentQuestion')=1 and json_extract(c.scope,'$.sourceBlocker') is null
      and not exists(select 1 from cards x where x.task=t.id and x.id!=c.id and x.state='pending')
      and not exists(select 1 from task_event_waits w where w.task=t.id and w.event is null)
      and not exists(select 1 from task_pauses where task=t.id)
      and not exists(select 1 from team_message_batches where task=t.id)
      and not exists(select 1 from durable_goal_tasks where task=t.id)
      and not exists(select 1 from issue_batch_items where worker=t.id)
    group by c.id having max(e.at)<?`,
      before,
    )
    .filter((card) => !conversationHasUnconfirmedEffects(p, card.root))
}

// A question must not hold work forever. Once its window passes, withdraw it and
// let the agent finish without the answer. This never counts as consent.
export function settleUnansweredQuestions(p: Pack, now = Date.now()) {
  let settled = 0
  for (const card of openQuestions(p, now - answerWindows.agent)) {
    if (card.at >= now - answerWindows.owner && !startedByAgent(p, card.root)) continue
    settled += p.tx(() => withdrawQuestion(p, card, unansweredContinuation))
  }
  return settled
}

export function withdrawQuestion(p: Pack, card: Row, continuation: string) {
  if (
    !p.run(
      "update cards set state='cancelled' where id=? and version=? and state in ('pending','queued')",
      card.id,
      card.version,
    ).changes
  )
    return 0
  renewSpentWindow(p, card.root)
  if (p.run("update tasks set state='queued' where id=? and state='waiting_for_input'", card.task).changes) {
    p.waitForTaskEvent(card.task, card.id)
    p.continueTaskFromEvent(card.task, card.id, continuation, 'system')
  } else {
    // The work is already going again. Its next tool result, or its next turn, carries this.
    p.event(card.thread, card.task, 'system', 'task_continuation', { text: continuation })
    p.run("update cards set answer=json_object('note',?,'unread',1) where id=?", continuation, card.id)
  }
  postNextQuestion(p, card.task)
  return 1
}

// A product choice on someone's pull request belongs to its author once the owner has passed on it.
export function settleBabysittingQuestions(p: Pack, now = Date.now()) {
  const asked = p.rows(
    `select c.*,t.thread,max(e.at) at from cards c join tasks t on t.id=c.task join roots r on r.id=t.root
      join events e on e.task=t.id and e.kind='card' and json_extract(e.body,'$.id')=c.id
      where c.state='pending' and c.kind='input' and t.state='waiting_for_input' and r.cancelled=0
        and json_extract(c.scope,'$.behaviorDecision')=1
        and not exists(select 1 from cards x where x.task=t.id and x.id!=c.id and x.state='cancelled')
      group by c.id having max(e.at)<?`,
    now - answerWindows.owner,
  )
  let settled = 0
  for (const card of asked)
    try {
      const step = p.db.isTransaction ? (run: () => void) => run() : (run: () => void) => p.tx(run)
      step(() => {
        const input = resumeBehaviorDecision(p, card)
        // The open question was what kept this pull request from merging. Silence must not lift that.
        p.run('delete from watch_merge where watch=(select watch from watch_care where task=?)', card.task)
        for (const { watch } of p.rows('select watch from watch_care where task=?', card.task)) {
          ownerSetsMerge(p, watch, false)
          recordMergeDecision(p, watch)
        }
        p.run("update cards set state='cancelled' where id=?", card.id)
        p.event(card.thread, card.task, 'system', 'task_continuation', { text: unansweredDecision })
        p.run("update tasks set state='queued',input=? where id=?", input, card.task)
      })
      settled++
    } catch {
      // The pull request moved on. Babysitting rechecks it and replaces the question.
      continue
    }
  return settled
}
