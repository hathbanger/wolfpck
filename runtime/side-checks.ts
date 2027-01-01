import { sideSessionsOn, type SideSession } from './side-sessions.ts'
import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'

// A check belongs to exactly one provider step. A later step may inspect it but never execute its request.
export const sideCheckSchema = `
create table side_checks(
  request text primary key, side text not null references side_sessions(id) on delete cascade,
  run text unique not null, source text not null, revision integer not null,
  requested integer not null, started integer, finished integer, invocation text unique, exit_code integer,
  state text not null check(state in ('pending','running','skipped','passed','failed','cancelled','unverified','unknown')));
create index side_checks_side on side_checks(side,requested);`

const key = 'side-check-member'
export const checkMember = (p: Pack) =>
  p.rows('select value from owner_inputs where key=?', key)[0]?.value as string | undefined
export const checksOn = (p: Pack, member: string) => sideSessionsOn(p) && checkMember(p) === member

// Only an admin can choose the pilot. Enabling checks never grants tools.
export function setCheckMember(p: Pack, member: string | null) {
  if (member === null) p.run('delete from owner_inputs where key=?', key)
  else {
    p.one('select id from roster_agents where id=?', member)
    p.run('insert or replace into owner_inputs(key,value) values(?,?)', key, member)
  }
  for (const [id, live] of active.get(p) ?? []) if (live.member !== member) cancelSideCheck(p, id)
}

const active = new WeakMap<Pack, Map<string, { member: string; controller: AbortController }>>()
export function cancelSideCheck(p: Pack, side: string) {
  active.get(p)?.get(side)?.controller.abort()
}

export async function withCheckSignal<T>(
  p: Pack,
  side: SideSession,
  parent: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
) {
  const controller = new AbortController()
  const checks = active.get(p) ?? new Map()
  active.set(p, checks)
  checks.set(side.id, { member: side.member, controller })
  try {
    return await run(AbortSignal.any([parent, controller.signal]))
  } finally {
    if (checks.get(side.id)?.controller === controller) checks.delete(side.id)
  }
}

// When the provider exits or the Pack reopens, never replay a check. A claimed launch
// without a complete receipt may already have changed the workspace.
export function finishInterruptedChecks(p: Pack, run?: string) {
  p.run(
    `update side_checks set state=case state when 'pending' then 'skipped' else 'unknown' end,finished=?
       where state in ('pending','running') ${run === undefined ? '' : 'and run=?'}`,
    Date.now(),
    ...(run === undefined ? [] : [run]),
  )
}

export function checkOfStep(p: Pack, t: Row) {
  return p.rows(
    'select * from side_checks where run=(select id from segments where task=? order by rowid desc limit 1)',
    t.id,
  )[0]
}

// No command output here. Only the access-filtered side call supplies the actual evidence.
export function checkNotice(p: Pack, side: SideSession) {
  const row = p.rows('select state from side_checks where side=? order by rowid desc limit 1', side.id)[0]
  if (!row) return
  if (row.state === 'skipped') return 'The requested check did not start. Recheck your instructions and access.'
  if (row.state === 'pending' || row.state === 'running' || row.state === 'unknown')
    return 'The check was interrupted or has no confirmed result. Inspect what happened. Do not retry it automatically.'
  return 'The check ended. Inspect the computer.run receipt in your calls before drawing conclusions.'
}
