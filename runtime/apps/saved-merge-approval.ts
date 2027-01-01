import { storedWorkspace } from '../pack-config.ts'
import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'
import {
  mergeAuthority,
  recordedMergeAuthority,
  stricterGate,
  type MergeApprovalGate,
  type PullTarget,
} from '../authority/merge.ts'
import { ownerRequest } from '../authority/owner-request.ts'

export const savedMergeApprovalSchema = `
create table merge_owner_repositories(event text primary key references events(id) on delete cascade, repository text not null);
create trigger remember_merge_owner_repository after insert on events
when new.author='owner' and new.kind='text'
begin
  insert into merge_owner_repositories select new.id, lower(repository) from pack_workspace where id=1 and repository<>'';
end;
alter table watch_merge add column needs_saved_approval integer not null default 0 check(needs_saved_approval in (0,1));
update watch_merge set needs_saved_approval=1
where exists(select 1 from watch_merge_requests r where r.watch=watch_merge.watch and r.consent=watch_merge.consent)
   or exists(select 1 from watch_events e where e.watch=watch_merge.watch and e.stamp like 'owner-merge:%');
create table saved_merge_approvals(
  watch text not null, consent text not null, task text not null, owner_event text not null,
  repository text not null, number integer not null, base text not null, gate text not null
    check(gate in ('required-checks-and-reviews','checks-pass','reviewed','checks-pass-and-reviewed')), expires integer not null,
  primary key(watch,consent));
create table merge_decisions(watch text primary key, position integer not null);
create trigger clear_saved_merge_approval after delete on watch_merge
begin delete from saved_merge_approvals where watch=old.watch and consent=old.consent; end;`

export type SavedMergeSource = { task: string; event: string; expires: number; gate: MergeApprovalGate }

// Remembers the owner's latest word on a merge after the merge itself is turned off, so an older order that arrives
// late cannot turn it back on. A switch sorts after every message already received, including one still in the queue.
export function recordMergeDecision(p: Pack, watch: string, event?: string) {
  const { position } = event
    ? p.one('select rowid position from events where id=?', event)
    : p.one('select coalesce(max(rowid),0)+1 position from events')
  p.run(
    `insert into merge_decisions values(?,?)
      on conflict(watch) do update set position=max(position,excluded.position)`,
    watch,
    position,
  )
}

export function mergeDecidedAfter(p: Pack, watch: string, event: string) {
  return !!p.rows(
    'select 1 from merge_decisions d join events e on e.id=? where d.watch=? and d.position>e.rowid',
    event,
    watch,
  ).length
}

export function saveMergeApproval(p: Pack, w: Row, base: string, source: SavedMergeSource) {
  const { consent } = p.one('select consent from watch_merge where watch=?', w.id)
  p.run('update watch_merge set needs_saved_approval=1 where watch=? and consent=?', w.id, consent)
  recordMergeDecision(p, w.id, source.event)
  p.run(
    `insert into saved_merge_approvals(watch,consent,task,owner_event,repository,number,base,gate,expires)
    values(?,?,?,?,?,?,?,?,?) on conflict(watch,consent) do nothing`,
    w.id,
    consent,
    source.task,
    source.event,
    String(w.repository).toLowerCase(),
    w.number,
    base,
    source.gate,
    source.expires,
  )
}

export function savedMergeApproval(p: Pack, watch: string, consent: string) {
  return p.rows('select * from saved_merge_approvals where watch=? and consent=?', watch, consent)[0]
}

export function savedMergeApprovalHold(p: Pack, w: Row, base: string, record: Row) {
  if (record.expires <= Date.now()) return 'Saved merge approval expired · ask the owner to approve this PR again'
  const repo = String(w.repository).toLowerCase()
  const configured = (storedWorkspace(p).repository ?? '').toLowerCase()
  if (
    record.repository !== repo ||
    (configured && configured !== repo) ||
    record.number !== w.number ||
    record.base !== base
  )
    return 'Saved merge approval does not match this repository, PR or base'
  // The request must still stand, with the approving message in it. This cannot change the saved target, relax a
  // gate or renew the expiry. What newer messages mean is read just before GitHub is changed.
  const task = p.rows('select * from tasks where id=?', record.task)[0]
  const request = task && ownerRequest(p, task, { about: Number(w.number) })
  const approvals = request ? [...request.said, ...request.taught] : []
  if (!request || request.readOnly || !approvals.some((one) => one.id === record.owner_event && !one.limitsOnly))
    return withdrawn
}

const withdrawn = 'Saved merge approval was withdrawn or changed · merge is on hold'
const unread = 'Reading your newest message before merging'

const pull = (w: Row, base: string, state: Row): PullTarget => ({
  repo: String(w.repository).toLowerCase(),
  number: Number(w.number),
  base,
  head: String(state.head).toLowerCase(),
  title: String(state.title ?? ''),
})

/** Reads anything the owner wrote since the approval. Returns why the merge has to wait, if it does. */
export async function rereadMergeApproval(p: Pack, w: Row, base: string, state: Row, record: Row, signal: AbortSignal) {
  const task = p.rows('select * from tasks where id=?', record.task)[0]
  const read = task && (await mergeAuthority(p, task, pull(w, base, state), signal, true))
  if (!read) return withdrawn
  const { authority } = read
  switch (authority.state) {
    case 'approved': {
      const gate = stricterGate(record.gate, authority.gate)
      if (gate === record.gate) return
      p.run('update saved_merge_approvals set gate=? where watch=? and consent=?', gate, w.id, record.consent)
      return 'You added a condition · checking it before merging'
    }
    case 'held':
      return 'You asked to hold this merge'
    case 'finish_first':
      return 'Waiting for the other work you asked for first'
    case 'changed':
      return unread
    case 'elsewhere':
      return withdrawn
    case 'ask':
      return authority.why + ' · merge is on hold'
  }
}

/** The last check before a write. Any message that arrived since the reading stops it until the next poll. */
export function unreadMergeApproval(p: Pack, w: Row, base: string, state: Row, record: Row) {
  const task = p.rows('select * from tasks where id=?', record.task)[0]
  return task && recordedMergeAuthority(p, task, pull(w, base, state))?.state === 'approved' ? undefined : unread
}
