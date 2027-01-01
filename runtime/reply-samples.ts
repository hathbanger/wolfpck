import type { DatabaseSync } from 'node:sqlite'
import type { FeedbackFocus, ReplyVerdict } from './reply-verdicts.ts'

// Used only for personal transcript history. A caller must separately check
// the source context before disclosing or reusing an event.
export const personalReply = `join active_threads h on h.id=e.thread
  join active_agents a on a.id=e.author
  where h.peer is null and e.kind='text'
    and json_type(e.body,'$.text')='text' and length(trim(json_extract(e.body,'$.text')))>0
    and json_extract(e.body,'$.appBuild') is null
    and not exists(select 1 from hidden_messages x where x.event=e.id)
    and not exists(select 1 from issue_build_chat b where b.task=e.task)
    and not exists(select 1 from issue_build_tasks b where b.task=e.task)
    and (json_extract(e.body,'$.pair') is null or json_extract(e.body,'$.pair') in (select id from active_threads))`

// Use the same visibility checks for writes, the owner queue and offline evaluation.
export const visibleReply = `${personalReply}
    and not context_expired(json_extract(e.body,'$.segment')) and not context_expired(e.task)`

export type ReplySample = {
  event: string
  replied: number
  at: number
  member: string
  verdict: ReplyVerdict
  focus?: FeedbackFocus | null
  job: string | null
  taskState: string | null
  turnState: string | null
  goalState: string | null
  cost: number | null
  request: string | null
}

// Join live outcomes at read time. Task completion and owner satisfaction are separate signals.
export function replySamples(db: DatabaseSync, from: number, to: number, member?: string) {
  return db
    .prepare(
      `select f.event,f.at,e.at replied,e.author member,f.verdict,json_extract(f.evidence,'$.feedbackFocus') focus,coalesce(t.root,c.id) job,
    t.state taskState,c.state turnState,g.state goalState,json_extract(f.evidence,'$.cost') cost,
    json_extract(f.evidence,'$.request') request
    from reply_feedback f join events e on e.id=f.event
    left join tasks t on t.id=json_extract(f.evidence,'$.task') and t.thread=e.thread
    left join conversation_turns c on c.id=json_extract(f.evidence,'$.turn') and c.thread=e.thread and c.member=e.author
    left join durable_goals g on g.root=t.root
    ${visibleReply} and f.at>=? and f.at<? ${member ? 'and e.author=?' : ''}
    order by f.at desc,f.rowid desc`,
    )
    .all(from, to, ...(member ? [member] : [])) as ReplySample[]
}

// One vote per root or fast conversation turn for recurrence. Never combine agents or Packs.
export function repeatGroups(rows: ReplySample[]) {
  const groups = new Map<string, Map<string, ReplySample>>()
  for (const row of rows) {
    if (!row.job || row.verdict === 'nailed') continue
    const key = row.member + '/' + row.verdict
    const jobs = groups.get(key) ?? new Map<string, ReplySample>()
    if (!jobs.has(row.job)) jobs.set(row.job, row)
    groups.set(key, jobs)
  }
  return [...groups.values()].filter((jobs) => jobs.size >= 2).map((jobs) => [...jobs.values()])
}
