import { answerable } from './answerable.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'
import { externalEvidenceUrl, githubItemLink } from './toolkit/evidence-url.ts'

export type ReceiptTarget = { kind: 'event' | 'routine' | 'external'; id: string; thread?: string }
export type OrchestrationReceipt = {
  id: string
  at: number
  kind: 'routine' | 'merge' | 'reply' | 'page'
  label: string
  detail?: string
  anchorEvent?: string
  sourceEvent?: string
  target?: ReceiptTarget
}
export type UpcomingWork = {
  id: string
  label: string
  due?: number
  target?: ReceiptTarget
  needsOwner?: boolean
}
type ThreadOrchestration = { receipts: OrchestrationReceipt[]; next?: UpcomingWork }
const clean = (value: unknown, limit = 100) => scrub(String(value ?? '')).replace(/\s+/g, ' ').trim().slice(0, limit)

// The promise check and receipt both use the active watch and its most recent confirmed PR state.
export const watchState = "json_extract(coalesce(l.snapshot,w.snapshot),'$.state')"
export const liveWatch = `left join watch_live l on l.watch=w.id and l.generation=w.generation
  and l.observed>w.checked and w.status='watching'`
export const inaccessibleWatch = `exists(select 1 from kit_disabled where tool in ('github.watch','github.issues')) or
  exists(select 1 from kit_denials where member=w.member and resource in ('github.watch','github.issues')) or
  exists(select 1 from json_each(w.resources) r where not exists(select 1 from kit_sources s where s.id=r.value)
    or exists(select 1 from kit_denials where member=w.member and resource=r.value))`

export function actionReceipts(p: Pack) {
  const output: Record<string, ThreadOrchestration> = {}
  const upcoming = new Set<string>()
  const thread = (id: string) => output[id] ??= { receipts: [] }
  // Match the owner's direct chat, and cap each kind per thread at the source.
  const personal = `select h.id,h.owner from active_threads h join roster_agents a on a.id=h.owner
    where h.peer is null and not exists(select 1 from groups g where g.id=h.id)`
  const routines = p.rows(`with personal as (${personal}), ranked as (
    select r.*, w.title watch_title, origin.id anchor_event, origin.at anchor_at,
      row_number() over(partition by r.thread order by r.first_at desc) rank
      from chat_routines r join personal h on h.id=r.thread and h.owner=r.member
      left join work_watches w on w.routine=r.id
      join events origin on origin.rowid=(select e.rowid from events e
        where e.task=r.request_task and e.thread=r.thread and e.author='owner'
          and not exists(select 1 from hidden_messages hidden where hidden.event=e.id)
        order by e.rowid limit 1)
  ) select * from ranked where rank<=24 or (stopped=0 and next_at is not null) order by next_at is null,next_at,first_at desc`)
  for (const r of routines) {
    const label = r.watch_title ? 'Watch started' : r.occurrences === 1 ? 'Check-in scheduled' : 'Routine created'
    const detail = clean(r.watch_title || r.instruction)
    const target: ReceiptTarget = { kind: 'routine', id: r.id }
    const state = thread(r.thread)
    if (r.rank <= 24) state.receipts.push({ id: 'routine/' + r.id, at: r.anchor_at,
      anchorEvent: r.anchor_event, kind: 'routine', label, detail, target })
    if (!r.stopped && r.next_at && !upcoming.has(r.thread)) {
      upcoming.add(r.thread)
      state.next = { id: r.id, label: r.watch_title ? clean(r.watch_title) : r.occurrences === 1 ? 'Check-in' : 'Next routine', due: r.next_at, target }
    }
  }

  const merges = p.rows(`with personal as (${personal}), ranked as (
    select w.thread,w.number,w.url,w.id watch,log.stamp,log.at,e.id origin,m.base,m.detail,w.next_at,w.status,
      ${watchState} state, (${inaccessibleWatch}) denied,
      row_number() over(partition by w.thread order by log.at desc) rank
    from watch_events log join github_watches w on w.id=log.watch
    join events e on e.id=substr(log.stamp,13) and e.thread=w.thread and e.author='owner'
    join personal h on h.id=w.thread and h.owner=w.member
    left join watch_merge m on m.watch=w.id
    ${liveWatch}
    where log.stamp like 'owner-merge:%' and e.kind='text'
      and not exists(select 1 from hidden_messages where event=e.id)
      and not context_expired(coalesce(e.task,''))
  ) select * from ranked where rank<=24 or (status='watching' and base is not null) order by next_at,at`)
  for (const w of merges) {
    const target: ReceiptTarget | undefined = !w.denied && githubItemLink(w.url)?.kind === 'PR'
      ? { kind: 'external', id: w.url } : undefined
    const state = thread(w.thread)
    if (w.rank <= 24) state.receipts.push({ id: 'merge/' + w.watch + '/' + w.stamp, at: w.at,
      kind: 'merge', sourceEvent: w.origin, label: 'Merge when ready enabled', detail: 'PR #' + w.number, target })
    if (!target || w.status !== 'watching' || !w.base || w.state !== 'OPEN') continue
    if (!state.next || w.next_at < (state.next.due ?? Infinity)) {
      state.next = { id: w.watch, label: 'Merge PR #' + w.number + ' when ready', due: w.next_at || undefined, target }
    }
  }

  // Materialize the small active conversation set once before joining historical consultations.
  const replies = p.rows(`with reply_threads as materialized (${personal}
    union all select h.id,h.owner from active_threads h join groups g on g.id=h.id
    where h.peer is null and not exists(select 1 from councils where id=h.id)
  ), ranked as (
    select owner.thread, a.name, answer.id, answer.at, answer.thread destination, c.request origin,
    row_number() over(partition by owner.thread order by answer.rowid desc) rank
    from consultations c join tasks owner on owner.id=c.continuation join reply_threads h on h.id=owner.thread
    join tasks child on child.id=c.child join agents a on a.id=child.owner
    join events answer on answer.id=c.answer
    join active_threads visible on visible.id=answer.thread
    where c.unavailable is null and not exists(select 1 from hidden_messages where event=answer.id)
     and not exists(select 1 from hidden_messages where event=c.request)
     and not expired_task(c.child)
     and not context_expired(coalesce(json_extract(answer.body,'$.segment'),''))
  ) select * from ranked where rank<=24`)
  for (const r of replies) thread(r.thread).receipts.push({ id: 'reply/' + r.id, at: r.at, kind: 'reply',
    label: 'Message from ' + r.name, sourceEvent: r.origin, target: { kind: 'event', id: r.id, thread: r.destination } })

  if (p.rows("select 1 from sqlite_master where name='pages'").length) {
    // Published Pages are sparse compared with root tasks. Drive the lookup from Pages
    // so context expiry is checked only for actual publication receipts.
    const pages = p.rows(`with personal as materialized (${personal}), ranked as (
      select t.thread,p.token,p.title,p.published,p.revoked,case when t.owner=p.member then t.id end task,
      row_number() over(partition by t.thread order by p.published desc) rank
      from pages p cross join tasks t on t.id=p.task cross join personal h on h.id=t.thread and h.owner=p.member
      where t.parent is null and not context_expired(t.id)
    ) select ranked.*, (select w.origin from conversation_work w join events e on e.id=w.origin
      where w.task=ranked.task and w.thread=ranked.thread and e.task=w.task and e.thread=w.thread
      and not exists(select 1 from hidden_messages where event=w.origin)) origin
      from ranked where rank<=24`)
    for (const p of pages) {
      const base = (process.env.WOLFPACK_PAGE_BASE ?? process.env.WOLFPACK_PUBLIC_URL ?? '').replace(/\/+$/, '')
      const url = base + '/p/' + p.token
      thread(p.thread).receipts.push({ id: 'page/' + p.token, at: p.published, kind: 'page',
        label: 'Page published', detail: clean(p.title),
        ...(p.origin ? { sourceEvent: p.origin } : {}),
        target: !p.revoked && externalEvidenceUrl(url) ? { kind: 'external', id: url } : undefined })
    }
  }

  const decisions = p.rows(`with personal as (${personal}), ranked as (
    select e.thread,e.id,c.kind,json_extract(c.scope,'$.question') question,
      row_number() over(partition by e.thread order by e.rowid desc) rank
    from events e join personal h on h.id=e.thread
    join cards c on c.id=json_extract(e.body,'$.id') and c.state='pending'
    join tasks t on t.id=c.task and (${answerable} or t.state='waiting_for_approval')
    where e.kind='card' and not exists(select 1 from hidden_messages where event=e.id)
    and (json_extract(c.scope,'$.originThread') is null or json_extract(c.scope,'$.originThread')=e.thread)
  ) select * from ranked where rank=1`)
  for (const d of decisions) thread(d.thread).next = { id: d.id,
    label: d.question ? clean(d.question, 110) : 'Answer the open request',
    target: { kind: 'event', id: d.id, thread: d.thread }, needsOwner: true }

  const approvals = p.rows(`with personal as (${personal}), ranked as (
    select e.thread,e.id,
      row_number() over(partition by e.thread order by e.rowid desc) rank
    from events e join personal h on h.id=e.thread
    join operations o on o.id=json_extract(e.body,'$.id') and o.state='pending'
    join tasks task on task.id=o.task and task.state='waiting_for_approval'
    where e.kind='approval' and not exists(select 1 from hidden_messages where event=e.id)
  ) select * from ranked where rank=1`)
  for (const a of approvals) {
    const state = thread(a.thread)
    if (!state.next?.needsOwner) state.next = { id: a.id, label: 'Review the pending approval',
      target: { kind: 'event', id: a.id, thread: a.thread }, needsOwner: true }
  }

  for (const state of Object.values(output)) state.receipts = state.receipts.sort((a,b)=>a.at-b.at || a.id.localeCompare(b.id)).slice(-32)
  return output
}
