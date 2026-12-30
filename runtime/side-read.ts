import { runRevoked, toolRevoked } from './side-calls.ts'
import { bodyOfReturn } from './side-returns.ts'
import { sideState, sideWakeTimes, type SideSession } from './side-sessions.ts'
import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'

const page = 24_000
const time = (at: number) => new Date(at).toISOString()

const hidden = 'Hidden, because access to it was removed.'
const expired = 'Deleted after the retention period.'

function callEntry(call: Row) {
  const about = { type: 'call', id: call.invocation, tool: call.tool, outcome: call.outcome, at: time(call.at) }
  if (call.revoked) return { ...about, hidden }
  return {
    ...about,
    summary: call.summary,
    ...(call.input === null && call.result === null
      ? { expired }
      : {
          input: call.input,
          result: call.result,
          ...(call.cut & 1 && { inputCut: true }),
          ...(call.cut & 2 && { resultCut: true }),
        }),
  }
}

type Recorded = { order: number; entry: Row; event?: { id: string; task: string | null } }

/** The record with the event behind each message, for whoever shows it. */
export function sideRecord(p: Pack, side: SideSession): Recorded[] {
  const events = p
    .rows(
      `select e.rowid,e.id,e.task,e.author,e.kind,e.body,e.at,json_extract(e.body,'$.sideMessage') steered,coalesce((select 1 from hidden_messages where event=e.id),0) hidden,
        ${runRevoked("json_extract(e.body,'$.segment')")} revoked from events e where e.thread=? order by e.rowid`,
      side.thread,
    )
    .filter((event) => !event.hidden)
    .map((event) => {
      const about = { type: event.kind, from: event.author, at: time(event.at) }
      const toIt = event.kind === 'text' && (event.author === 'owner' || event.steered)
      if (event.revoked) return { order: event.at, entry: { ...about, hidden } }
      const { text, segment: _, ...rest } = JSON.parse(event.body)
      return {
        order: event.at,
        event: { id: event.id, task: event.task },
        entry: {
          ...about,
          text,
          ...(toIt && { read: event.rowid <= side.heard }),
          ...(Object.keys(rest).length && { details: rest }),
        },
      }
    })
  const calls = p
    .rows(
      `select c.*,(${runRevoked('a.run')} or ${toolRevoked('c.tool', 'a.member')}) revoked from side_calls c
        join kit_activity a on a.id=c.invocation where c.side=? order by c.at,c.rowid`,
      side.id,
    )
    .map((call) => ({ order: call.at, entry: callEntry(call) }))
  const waits = p.rows('select * from side_waits where side=? order by id', side.id).map((wait) => ({
    order: wait.at,
    entry: {
      type: 'wait',
      at: time(wait.at),
      for: sideWakeTimes(JSON.parse(wait.conditions)),
      missing: wait.missing,
      ...(wait.slept && { asleep: time(wait.slept) }),
      ...(wait.ended && { ended: time(wait.ended), because: JSON.parse(wait.woken ?? '[]') }),
      ...(wait.stuck && { stuck: true }),
    },
  }))
  const returns = p.rows('select * from side_returns where side=? order by at,rowid', side.id).map((row) => ({
    order: row.at,
    entry: { type: row.kind, at: time(row.at), delivered: row.state === 'delivered', ...bodyOfReturn(p, side, row) },
  }))
  return [...events, ...calls, ...waits, ...returns].sort((a, b) => a.order - b.order)
}

/** Everything in the session's record, oldest first. Only reads, so it never wakes or changes the session. */
export const sideEntries = (p: Pack, side: SideSession) => sideRecord(p, side).map(({ entry }) => entry)

/** One page of the full record. Offset counts characters, so a very long entry is still read to its end. */
export function readSide(p: Pack, side: SideSession, offset = 0) {
  const text = sideEntries(p, side)
    .map((entry) => JSON.stringify(entry))
    .join('\n')
  const end = Math.min(text.length, offset + page)
  return {
    id: side.id,
    goal: side.goal,
    state: sideState(p, side),
    ...(side.subject && { subject: side.subject }),
    record: text.slice(offset, end),
    next: end < text.length ? end : null,
  }
}
