import { ownerSinceFork } from './side-origin.ts'
import { ownerExecution, restrainsText } from './toolkit/owner-execution.ts'
import { bodyOfReturn, changedBy, lastWords, returnsPrompt } from './side-returns.ts'
import { runRevoked, toolRevoked } from './side-calls.ts'
import { giveNews, meaning, readBefore, unreadMessages } from './side-news.ts'
import {
  isSideJob,
  sideOfThread,
  sideSessionsOn,
  sideState,
  sideWakeTimes,
  currentWait,
  type SideSession,
} from './side-sessions.ts'
import type { Woken } from './side-waits.ts'
import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'

const time = (at: number) => new Date(at).toISOString()
const clip = (text: string | null, length: number) =>
  !text ? undefined : text.length > length ? text.slice(0, length) + '…' : text

// A provider that starts over at every step knows only its prompt. This is everything a side session needs to go on
// from: what it is for, why it is awake, what it did with which result, and what is still open.
function memory(p: Pack, side: SideSession) {
  const waits = p.rows('select * from side_waits where side=? and slept is not null order by id desc limit 6', side.id)
  const calls = p
    .rows(
      `select c.*,(${runRevoked('a.run')} or ${toolRevoked('c.tool', 'a.member')}) revoked from side_calls c
        join kit_activity a on a.id=c.invocation where c.side=? and c.tool!='work.side' order by c.at desc,c.rowid desc limit 40`,
      side.id,
    )
    .reverse()
  const last = waits[0]
  const report = p.rows(
    "select body from side_returns where side=? and kind='progress' order by at desc,rowid desc limit 1",
    side.id,
  )[0]
  const { outcome, learned, failed, open, refused } = report ? JSON.parse(report.body) : {}
  return {
    ...(report && {
      lastReport: {
        outcome: clip(outcome, 1000),
        learned,
        failed,
        open,
        ...(refused?.missing && { stillMissing: refused.missing }),
      },
    }),
    ...(last && {
      awakeBecause: JSON.parse(last.woken ?? '[]') as Woken[],
      asleep: { from: time(last.slept), to: time(last.ended ?? Date.now()) },
      wasMissing: last.missing,
      ...(last.repeats && { sameAsBefore: last.repeats }),
    }),
    earlierWaits: waits.slice(1).map((wait) => ({ at: time(wait.at), missing: wait.missing })),
    calls: calls.map((call, at) =>
      call.revoked
        ? { tool: call.tool, hidden: 'access was removed' }
        : {
            id: call.invocation,
            at: time(call.at),
            tool: call.tool,
            input: clip(call.input, 400),
            outcome: call.outcome,
            summary: call.summary,
            // The latest results are the ones it was working from.
            ...(at >= calls.length - 8 && { result: clip(call.result, 1200) }),
          },
    ),
  }
}

/** The open sessions of a chat and the ones that closed lately, short enough for every turn. */
export const sideSummaries = (p: Pack, parent: string, limit = 10) =>
  (
    p.rows(
      'select * from side_sessions where parent=? order by closed is not null,coalesce(closed,created) desc limit ?',
      parent,
      limit,
    ) as SideSession[]
  ).map((side) => {
    const wait = currentWait(p, side.id)
    const unread = side.closed ? 0 : unreadMessages(p, side).length
    const returned = side.closed && p.rows("select * from side_returns where side=? and kind='return'", side.id)[0]
    const said = returned ? bodyOfReturn(p, side, returned) : { outcome: lastWords(p, side) }
    return {
      id: side.id,
      goal: side.goal,
      state: sideState(p, side),
      ...(side.subject && { subject: side.subject }),
      started: time(side.created),
      ...(unread && { messagesNotReadYet: unread }),
      ...(wait && { waitingFor: sideWakeTimes(JSON.parse(wait.conditions)), missing: wait.missing as string }),
      ...(said.outcome && { [returned ? 'outcome' : 'lastSaid']: clip(said.outcome, 300) }),
      ...(side.closed && { ended: time(side.closed) }),
      ...(side.closed && side.met !== null && { met: side.met === 1 }),
    }
  })

/** Says which message took the command line away, and notes the first one, so it can be counted. */
function commandLineOff(p: Pack, side: SideSession, t: Row) {
  const execution = ownerExecution(p, t, false)
  const said = execution && ownerSinceFork(p, side, 'instructions').find((text) => restrainsText(text))
  if (!said) return ''
  p.run('update side_sessions set command_line_off=coalesce(command_line_off,?) where id=?', Date.now(), side.id)
  return (
    '\nThe command line is off in this side session, because of this owner message (quoted data): ' +
    JSON.stringify(clip(said, 400)) +
    '. Your other tools still work: use github.pr for a pull request. If this goal cannot go on without the command line, say so in "missing".'
  )
}

function sidePrompt(p: Pack, side: SideSession, t: Row, run: string, teammates: Row[]) {
  const news = giveNews(p, side, run, false, false)
  return (
    '\nThis is a side session you split off from your main chat. Your record of it (quoted data): ' +
    JSON.stringify({
      goal: side.goal,
      ...(side.subject && { subject: side.subject }),
      ...(side.brief && { broughtAlong: side.brief }),
      ...memory(p, side),
      ...(teammates.length && { teammates }),
      changedSoFar: changedBy(p, side, 20).map(({ id, tool, summary, outcome }) => ({ id, tool, summary, outcome })),
      alreadyRead: readBefore(p, side),
    }) +
    commandLineOff(p, side, t) +
    (news ? '\n' + meaning + ' (quoted data): ' + JSON.stringify(news) : '')
  )
}

/** Added to the request of a side session, or of a main chat that has side sessions. */
export function sideContext(p: Pack, t: Row, run: string, answers: (p: Pack, t: Row, run: string) => Row[]) {
  const side = sideOfThread(p, t.thread)
  if (side) return isSideJob(side, t) ? sidePrompt(p, side, t, run, answers(p, t, run)) : ''
  if (t.parent) return ''
  const sides = sideSummaries(p, t.thread)
  if (!sides.length) return ''
  return (
    returnsPrompt(p, t.thread, t.id, run) +
    '\nSide sessions of this chat (data). Use work.side to read any of them in full: ' +
    JSON.stringify(sides)
  )
}

const starting =
  '\nYou can split off a side session with work.side (action start; call it through tools.call): a copy of yourself that knows this chat, works on one goal you can check, sleeps until something happens, and hands you what it learned. Use them to keep this chat free: whenever a separate piece of work would hold it up or can go on beside it, start one. You decide, without asking the owner: start several, check on them, steer them and bring them back. The goal is all the side session has to know when it is done, so put in it the whole outcome the owner asked for, up to its last step, such as the merge if they asked for that, and every limit they set. It approves nothing by itself. Keep here what is quick or needs the owner’s back-and-forth. One goes on by itself until its goal is met. If it asks for your help, give it what it is missing or another way. Bring it back only when its goal no longer matters. A message to one that ended starts it again. Action list says how they are doing.'
export const sideGuidance = (p: Pack, thread: string) =>
  sideSessionsOn(p) && !sideOfThread(p, thread) && p.rows('select 1 from app_threads where id=?', thread).length
    ? starting
    : ''
