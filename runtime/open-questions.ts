import { conversationHasUnconfirmedEffects } from './conversation-work.ts'
import { hasLeadUpdate } from './lead-brief.ts'
import { limits, type Pack } from './store.ts'
import { KitError, type Row } from './toolkit/contracts.ts'

// A question an agent asked while carrying out an assignment. Asking does not stop the assignment, so its card can be
// open while the task is running, queued or waiting for a teammate. Card states:
//   queued     another question from the same task is open; this one is posted when that one closes
//   pending    the owner can answer it
//   screened   it was settled without the owner, who can still answer it
//   replaced   it was screened, and the agent then asked the owner after all
//   submitted, cancelled
const asked = "kind='input' and json_extract(scope,'$.assignmentQuestion')=1"
const waitingQuestions = 3

export function hasOpenQuestion(p: Pack, task: string) {
  return p.rows(`select 1 from cards where task=? and state='pending' and ${asked}`, task).length > 0
}

/** What a finished turn becomes while its questions are unsettled. Work is never complete with one open. */
export function unsettledState(p: Pack, task: string) {
  // The answer arrived after the last tool result this turn could read.
  if (
    p.rows(
      "select 1 from cards where task=? and state in ('submitted','cancelled') and json_extract(answer,'$.unread')=1",
      task,
    ).length
  )
    return 'queued' as const
  if (hasLeadUpdate(p, task)) return 'queued' as const
  return hasOpenQuestion(p, task) ? ('waiting_for_input' as const) : undefined
}

/** A teammate's reply can close the lead's task directly. An unsettled question keeps it open. */
export function reopenUnsettled(p: Pack, task: string) {
  const state = unsettledState(p, task)
  if (state) p.run("update tasks set state=? where id=? and state='completed'", state, task)
}

export function queueQuestion(p: Pack, task: Row, scope: Row): string {
  const waiting = p.rows(
    `select id,json_extract(scope,'$.question') question from cards where task=? and state='queued' and ${asked} order by rowid`,
    task.id,
  )
  const same = !scope.approval && waiting.find((card) => card.question === scope.question)
  if (same) return same.id
  if (waiting.length >= waitingQuestions)
    throw Error('Three more questions are already waiting for the owner. Continue the work that does not need them.')
  const id = crypto.randomUUID()
  p.run(
    "insert into cards(id,task,kind,scope,state) values(?,?,'input',?,'queued')",
    id,
    task.id,
    JSON.stringify(scope),
  )
  return id
}

/** An approval is bound to one exact action, so it always gets its own card. It can wait behind an ordinary question. */
export function checkApprovalOpen(p: Pack, task: string) {
  if (
    p.rows(
      "select 1 from cards where task=? and kind='input' and state in ('pending','queued') and json_extract(scope,'$.approval')=1",
      task,
    ).length
  )
    throw new KitError('conflict', 'This assignment already has an approval waiting for the owner.')
}

export function postNextQuestion(p: Pack, task: string) {
  if (hasOpenQuestion(p, task)) return
  const next = p.rows(
    `select id from cards where task=? and state='queued' and ${asked} order by rowid limit 1`,
    task,
  )[0]
  if (!next) return
  p.run("update cards set state='pending' where id=?", next.id)
  p.announceQuestion(p.one('select * from tasks where id=?', task), next.id)
}

// Asking may have used the last of the budget. One window pays for the work that follows.
export function renewSpentWindow(p: Pack, root: string) {
  p.run(
    `update roots set ms=min(ms,budget_windows*?),budget_windows=budget_windows+1 where id=?
      and (requests>=budget_windows*request_limit-1 or ms>=budget_windows*?)`,
    limits.computeMs,
    root,
    limits.computeMs,
  )
}

/** Carries an answer to the work that asked. A running turn reads it in its next tool result. */
export function continueWithAnswer(p: Pack, card: string, task: string) {
  const { state, root } = p.one('select state,root from tasks where id=?', task)
  if (state === 'waiting_for_input' || state === 'completed') {
    renewSpentWindow(p, root)
    p.run("update tasks set state='queued' where id=? and state=?", task, state)
  } else if (state === 'blocked' || state === 'interrupted') {
    try {
      p.retry(task, true)
    } catch {
      // Something else holds this work, and its own card says what. The answer is saved for when it continues.
    }
  } else if (state !== 'queued') p.run("update cards set answer=json_set(answer,'$.unread',1) where id=?", card)
}

/** Every new attempt is given all recorded answers in its prompt. */
export function readAnswers(p: Pack, task: string) {
  p.run(
    "update cards set answer=json_remove(answer,'$.unread') where task=? and state in ('submitted','cancelled') and json_extract(answer,'$.unread')=1",
    task,
  )
}

/** Answers that arrived during this run, for the tool result it is about to read. */
export function takeAnswers(p: Pack, run: string) {
  const answers = p.rows(
    `select c.id,c.task,json_extract(c.scope,'$.question') question,json_extract(c.answer,'$.answer') answer,json_extract(c.answer,'$.note') note
      from segments s join tasks t on t.id=s.task join cards c on c.task=t.id
      where s.id=? and t.state='running' and c.state in ('submitted','cancelled') and json_extract(c.answer,'$.unread')=1 order by c.rowid`,
    run,
  )
  if (!answers.length) return
  readAnswers(p, answers[0].task)
  return answers.map(({ question, answer, note }) =>
    note
      ? { question: question as string, closed: note as string }
      : {
          question: question as string,
          answer: answer as string,
          meaning:
            'The owner just answered your question. Use it now. Any other action still needs its own approval when required.',
        },
  )
}

/** A teammate's reply can resume the lead in a new task. Its unsettled questions go along. */
export function moveQuestions(p: Pack, from: string, to: string) {
  for (const { id } of p.rows(
    `select id from cards where task=? and ${asked}
      and (state in ('pending','queued') or state='submitted' and json_extract(answer,'$.unread')=1)`,
    from,
  )) {
    p.run('update cards set task=? where id=?', to, id)
    p.run(
      `update events set task=? where task=? and (kind='card' and json_extract(body,'$.id')=?
        or author='owner' and json_extract(body,'$.request')=?)`,
      to,
      from,
      id,
      id,
    )
  }
}

export function openQuestionsPrompt(p: Pack, task: string) {
  const open = p.rows(
    `select json_extract(scope,'$.question') question from cards where task=? and state in ('pending','queued') and ${asked} order by rowid`,
    task,
  )
  const settled = p.rows(
    `select json_extract(scope,'$.question') question,json_extract(answer,'$.answer') answer from cards
      where task=? and state='submitted' and json_extract(scope,'$.screen') is not null order by rowid`,
    task,
  )
  return (
    (open.length
      ? '\nThe owner has not answered these questions yet: ' +
        JSON.stringify(open.map((row) => row.question)) +
        '. Do not ask them again or assume an answer. Finish everything that does not depend on them, then end your turn. The assignment continues when an answer arrives.'
      : '') +
    (settled.length
      ? '\nYou settled these yourself and the owner has since decided: ' +
        JSON.stringify(settled) +
        '. Their answer replaces your choice. Change whatever you did that conflicts with it.'
      : '')
  )
}

export type Screened = {
  decision: 'already_answered' | 'agent_can_settle'
  quote: string
  reason: string
  // The question the quoted reply was given to.
  answering?: string
}

/** Keeps a question that never reached the owner where they can see it and answer it anyway. */
export function recordScreened(p: Pack, task: Row, scope: Row, screen: Screened) {
  const id = crypto.randomUUID()
  p.run(
    "insert into cards(id,task,kind,scope,state) values(?,?,'input',?,'screened')",
    id,
    task.id,
    JSON.stringify({ ...scope, screen }),
  )
  const target = p.ownerQuestionTarget(task)
  p.event(target.thread, task.id, target.author, 'card', {
    id,
    screened: true,
    ...(target.routedBuildQuestion && { routedBuildQuestion: true }),
  })
  return id
}

export function screenedQuestions(p: Pack, task: string) {
  return p.rows(
    `select id,json_extract(scope,'$.question') question from cards where task=? and state in ('screened','replaced') and ${asked} order by rowid`,
    task,
  ) as { id: string; question: string }[]
}

/** The agent asked the owner after all, so the screened copy no longer stands. */
export function replaceScreened(p: Pack, task: string, question: string, id?: string) {
  p.run(
    "update cards set state='replaced' where task=? and state='screened' and (id=? or json_extract(scope,'$.question')=?)",
    task,
    id ?? null,
    question,
  )
}

export function recordChoice(p: Pack, task: string, id: string, choice: string) {
  return (
    p.run(
      "update cards set scope=json_set(scope,'$.screen.choice',?),version=version+1 where id=? and task=? and state='screened'",
      choice,
      id,
      task,
    ).changes > 0
  )
}

/** The owner can change a choice made without them, unless the work has moved beyond this task. */
export function checkOverrule(p: Pack, task: string) {
  const row = p.one(
    'select t.state,t.parent,t.root,r.cancelled from tasks t join roots r on r.id=t.root where t.id=?',
    task,
  )
  if (row.cancelled || ['cancelled', 'failed'].includes(row.state) || (row.parent && row.state === 'completed'))
    throw Error('This work has ended. Send the agent a message to change what it did.')
  if (row.state === 'completed' && conversationHasUnconfirmedEffects(p, row.root))
    throw Error('An earlier action has no confirmed result. Check it before changing this.')
}

/** The agent keeps working after this result. */
export function asksWithoutStopping(data: unknown) {
  return (
    !!data &&
    typeof data === 'object' &&
    ('open' in data || 'alreadyAnswered' in data || 'settled' in data || 'recorded' in data || 'outdated' in data)
  )
}
