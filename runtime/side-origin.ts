import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'

// A side session has only the rights of the job that started it. These find that job. A merge it set up is checked again
// after it returned, so only stopping it ends the link.

/** Nothing was accepted. The app gives the typed text back with this reason. */
export class SideRefused extends Error {}

/** What the owner types to start one themselves. The goal is their own words. */
export const typedSide = /^\s*\/(?:quest|side)(?:\s+([\s\S]*))?$/i

const originOf = `select s.*,o.root origin_root from side_sessions s join tasks o on o.id=s.origin where s.root=? and s.stage!='stopped'`

/** The session a job, or a teammate working for it, belongs to. */
export const sideOfRoot = (p: Pack, root: string) => p.rows(originOf, root)[0]

/** Whose limits it keeps, also after it was stopped: a stopped one loses every right and no limit. */
export const limitsRoot = (p: Pack, root: string): string =>
  p.rows('select o.root from side_sessions s join tasks o on o.id=s.origin where s.root=?', root)[0]?.root ?? root

/** The same, only for its own job and not for a teammate's. */
export function sideOfJob(p: Pack, task: Row) {
  const side = sideOfRoot(p, task.root)
  return side && side.member === task.owner && side.thread === task.thread ? side : undefined
}

/**
 * The job whose request a job works on. A side session was opened by the job that started it, so its goal, which an agent
 * may have written, is never read as the owner's request.
 */
export function openedBy(p: Pack, task: Row): Row {
  const side = sideOfJob(p, task)
  return side ? p.one('select * from tasks where id=?', side.origin) : task
}

/** A chat between the owner and one agent: no Slack or Telegram chat, no teammate's chat, no group, no side session. */
export const mainChat = `select 1 from app_threads where id=? and owner=? and peer is null and id not in (select id from groups)`

/** Some assignments in a DM also have the owner role. They are separate from
 * the conversation that gives a quest updates and receives its results. */
export const chatMessage = `author='owner' and kind='text' and coalesce(
  json_extract(body,'$.lane'), json_extract(body,'$.operator'), json_extract(body,'$.wateringHole'),
  json_extract(body,'$.firstAssignment'), json_extract(body,'$.ownerHandoff'), json_extract(body,'$.routineId')
) is null`

/**
 * The jobs behind the stuck side sessions a main chat was woken to help. Nobody wrote to that job, so what it may do
 * for them comes from the jobs that started them. One that was stopped or whose request was cancelled gives nothing.
 * Neither does a main chat that is no longer between the owner and this agent alone, whatever the session may still do.
 */
export const helpedBy = (p: Pack, task: Row): Row[] => {
  if (!p.rows(mainChat, task.thread, task.owner).length) return []
  const helped = p.rows(
    `select o.*,s.stage='stopped' or r.cancelled=1 ended from side_waits w join side_sessions s on s.id=w.side
      join tasks o on o.id=s.origin join roots r on r.id=o.root where w.help=? and s.parent=? and s.member=?`,
    task.id,
    task.thread,
    task.owner,
  )
  return helped.some(({ ended }) => ended) ? [] : helped
}

/** The same for everything done under one job, such as a teammate's part of it. */
export const openingRoot = (p: Pack, root: string): string => sideOfRoot(p, root)?.origin_root ?? root

/**
 * The owner's messages behind a job, oldest first: those on the job itself and, for a side session, those on the job that
 * started it. A goal, a steer, a teammate's answer and one a lesson gave are not among them, because the owner did not write those.
 */
export function ownerMessages(p: Pack, task: Row): Row[] {
  const jobs = new Map([task, openedBy(p, task)].map((job) => [String(job.id), String(job.thread)]))
  return p.rows(
    `select e.id,e.task,e.thread,e.body from json_each(?) job join events e on e.task=job.key and e.thread=job.value
      where e.author='owner' and e.kind='text' and json_extract(e.body,'$.lesson') is null
        and not exists(select 1 from hidden_messages where event=e.id) order by e.rowid`,
    JSON.stringify(Object.fromEntries(jobs)),
  )
}

/** The chat a schedule belongs to. One that a side session sets goes on in the main chat after the session ends. */
export const homeChat = (p: Pack, thread: string): string =>
  p.rows('select parent from side_sessions where thread=?', thread)[0]?.parent ?? thread

/** Whether the request behind a job was made in the agent's own app chat, not in Slack, Telegram or a group. */
export const inOwnChat = (p: Pack, task: Row) =>
  p.rows(
    'select 1 from app_threads where id=? and owner=? and peer is null and id not in (select id from groups)',
    openedBy(p, task).thread,
    task.owner,
  ).length > 0

/** Those the owner sent from a signed-in device of theirs, or from their paired Slack. */
export const signedMessages = (p: Pack, task: Row, slack = false) =>
  ownerMessages(p, task).filter(({ body }) => {
    const { peopleOwner, slackOwnerDM } = JSON.parse(body)
    return peopleOwner === 1 || (slack && slackOwnerDM === 1)
  })

/** Those another session on the owner's own computer passed on for them. They count for less than the owner's own. */
export const passedOnMessages = (p: Pack, task: Row) =>
  ownerMessages(p, task).filter(({ body }) => {
    const { lane, operatorHere } = JSON.parse(body)
    return lane === 'operator' && operatorHere === 1
  })

/** What the owner wrote in the session itself. */
export const ownerInSide = (p: Pack, side: Row): string[] =>
  p
    .rows(
      `select json_extract(body,'$.text') text from events e where thread=? and author='owner' and kind='text'
        and json_extract(body,'$.request') is null and not exists(select 1 from hidden_messages where event=e.id) order by rowid`,
      side.thread,
    )
    .map(({ text }) => String(text ?? ''))

const routineText = (event: string) =>
  `(json_extract(${event}.body,'$.routineText') is not null or json_extract(${event}.body,'$.ownerRoutineEditor') is 1)`

/**
 * Whether the owner's own message opened a job, or the one that led to it through side sessions. A run of a routine does
 * not count, and neither does a job Wolfpack opened itself, because that may continue what a routine started.
 */
function openedByOwner(p: Pack, root: string) {
  const roots = new Set<string>()
  for (let next = root; !roots.has(next); next = limitsRoot(p, next)) roots.add(next)
  // Its text is the job's own request. An answer on a card opens nothing, and neither does a button with an agent's text.
  const opening = p.rows(
    `select 1 from tasks t join events e on e.task=t.id
      where t.id=(select id from tasks where root=? order by rowid limit 1) and e.author='owner' and e.kind='text'
        and json_extract(e.body,'$.request') is null and json_extract(e.body,'$.text')=t.input
        and json_extract(e.body,'$.composed') is null and json_extract(e.body,'$.firstAssignment') is null
        and json_extract(e.body,'$.ownerHandoff') is null
        and not exists(select 1 from live_message_actions where task=t.id) limit 1`,
    [...roots].at(-1)!,
  )
  if (!opening.length) return false
  return !p.rows(
    `select 1 from tasks t where t.root in (select value from json_each(?)) and (
      exists(select 1 from chat_routine_ticks where task=t.id)
      or exists(select 1 from events e where e.task=t.id and e.author='owner' and ${routineText('e')})) limit 1`,
    JSON.stringify([...roots]),
  ).length
}

/**
 * SQL for a routine's text that says nothing about this job. Saving a routine and running it by hand both write its text
 * into the chat as the owner, and "no handoffs" in a report must not hold back what the owner asked for themselves. All
 * other work follows such texts, because the owner may take back there what an earlier version of the routine allowed.
 */
export const otherRoutineText = (p: Pack, root: string, event = 'e') =>
  openedByOwner(p, root) ? routineText(event) : '0'

// A typed /side start appears in the parent chat but addresses its own job.
// Match the exact opening event and accepted command, even after it closes.
// A message that merely looks like a command must still limit this session.
export const openedSide = `exists(
  select 1 from commands c join side_sessions s on s.origin=c.result
  where c.id=json_extract(events.body,'$.requestKey') and c.result=events.task
    and s.parent=events.thread and s.forked_at=events.rowid
) as openedSide`
export const ownerUpdate = (row: Row) => !row.otherRoutine && (!row.openedSide || !typedSide.test(row.text))

/** What the owner wrote in the main chat after the fork, and in the session itself. Hiding a message does not take back a limit. */
export const ownerSinceFork = (p: Pack, side: Row, scope: 'all' | 'instructions' = 'all'): string[] =>
  p
    .rows(
      `select json_extract(body,'$.text') text, ${openedSide}, ${otherRoutineText(p, side.root, 'events')} as otherRoutine from events
        where author='owner' and kind='text' and ((thread=? and rowid>?) or thread=?) order by rowid`,
      side.parent,
      side.forked_at,
      side.thread,
    )
    // Page access still considers everything the owner wrote for possible revocations.
    .filter((row) => scope === 'all' || ownerUpdate(row))
    .map(({ text }) => String(text ?? ''))
