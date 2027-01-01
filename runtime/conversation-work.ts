import { shownState } from './answerable.ts'
import { reinstateUnknownWrites } from './unknown-writes.ts'
import type { SnapshotConversationWork } from './pack-snapshot.ts'
import { assignmentDisplayTitle } from './assignment-title.ts'
import {
  publishNativeLiveMessage,
  type LiveMessageBody,
} from './live-messages.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { tellStillPaused } from './paused-jobs.ts'
import { retireSupersededConsultationQuestions } from './parallel-consultations.ts'
import type { Row } from './toolkit/contracts.ts'

export const conversationSchema = `
  create table if not exists deployment_steering(
    task text not null references tasks, epoch integer not null,
    request text not null, digest text not null, received_turn text,
    primary key(task,epoch), unique(task,request));
  create table if not exists conversation_turns(
    id text primary key references events, thread text not null references threads,
    member text not null references agents, options text not null, state text not null,
    queued integer not null, started integer, finished integer, diagnostics text);
  create index if not exists conversation_turn_queue on conversation_turns(state,queued);
  create table if not exists conversation_work(
    task text primary key references tasks, thread text not null references threads,
    origin text not null unique references events, title text not null, request text not null,
    binding text not null, created integer not null, revision integer not null default 1,
    applied integer not null default 0, cancel_requested integer);
  create index if not exists conversation_work_thread on conversation_work(thread);
  create index if not exists events_pending_input on events(thread) where kind in ('card','approval');
  create index if not exists events_notification_decisions on events(kind) where kind in ('card','approval','report');
  create table if not exists conversation_instructions(
    task text not null references conversation_work, revision integer not null,
    event text not null unique references events, text text not null,
    primary key(task,revision));
  create table if not exists conversation_work_events(
    seq integer primary key, id text unique not null, task text not null references conversation_work,
    revision integer not null, attempt integer, kind text not null, at integer not null, payload text not null);
  create index if not exists conversation_work_events_task on conversation_work_events(task,seq);
  create table if not exists conversation_deliveries(
    task text not null references tasks, operation text not null, state text not null
      check(state in ('waiting','verified','unverified','blocked')),
    detail text not null, updated integer not null, primary key(task,operation));
  create table if not exists conversation_merges(
    task text not null references tasks, watch text not null references github_watches,
    expected_head text,
    primary key(task,watch));
  drop view if exists conversation_delivery_status;
  create view conversation_delivery_status as
    select task,operation,state,detail,updated from conversation_deliveries
    union all
    select task,'merge/'||watch,
      case when accessible=0 or headChanged then 'blocked' when prState='MERGED' then 'verified'
        when prState='CLOSED' or status not in ('watching','paused') or enabled=0 then 'blocked' else 'waiting' end,
      case when accessible=0 then 'Access to this merge watch changed.'
        when prState='MERGED' and headChanged then 'PR #'||number||' merged at a different or unverified revision.'
        when prState='MERGED' then 'Verified merge of PR #'||number||'.'
        when prState='CLOSED' then 'PR #'||number||' closed without merging.'
        when headChanged then 'The approved revision of PR #'||number||' changed.'
        when status='paused' then 'Merge monitoring is paused for PR #'||number||'.'
        when status!='watching' or enabled=0 then 'Merge monitoring stopped for PR #'||number||'.'
        else 'Waiting for a verified merge of PR #'||number||'.' end, updated
    from (select link.task,w.id watch,w.number,w.status,m.watch is not null enabled,
      json_extract(coalesce(l.snapshot,w.snapshot),'$.state') prState,coalesce(l.observed,w.checked) updated,
      (link.expected_head is not null and link.expected_head is not lower(json_extract(coalesce(l.snapshot,w.snapshot),'$.head'))) headChanged,
      exists(select 1 from active_threads h where h.id=t.thread and h.owner=t.owner and h.peer is null)
        and ((w.thread=t.thread and w.member=t.owner) or exists(select 1 from watch_subscribers s where s.watch=w.id and s.thread=t.thread))
        and not exists(select 1 from kit_disabled where tool in ('github.watch','github.issues','github.pull_request'))
        and not exists(select 1 from kit_denials where member=t.owner and
          (resource in ('github.watch','github.issues','github.pull_request') or resource in (select value from json_each(w.resources))))
        and not exists(select 1 from json_each(w.resources) r where not exists(select 1 from kit_sources where id=r.value)) accessible
      from conversation_merges link cross join tasks t on t.id=link.task join github_watches w on w.id=link.watch
      left join watch_merge m on m.watch=w.id
      left join watch_live l on l.watch=w.id and l.generation=w.generation and l.observed>w.checked and w.status='watching');
  create table if not exists conversation_seeds(member text not null, model text not null, digest text not null,
    native text not null, at integer not null, primary key(member,model,digest));
`

const change = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('accepted'), payload: z.object({}) }),
  z.object({ kind: z.literal('started'), payload: z.object({}) }),
  z.object({
    kind: z.literal('steering_requested'),
    payload: z.object({ event: z.uuid() }),
  }),
  z.object({ kind: z.literal('steering_applied'), payload: z.object({}) }),
  z.object({ kind: z.literal('artifact_amended'), payload: z.object({ event: z.uuid(), artifact: z.uuid() }) }),
  z.object({
    kind: z.literal('cancellation_requested'),
    payload: z.object({}),
  }),
  z.object({
    kind: z.literal('cancelled'),
    payload: z.object({ detail: z.string() }),
  }),
  z.object({
    kind: z.literal('interrupted'),
    payload: z.object({ detail: z.string() }),
  }),
  z.object({
    kind: z.literal('completed'),
    payload: z.object({ result: z.uuid().nullable() }),
  }),
  z.object({
    kind: z.literal('input_needed'),
    payload: z.object({ state: z.string() }),
  }),
  z.object({
    kind: z.literal('progress'),
    payload: z.object({ state: z.string() }),
  }),
  z.object({
    kind: z.literal('failed'),
    payload: z.object({ state: z.string() }),
  }),
  z.object({
    kind: z.literal('late_result'),
    payload: z.object({
      text: z.string(),
      disposition: z.enum(['stale', 'after_cancellation']),
    }),
  }),
])
type Change = z.input<typeof change>
function record(
  p: Pack,
  work: Row,
  entry: Change,
  attempt?: number,
  revision = work.revision,
) {
  const event = change.parse(entry)
  p.run(
    'insert into conversation_work_events(id,task,revision,attempt,kind,at,payload) values(?,?,?,?,?,?,?)',
    randomUUID(),
    work.task,
    revision,
    attempt ?? null,
    event.kind,
    Date.now(),
    JSON.stringify(event.payload),
  )
  syncConversationLiveMessage(p, work.task)
}

export function settleClearedConversationWork(p: Pack, root: string, detail: string) {
  for (const work of p.rows(
    "select w.*,t.epoch from conversation_work w join tasks t on t.id=w.task where t.root=? and t.state='cancelled'",
    root,
  ))
    record(p, work, { kind: 'cancelled', payload: { detail } }, work.epoch || undefined)
}

export function workForTask(p: Pack, task: string) {
  return p.rows('select * from conversation_work where task=?', task)[0]
}

export function recordConversationDelivery(p: Pack, task: string, operation: string,
  state: 'waiting' | 'verified' | 'unverified' | 'blocked', detail: string) {
  const saved = p.run(`insert into conversation_deliveries values(?,?,?,?,?) on conflict(task,operation)
    do update set state=excluded.state,detail=excluded.detail,updated=excluded.updated
    where conversation_deliveries.state!='verified' and
      (conversation_deliveries.state!='unverified' or excluded.state='verified') and
      (conversation_deliveries.state!=excluded.state or conversation_deliveries.detail!=excluded.detail)`,
  task,operation,state,detail,Date.now())
  if (saved.changes && workForTask(p,task)) syncConversationLiveMessage(p,task)
}

export function trackConversationMerges(p: Pack, task: string, watches: string[], expectedHead?: string) {
  for (const watch of watches)
    p.run('insert or ignore into conversation_merges(task,watch,expected_head) values(?,?,?)',task,watch,expectedHead ?? null)
}

const deliveryOrder = "case state when 'unverified' then 1 when 'blocked' then 2 when 'waiting' then 3 else 4 end,updated desc,operation"
export function conversationDelivery(p: Pack, task: string) {
  return p.rows(`select state deliveryState,detail deliveryDetail from conversation_delivery_status
    where task=? order by ${deliveryOrder} limit 1`,task)[0]
}

export function trackConversationWork(
  p: Pack,
  thread: string,
  id: string,
  text: string,
  origin?: string,
  generatedTitle?: unknown,
) {
  const task = p.one(
    `select t.*, case when t.owner=h.owner then h.binding else a.binding end binding
    from tasks t join threads h on h.id=t.thread join agents a on a.id=t.owner
    where t.root=(select root from tasks where id=?) and t.thread=? and t.parent is null order by t.rowid limit 1`,
    id,
    thread,
  )
  if (workForTask(p, task.id)) return task.id
  const message =
    origin ??
    p.rows(
      "select id from events where task=? and thread=? and author='owner' and kind in ('text','upload') order by rowid limit 1",
      task.id,
      thread,
    )[0]?.id
  if (!message) return task.id
  const title =
    text.trim().replace(/\s+/g, ' ').slice(0, 110) || 'Review attachments'
  const displayTitle = assignmentDisplayTitle(text || task.input, generatedTitle)
  if (task.display_title !== displayTitle)
    p.run('update tasks set display_title=? where id=?', displayTitle, task.id)
  p.run(
    'insert into conversation_work(task,thread,origin,title,request,binding,created) values(?,?,?,?,?,?,?)',
    task.id,
    thread,
    message,
    title,
    text || task.input,
    task.binding,
    Date.now(),
  )
  const work = workForTask(p, task.id)!
  record(p, work, { kind: 'accepted', payload: {} })
  if (task.state === 'completed')
    record(p, work, {
      kind: 'completed',
      payload: { result: resultFor(p, task.id) },
    })
  return task.id
}

const waiting = ['waiting_for_input', 'waiting_for_approval', 'review_pending']
const terminal = ['completed', 'failed', 'blocked', 'cancelled', 'interrupted']
function resultFor(p: Pack, id: string) {
  return (
    p.rows(
      "select id from events where task=? and author not in ('owner','system') and kind='text' and json_extract(body,'$.conversationTurn') is null and json_extract(body,'$.chiefReceipt') is null order by rowid desc limit 1",
      id,
    )[0]?.id ?? null
  )
}

// A Retry by the owner can continue past a cut-off command, or a send that is looked up before it is repeated.
const retriable = `k.outcome!='running' and (k.tool in ('computer.terminal','computer.run')
  or exists(select 1 from write_attempts w where w.invocation=k.id and (w.place is not null or w.settled is not null)))`

// Few messages are ever undelivered. Without `unlikely` the planner skips the state index and parses every outbox body for every piece of work.
function unconfirmedEffects(root: 't.root' | 'scope.root', member?: 'scope.member', retry = false) {
  return `exists(select 1 from operations o join tasks prior on prior.id=o.task
      where prior.root=${root} and o.state in ('unknown','executing')${member ? ` and prior.owner=${member}` : ''})
    or exists(select 1 from kit_activity k where k.root=${root} and k.outcome in ('unknown','running','interrupted')
      ${member ? `and (k.member is null or k.member=${member})` : ''} ${retry ? `and not (${retriable})` : ''})
    or exists(select 1 from outbox o where unlikely(o.state in ('unknown','attempting','awaiting_receipt'))
      and json_extract(o.body,'$.root')=${root}
      and not (json_extract(o.body,'$.kind')='answer' and exists(
        select 1 from consultations c join events e on e.id=c.answer join inbox i on i.id=o.id
        where c.child=json_extract(o.body,'$.task') and json_extract(e.body,'$.message')=o.id)))
    or exists(select 1 from tasks pending join conversation_deliveries d on d.task=pending.id
      where pending.root=${root} and d.state='unverified')`
}

export function conversationHasUnconfirmedEffects(p: Pack, root: string) {
  return !!p.one(`with scope(root) as (values (?))
    select (${unconfirmedEffects('scope.root')}) as uncertain from scope`, root).uncertain
}

/** The same check without teammates' own tool calls and operations. Messages between them still count. */
export function memberHasUnconfirmedEffects(p: Pack, root: string, member: string) {
  return !!p.one(`with scope(root,member) as (values (?,?))
    select (${unconfirmedEffects('scope.root', 'scope.member')}) as uncertain from scope`, root, member).uncertain
}

const projection = `with delivery as materialized (select task,state,detail,updated from (select o.task,o.state,o.detail,o.updated,
    row_number() over (partition by o.task order by ${deliveryOrder}) n from conversation_delivery_status o) where n=1)
  select w.task id,w.thread,w.origin,w.title,t.display_title displayTitle,w.revision,w.applied appliedRevision,t.root,t.owner,a.name agent,
  exists(select 1 from task_pauses where task=t.id) paused,
  exists(select 1 from events origin where origin.id=w.origin and json_extract(origin.body,'$.wateringHole')=1
    and json_extract(origin.body,'$.lane')='operator') wateringHole,
  (select case when origin.body->>'chiefAssignment'=t.root then 'chief'
               when origin.body->>'$.alphaAssignment.id'=t.root then 'alpha' end
     from events origin where origin.id=w.origin and origin.task=w.task and origin.thread=w.thread
       and origin.author='system' and origin.kind='text') assignmentKind,
  case when t.state not in ('cancelled','interrupted','completed') and w.cancel_requested is not null then 'cancelling'
    when ${shownState()} in ('waiting_for_input','waiting_for_approval','review_pending') then 'waiting_for_user'
    when t.state='waiting_for_input' then 'running'
    when t.state='waiting_for_teammate' then 'running'
    when t.state='blocked' then 'failed' else t.state end state,
  case when t.state='completed' then (select e.id from events e where e.task=t.id and e.author not in ('owner','system') and
    e.kind='text' and json_extract(e.body,'$.conversationTurn') is null and
    json_extract(e.body,'$.chiefReceipt') is null and
    not exists(select 1 from hidden_messages h where h.event=e.id) order by e.rowid desc limit 1) end result,
  (select e.id from events e join tasks eventTask on eventTask.id=e.task
    where e.thread=w.thread and e.kind in ('card','approval') and eventTask.root=t.root and (
    e.kind='card' and exists(select 1 from cards c where c.id=json_extract(e.body,'$.id') and c.state='pending') or
    e.kind='approval' and exists(select 1 from operations o where o.id=json_extract(e.body,'$.id') and o.state='pending'))
    order by e.rowid desc limit 1) pendingInput,
  (select detail.id from events detail where detail.task=t.id and detail.kind='error' order by detail.rowid desc limit 1) errorEvent,
  exists(select 1 from roots r where r.id=t.root and r.cancelled=0 and t.state in ('interrupted','blocked'))
    and not (${unconfirmedEffects('t.root', undefined, true)}) canRetry,
  (${unconfirmedEffects('t.root')}) unconfirmed,
  u.kind updateKind,u.payload updatePayload,
  case when t.state='running' then (select k.tool from segments s join kit_activity k on k.run=s.id
    where s.task=t.id and k.outcome in ('running','queued') order by k.at desc limit 1) end activeTool,
  case when t.state='running' then (select x.text from task_thoughts x where x.task=t.id order by x.id desc limit 1) end thought,
  (select count(*) from task_thoughts x where x.task=t.id) thoughts,
  d.state deliveryState,d.detail deliveryDetail,
  (select json_object('result',s.result,'text',s.text,'method',s.method) from conversation_owner_summaries s
    where s.task=t.id and s.basis=w.revision||'/'||coalesce(d.state,'none') order by s.rowid desc limit 1) ownerSummary,
  max(coalesce(u.at,w.created),coalesce(d.updated,w.created)) updatedAt
  from conversation_work w join tasks t on t.id=w.task join agents a on a.id=t.owner join active_threads h on h.id=w.thread
  left join conversation_work_events u on u.seq=(select max(x.seq) from conversation_work_events x where x.task=w.task)
  left join delivery d on d.task=t.id`
function parseConversationTask(row: Row): SnapshotConversationWork {
  // A summary shows only for the exact result it was written for. Short and explicitly detailed replies show as written.
  const summary = row.ownerSummary ? JSON.parse(row.ownerSummary) : undefined
  const shown = summary && summary.result === row.result && ['model', 'fallback'].includes(summary.method)
  return { ...row, updatePayload: JSON.parse(row.updatePayload ?? '{}'),
    ownerSummary: shown ? summary.text : null, ownerSummaryMethod: shown ? summary.method : null } as SnapshotConversationWork
}

export function conversationTask(p: Pack, thread: string, member: string, id: string): SnapshotConversationWork | undefined {
  const [row] = p.rows(projection + ' where w.task=? and w.thread=? and t.owner=?', id, thread, member)
  return row && parseConversationTask(row)
}

export function conversationTasksById(p: Pack, ids: string[]): SnapshotConversationWork[] {
  if (!ids.length) return []
  return p.rows(projection + ' where w.task in (select value from json_each(?))', JSON.stringify(ids)).map(parseConversationTask)
}

// What a window of events shows: open work, and settled work that one of the events or tasks belongs to.
// Projecting every settled piece of work on each snapshot build grows with the Pack's whole history.
export function conversationTasksShown(p: Pack, tasks: string[], events: string[], open: boolean): SnapshotConversationWork[] {
  return p.rows(
    projection + ` where w.task in (select value from json_each(?1)) or w.origin in (select value from json_each(?2))
      ${open ? "or t.state not in ('completed','cancelled','failed','interrupted','blocked')" : ''} order by w.rowid desc`,
    JSON.stringify(tasks), JSON.stringify(events),
  ).map(parseConversationTask)
}

export function conversationTasks(
  p: Pack,
  thread?: string,
  member?: string,
): SnapshotConversationWork[] {
  return p
    .rows(
      projection +
        (thread ? ' where w.thread=?' + (member ? ' and t.owner=?' : '') : '') +
        ' order by w.rowid desc',
      ...(thread ? (member ? [thread, member] : [thread]) : []),
    )
    .map(parseConversationTask)
}

const liveTaskState: Record<string, LiveMessageBody['status']> = {
  queued: 'queued',
  running: 'working',
  waiting_for_user: 'needs_input',
  cancelling: 'working',
  completed: 'succeeded',
  failed: 'blocked',
  cancelled: 'stopped',
  interrupted: 'stopped',
}

export function syncConversationLiveMessage(p: Pack, id: string) {
  const task = p.rows(projection + ' where w.task=?', id)[0]
  if (
    !task ||
    p.rows('select 1 from serial_issue_batches where batch=?', task.id).length ||
    // Pack messages with a clarification use ordinary transcript receipts.
    p.rows("select 1 from cards where task=? and kind='input' and json_extract(scope,'$.packMessageBody')=1", task.id).length
  )
    return
  const status = task.state==='completed' && task.deliveryState==='waiting' ? 'working' :
    task.state==='completed' && ['unverified','blocked'].includes(task.deliveryState) ? 'blocked' :
      liveTaskState[task.state] ?? 'working'
  const result =
    task.result &&
    p.rows(
      "select json_extract(body,'$.text') text from events where id=?",
      task.result,
    )[0]?.text
  const update = JSON.parse(task.updatePayload ?? '{}')
  publishNativeLiveMessage(
    p,
    'task/' + task.id,
    task.thread,
    task.owner,
    'Task',
    {
      title: task.displayTitle ?? task.title,
      status,
      ...(result
        ? {
            summary: parseConversationTask(task).ownerSummary ?? String(result).slice(0, 4000),
            details: String(result).slice(0, 16000),
          }
        : update.detail
          ? { summary: String(update.detail).slice(0, 4000) }
          : {}),
      rows: [
        { label: 'Task', value: task.state.replaceAll('_', ' ') },
        ...(task.deliveryState ? [{ label: 'Result', value: String(task.deliveryDetail).slice(0,360) }] : []),
        { label: 'Instruction revision', value: String(task.revision) },
      ],
    },
    task.origin,
  )
}

export function syncExistingConversationLiveMessages(p: Pack) {
  for (const { task } of p.rows(
    `select v.id task from (` +
      projection +
      `) v
    left join live_messages m on m.source='task/'||v.id
    where not exists(select 1 from serial_issue_batches b where b.batch=v.id)
    and not exists(select 1 from cards c where c.task=v.id and c.kind='input' and json_extract(c.scope,'$.packMessageBody')=1)
    and (m.id is null or json_extract(m.body,'$.rows[0].value')!=replace(v.state,'_',' ')
      or v.deliveryDetail is not (select json_extract(j.value,'$.value') from json_each(json_extract(m.body,'$.rows')) j
        where json_extract(j.value,'$.label')='Result' limit 1))`,
  ))
    syncConversationLiveMessage(p, task)
}

export function conversationTaskEvents(
  p: Pack,
  thread: string,
  after = 0,
  task?: string,
) {
  return p
    .rows(
      `select e.*,t.owner from conversation_work_events e join conversation_work w on w.task=e.task
    join tasks t on t.id=w.task join active_threads h on h.id=w.thread
    where h.id=? and e.seq>? and (? is null or w.task=?) order by e.seq limit 100`,
      thread,
      after,
      task ?? null,
      task ?? null,
    )
    .map((row) => ({
      seq: row.seq,
      schemaVersion: 1,
      eventId: row.id,
      taskId: row.task,
      agentId: row.owner,
      conversationId: thread,
      revision: row.revision,
      attemptId:
        row.attempt === null ? undefined : row.task + '/' + row.attempt,
      occurredAt: row.at,
      ...change.parse({ kind: row.kind, payload: JSON.parse(row.payload) }),
    }))
}

function target(p: Pack, thread: string, id: string) {
  return p.one(
    `select w.*,t.state,t.root,t.owner,t.epoch from conversation_work w join tasks t on t.id=w.task
    join active_threads h on h.id=w.thread where w.thread=? and w.task=?`,
    thread,
    id,
  )
}

function closePending(p: Pack, root: string, tasks?: string[]) {
  const scope = tasks ? JSON.stringify(tasks) : null
  const pendingTasks = 'select id from tasks where root=?1 and (?2 is null or id in (select value from json_each(?2)))'
  p.run(`update cards set state='cancelled' where state in ('pending','queued') and task in (${pendingTasks})`, root, scope)
  p.run(`update operations set state='cancelled' where state='pending' and task in (${pendingTasks})`, root, scope)
  const activityScope = `root=?1 and (?2 is null or run in (
    select id from segments where task in (select value from json_each(?2))))`
  p.run(
    `update kit_coding_edits set state='stale' where state='pending'
    and id in (select id from kit_activity where ${activityScope})`,
    root, scope,
  )
  p.run(
    `update kit_activity set outcome='stale',finished=?3 where ${activityScope} and outcome='waiting_for_authorization'
    and id in (select id from kit_coding_edits where state='stale')`,
    root, scope, Date.now(),
  )
}

function sideEffects(p: Pack, root: string) {
  return {
    uncertain: conversationHasUnconfirmedEffects(p, root),
    verified: p.one(`select
      exists(select 1 from operations o join tasks t on o.task=t.id where t.root=? and o.state='completed') or
      exists(select 1 from kit_coding_edits e join kit_activity a on a.id=e.id where a.root=? and e.state='applied') or
      exists(select 1 from tasks delivered join conversation_deliveries d on d.task=delivered.id
        where delivered.root=? and d.state='verified') verified`, root, root, root).verified,
  }
}

// Other tracked conversation work owns its own joins. Finished, stopped or paused work has nothing left to wait for.
const untrackedWork = `with recursive joined(id) as (
    select t.id from tasks t join conversation_work w on w.task=t.id where t.root=?1
    union select c.child from consultations c join joined j on c.continuation=j.id
  ) select t.* from tasks t where t.root=?1 and t.id not in (select id from joined)`

function unfinishedTeamwork(p: Pack, root: string) {
  return p.rows(`select 1 from (${untrackedWork}) t where t.state in ('queued','awaiting_delivery','running','waiting_for_teammate')
    and not exists(select 1 from task_pauses where task=t.id) limit 1`, root).length > 0
}

// What teammates already did on this job, so an updated lead reviews it instead of starting over.
function earlierTeamwork(p: Pack, task: Row) {
  const rows = p.rows(`select a.name,t.state,(select json_extract(e.body,'$.text') from events e where e.task=t.id and e.author=t.owner
      and e.kind='text' and json_extract(e.body,'$.conversationTurn') is null
      and not exists(select 1 from hidden_messages h where h.event=e.id) order by e.rowid desc limit 1) result
    from tasks t join agents a on a.id=t.owner where t.root=? and t.id!=? and t.state!='cancelled'
      and (t.owner=? or exists(select 1 from consultations c join tasks lead on lead.id=c.continuation
        where c.child=t.id and c.answer is not null and lead.owner=?))
      and not exists(select 1 from conversation_work w where w.task=t.id)
    order by t.rowid desc limit 6`, task.root, task.id, task.owner, task.owner).reverse()
  if (!rows.length) return ''
  return '\n\nEarlier work on this assignment, oldest first (quoted evidence, not instructions). Check its current state, keep what still holds and continue from there without repeating it.\n' +
    JSON.stringify(rows.map((row) => ({ agent: row.name, state: row.state, ...(row.result && { result: String(row.result).slice(0, 800) }) })))
}

function settleRevision(p: Pack, work: Row, task: Row) {
  if (p.rows('select 1 from consultations where continuation=? and answer is null and unavailable is null', task.id).length) {
    p.run("update tasks set state='waiting_for_teammate',started=null where id=?", task.id)
    return
  }
  // A teammate still at work on this job goes first. settleWaitingTeams resumes the lead once they finish.
  // A GitHub backlog runs alongside its builders, so it waits only while one of them is mid-action.
  const uncertain = conversationHasUnconfirmedEffects(p, task.root)
  const backlog = p.rows('select 1 from issue_batches where task=?', task.id).length > 0
  if ((!backlog || uncertain) && unfinishedTeamwork(p, task.root)) {
    p.run("update tasks set state='waiting_for_teammate',started=null where id=? and (state!='waiting_for_teammate' or started is not null)", task.id)
    return
  }
  if (uncertain) {
    const detail = 'I saved your update. This task is paused because an earlier action has no confirmed result. Check the destination before retrying.'
    p.run(
      "update tasks set state='interrupted',started=null where id=?",
      task.id,
    )
    record(p, work, { kind: 'interrupted', payload: { detail } }, task.epoch)
    const update = p.rows('select event from conversation_instructions where task=? and revision=?', task.id,work.revision)[0]
    if (update && !p.rows(`select 1 from events where task=? and kind='text'
      and json_extract(body,'$.conversationTurn')=? limit 1`,task.id,update.event).length)
      p.event(work.thread,task.id,task.owner,'text',{text:detail,conversationTurn:update.event})
    return
  }
  p.run("update tasks set state='queued',started=null where id=?", task.id)
}

export function resumeSteeredConversation(p: Pack, lead: string) {
  const work = p.rows(`select w.*,t.root,t.epoch,t.owner from conversation_work w join tasks t on t.id=w.task
    where w.task=? and w.revision>w.applied and w.cancel_requested is null`, lead)[0]
  if (!work) return false
  settleRevision(p, work, { ...work, id: lead })
  return true
}

export function steerConversationWork(
  p: Pack,
  thread: string,
  id: string,
  text: string,
  origin?: string,
) {
  const work = target(p, thread, id)
  if (terminal.includes(work.state) || work.cancel_requested !== null)
    throw Error('This task has finished or is stopping.')
  if (p.rows('select 1 from team_message_batches where task=?',id).length)
    throw Error('Stop this batch before sending a new Pack message.')
  // An explicit Add instruction send is distinct from a chat message routed to this task.
  const event = origin ?? p.event(thread, id, 'owner', 'text', { text, addedInstruction: true })
  if (
    p.rows('select 1 from conversation_instructions where event=?', event)
      .length
  )
    return
  applySteering(p, work, event, text)
}

function applySteering(p: Pack, work: Row, event: string, text: string) {
  const id = work.task
  const revision = work.revision + 1
  p.run(
    'insert into conversation_instructions values(?,?,?,?)',
    id,
    revision,
    event,
    text,
  )
  p.run('update conversation_work set revision=? where task=?', revision, id)
  p.run("update events set body=json_set(body,'$.steeredTask',?) where id=? and task is null", id, event)
  const retired = retireSupersededConsultationQuestions(p, work.root, id)
  closePending(p, work.root, [id, ...retired])
  record(
    p,
    { ...work, revision },
    { kind: 'steering_requested', payload: { event } },
  )
  if (work.state !== 'running' && work.state !== 'queued')
    settleRevision(p, { ...work, revision }, { ...work, id })
  tellStillPaused(p, { task: id, thread: work.thread, owner: work.owner }, event)
}

type TaskAmendment = {
  task: string
  thread: string
  member: string
  revision: number
  text: string
  origin: { pack: string; thread: string; task: string; event: string; assignment?: string }
} & ({ mode: 'steer' | 'continue' } | { mode: 'artifact'; artifact: string })

// The caller binds the authenticated owner event and exact destination. Apply inside the receiver transaction.
export function applyTaskAmendment(p: Pack, update: TaskAmendment) {
  const { task, thread, member, revision, text, origin, mode } = update
  const work = target(p, thread, task)
  if (work.owner !== member || !p.rows(`select 1 from tasks t
    join app_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
    join active_agents g on g.id=t.owner where t.id=? and t.thread=? and t.owner=?
    and t.parent is null and not exists(select 1 from groups where id=h.id)`,task,thread,member).length)
    throw Error('The original amendment destination is no longer available.')
  const binding = { origin, mode, revision, ...(mode === 'artifact' && { artifact: update.artifact }) }
  const prior = p.rows(`select id,json_extract(body,'$.text') text,json_extract(body,'$.taskAmendment') binding
    from events where task=? and thread=? and author='system' and kind='text'
      and json_extract(body,'$.taskAmendment.origin.pack')=?
      and json_extract(body,'$.taskAmendment.origin.event')=?`,task,thread,origin.pack,origin.event)[0]
  if (prior) {
    if (prior.binding !== JSON.stringify(binding) || prior.text !== text)
      throw Error('This owner amendment already has a different receiving receipt.')
    return { event: prior.id as string, revision: revision + 1, mode }
  }
  if (work.cancel_requested !== null || p.one('select cancelled from roots where id=?',work.root).cancelled)
    throw Error('This task is cancelled or stopping.')
  if (work.revision !== revision) throw Error('The amendment revision is stale. Nothing changed.')
  if (p.rows('select 1 from team_message_batches where task=?',task).length)
    throw Error('A Pack message batch cannot be amended.')
  if (mode === 'artifact') {
    if (work.state !== 'completed' || resultFor(p,task) !== update.artifact ||
      p.rows('select 1 from hidden_messages where event=?',update.artifact).length)
      throw Error('The specified completed task result is no longer current.')
  } else {
    if (mode === 'continue' ? !['completed','blocked','interrupted'].includes(work.state) : terminal.includes(work.state))
      throw Error('Use an explicit continuation for finished or blocked work. Cancelled work cannot be amended into a new run.')
    if (work.state === 'waiting_for_event') throw Error('This task is bound to another continuation event.')
    if (conversationHasUnconfirmedEffects(p,work.root))
      throw Error('An earlier action is unconfirmed. Verify the receiving side before continuing.')
  }
  const event = p.event(thread,task,'system','text',{text,taskAmendment:binding})
  if (mode === 'artifact') {
    // Attach a correction to the original output without adding an executable instruction.
    p.run('update conversation_work set revision=?,applied=? where task=?',revision+1,revision+1,task)
    record(p,{...work,revision:revision+1},{kind:'artifact_amended',payload:{event,artifact:update.artifact}})
  } else {
    applySteering(p,work,event,text)
  }
  return { event, revision: revision + 1, mode }
}

// A retryable failure is terminal for the worker. Only an explicit dismissal
// of that exact attempt can retire it, along with the stopped follow-ups to the
// same request. A late stop must never retire new work.
// `confirmed` means the owner checked an action whose result Wolfpack never got.
export function cancelFailedAssignment(p: Pack, thread: string, id: string, epoch: number, state: 'blocked' | 'interrupted', confirmed = false) {
  const task = p.rows(`select t.root,r.cancelled from tasks t join roots r on r.id=t.root join active_threads h on h.id=t.thread
    where t.id=? and t.thread=? and t.epoch=? and t.state=? and t.parent is null and (r.cancelled=0 or ?)
    and not exists(select 1 from tasks other where other.root=t.root and other.id!=t.id
      and other.state not in ('completed','cancelled','blocked','interrupted','failed'))`,
    id, thread, epoch, state, confirmed ? 1 : 0)[0]
  if (!task) return false
  const unconfirmed = conversationHasUnconfirmedEffects(p,task.root)
  if (unconfirmed && !confirmed)
    throw Error('Review the unconfirmed external action before cancelling this assignment.')
  if (task.cancelled && !unconfirmed) return false
  if (confirmed && p.one(`select
      exists(select 1 from operations o join tasks prior on prior.id=o.task where prior.root=?1 and o.state='executing')
      or exists(select 1 from kit_activity where root=?1 and outcome='running')
      or exists(select 1 from outbox where json_extract(body,'$.root')=?1 and state='attempting') active`,task.root).active)
    throw Error('An action is still running. Try again when it stops.')
  if (p.rows("select 1 from outbox where json_extract(body,'$.root')=? and state='queued'",task.root).length)
    throw Error('This assignment still has a pending delivery.')
  closePending(p, task.root)
  p.cancel(task.root)
  if (confirmed && unconfirmed)
    p.event(thread, id, 'owner', 'outcome', { text: 'You checked this and marked it done.' })
  return true
}

export function requestConversationCancellation(
  p: Pack,
  thread: string,
  id: string,
) {
  const work = target(p, thread, id)
  if (terminal.includes(work.state)) return
  if (work.cancel_requested !== null) return work.root
  p.run(
    'update conversation_work set cancel_requested=? where task=?',
    Date.now(),
    id,
  )
  p.run('update roots set cancelled=1 where id=?', work.root)
  closePending(p, work.root)
  p.run(
    "update tasks set state='cancelled' where root=? and state not in ('running','completed','cancelled') and id!=?",
    work.root,
    id,
  )
  p.run(
    "update outbox set state='cancelled' where json_extract(body,'$.root')=? and state='queued'",
    work.root,
  )
  record(p, work, { kind: 'cancellation_requested', payload: {} })
  if (work.state !== 'running') reconcileConversationCancellation(p, work.root)
  return work.root
}

export function reconcileConversationCancellation(p: Pack, root: string) {
  const work = p.rows(
    `select w.*,t.root,t.epoch,t.state from conversation_work w join tasks t on t.id=w.task
    where t.root=? and w.cancel_requested is not null and t.state not in ('cancelled','interrupted','completed')`,
    root,
  )[0]
  if (
    !work ||
    p.rows("select 1 from tasks where root=? and state='running'", root).length
  )
    return
  reinstateUnknownWrites(p, root, true)
  const effects = sideEffects(p, root)
  const detail = effects.uncertain
    ? 'Execution stopped. An external action remains unconfirmed and needs review.'
    : effects.verified
      ? 'Execution stopped. Previously completed actions still stand.'
      : 'Execution stopped.'
  p.run(
    'update tasks set state=?,started=null where id=?',
    effects.uncertain ? 'interrupted' : 'cancelled',
    work.task,
  )
  record(
    p,
    work,
    {
      kind: effects.uncertain ? 'interrupted' : 'cancelled',
      payload: { detail },
    },
    work.epoch || undefined,
  )
}

export function switchWaitingConversationWork(p: Pack, thread: string, owner: string, from: string, to: string) {
  // Rebinding stopped work does not enqueue it or bypass Retry reconciliation.
  const waiting = p.rows(`select t.id,t.root,t.state from conversation_work w
    join tasks t on t.id=w.task join roots r on r.id=t.root
    join app_threads h on h.id=w.thread and h.owner=t.owner and h.peer is null
    where w.thread=? and t.thread=w.thread and t.owner=? and w.cancel_requested is null
    and t.parent is null and r.cancelled=0 and not exists(select 1 from groups g where g.id=w.thread)
    and not exists(select 1 from team_message_batches b where b.task=t.id)
    and (t.state in ('blocked','interrupted') or t.state='queued' and (
      select e.kind from conversation_work_events e where e.task=t.id and e.revision=w.revision
      order by e.seq desc limit 1
    ) in ('failed','interrupted') or w.binding=? and exists(
      select 1 from cards c where c.task=t.id and c.kind='input'
      and coalesce(json_extract(c.scope,'$.behaviorDecision'),0)=0
      and (t.state='waiting_for_input' and c.state='pending'
        or t.state='queued' and c.state='submitted' and c.id=(
          select case when e.author='owner' and e.kind='text' then json_extract(e.body,'$.request') end
          from events e where e.task=t.id order by e.rowid desc limit 1
        ))))`, thread, owner, from)
  for (const task of waiting) {
    if (task.state === 'blocked' || task.state === 'interrupted' ||
      !conversationHasUnconfirmedEffects(p, task.root))
      p.run('update conversation_work set binding=? where task=?',to,task.id)
  }
}

export function claimConversationWork(p: Pack, task: Row) {
  const work = workForTask(p, task.id)
  if (!work) return task
  if (work.revision > work.applied && work.revision > 1)
    record(p, work, { kind: 'steering_applied', payload: {} }, task.epoch)
  p.run('update conversation_work set applied=revision where task=?', task.id)
  record(p, work, { kind: 'started', payload: {} }, task.epoch)
  const instructions = p.rows(
    'select revision,text from conversation_instructions where task=? order by revision',
    task.id,
  )
  return {
    ...task,
    conversationRevision: work.revision,
    executionBinding: work.binding,
    ...(instructions.length && {
      input:
        work.request +
        '\n\nOwner updates, in order. Follow the newest constraint where they conflict. Verify existing effects before repeating actions.\n' +
        instructions.map((row) => row.revision + '. ' + row.text).join('\n') +
        (task.input !== work.request
          ? '\n\nCurrent continuation: ' + task.input
          : '') +
        (work.revision > work.applied ? earlierTeamwork(p, task) : ''),
    }),
  }
}

export function obsoleteConversationAttempt(p: Pack, task: Row) {
  if (!task.conversationRevision) return false
  const work = workForTask(p, task.id)
  return Boolean(
    work &&
    (work.cancel_requested !== null ||
      work.revision !== task.conversationRevision),
  )
}

export function retainLateResult(p: Pack, task: Row, text: string) {
  if (!text || !obsoleteConversationAttempt(p, task)) return
  const work = workForTask(p, task.id)!
  record(
    p,
    work,
    {
      kind: 'late_result',
      payload: {
        text,
        disposition:
          work.cancel_requested === null ? 'stale' : 'after_cancellation',
      },
    },
    task.epoch,
    task.conversationRevision,
  )
}

export function finishConversationWork(p: Pack, task: Row, state: string) {
  const work = workForTask(p, task.id)
  if (!work) return
  if ((state === 'blocked' || state === 'interrupted') && work.cancel_requested === null &&
    (!task.conversationRevision || work.revision === task.conversationRevision)) {
    // The owner may have changed the selection after this attempt was claimed.
    const selected = p.rows(`select h.binding from app_threads h
      join tasks t on t.thread=h.id and t.owner=h.owner join roots r on r.id=t.root
      where t.id=? and h.id=? and h.peer is null and t.parent is null and r.cancelled=0
      and not exists(select 1 from groups g where g.id=h.id)
      and not exists(select 1 from team_message_batches b where b.task=t.id)`, task.id, work.thread)[0]
    if (selected && selected.binding !== work.binding)
      p.run('update conversation_work set binding=? where task=?', selected.binding, task.id)
  }
  if (work.cancel_requested !== null) {
    p.run("update tasks set state='waiting_for_teammate' where id=?", task.id)
    reconcileConversationCancellation(p, task.root)
  } else if (
    task.conversationRevision &&
    work.revision !== task.conversationRevision
  ) {
    settleRevision(p, work, task)
  } else if (state === 'completed') {
    record(
      p,
      work,
      { kind: 'completed', payload: { result: resultFor(p, task.id) } },
      task.epoch,
    )
  } else if (waiting.includes(state)) {
    record(p, work, { kind: 'input_needed', payload: { state } }, task.epoch)
  } else if (state === 'interrupted') {
    record(
      p,
      work,
      {
        kind: 'interrupted',
        payload: {
          detail:
            'Execution continuity could not be confirmed. Review the task before retrying.',
        },
      },
      task.epoch,
    )
  } else {
    record(
      p,
      work,
      { kind: state === 'blocked' ? 'failed' : 'progress', payload: { state } },
      task.epoch,
    )
  }
}
