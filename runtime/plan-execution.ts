import type { Pack } from './store.ts'
import { pageBody } from './page-schema.ts'
import { pageRevision } from './page-identity.ts'
import { scrub } from './credential-redaction.ts'

export type StepOutcome = 'done' | 'blocked' | 'skipped'

export function recordPlanStep(
  p: Pack,
  task: string,
  segment: string,
  step: number,
  status: StepOutcome,
  detail: string,
) {
  const row = p.one(
    `select w.id,w.member,w.revision,g.body,coalesce(l.member,g.member) lead
    from page_work w join pages g on g.token=w.page and g.revoked is null
    left join page_leads l on l.page=w.page
    join tasks t on t.id=w.task and t.root=w.root and t.owner=w.member
    join segments s on s.task=t.id and s.thread=t.thread
    where w.task=? and s.id=? and w.blocked is null and not expired_task(t.id) and not context_expired(s.id)`,
    task,
    segment,
  )
  const body = pageBody.parse(JSON.parse(row.body))
  if (
    !body.plan ||
    pageRevision(body, row.lead) !== row.revision ||
    !Number.isInteger(step) ||
    !body.plan.steps[step - 1]
  )
    throw Error('Choose a step on the current plan.')
  if (!detail.trim() || detail.length > 700 || scrub(detail) !== detail)
    throw Error('Give a brief observation without sensitive text.')
  p.run(
    `insert into plan_step_reports(work,step,status,detail,segment,at) values(?,?,?,?,?,?)
    on conflict(work,step) do update set status=excluded.status,detail=excluded.detail,segment=excluded.segment,at=excluded.at
    where status<>excluded.status or detail<>excluded.detail or segment<>excluded.segment`,
    row.id,
    step,
    status,
    detail.trim(),
    segment,
    Date.now(),
  )
  return { step, status }
}

// Cut only very long reports, and at a line end so a table row or list item stays whole.
function shortened(text: string, limit = 12000) {
  if (text.length <= limit) return text
  const cut = text.slice(0, limit)
  const line = cut.lastIndexOf('\n')
  return (line > limit / 2 ? cut.slice(0, line) : cut).trimEnd() + '\n\n…'
}

// Show owner-visible plan work. Private code requests contribute only their explicit step reports.
export function planExecution(p: Pack, page: string, revision: string, labels: string[], reader?: string) {
  const rows = p.rows(
    `select w.kind,a.name lead,w.due,
    case when w.kind='start' and t.state='completed' then (
      select json_extract(e.body,'$.text') from events e join active_threads h on h.id=e.thread
      where e.task=t.id and e.author=t.owner and e.thread=t.thread and e.kind='text' and trim(json_extract(e.body,'$.text'))!=''
        and coalesce(json_extract(e.body,'$.lane'),'')<>'operator' and not context_expired(json_extract(e.body,'$.segment'))
        and not exists(select 1 from hidden_messages m where m.event=e.id) order by e.rowid desc limit 1
    ) end lastUpdate,
    case when w.blocked is not null then 'blocked' when w.task is null then 'scheduled' else coalesce(t.state,'unavailable') end state
    from page_work w left join tasks t on t.id=w.task and t.root=w.root and t.owner=w.member
    join agents a on a.id=w.member where w.page=? and w.revision=? and (w.task is null or not expired_task(w.task))
      and (w.kind='start' or w.reader=? or exists(select 1 from plan_step_reports r where r.work=w.id and not context_expired(r.segment)))
    order by w.due desc,w.rowid desc limit 5`,
    page,
    revision,
    reader ?? null,
  )
  const recorded = p.rows(
    `select r.step,r.status,r.detail,a.name lead,r.at
    from page_work w join tasks t on t.id=w.task and t.root=w.root and t.owner=w.member
    join plan_step_reports r on r.work=w.id join agents a on a.id=w.member
    where w.page=? and w.revision=? and not expired_task(t.id) and not context_expired(r.segment)
    order by r.at,r.rowid`,
    page,
    revision,
  )
  const latest = new Map(recorded.map((r) => [Number(r.step), r]))
  const steps = labels.map((label, i) => {
    const row = latest.get(i + 1)
    return {
      label,
      status: row?.status ?? 'unreported',
      ...(row && { detail: String(row.detail), lead: String(row.lead), at: Number(row.at) }),
    }
  })
  const done = steps.filter((s) => s.status === 'done').length
  const runs = rows.map((r) => {
    const text = r.lastUpdate ? scrub(String(r.lastUpdate)).trim() : ''
    return {
      kind: String(r.kind),
      lead: String(r.lead),
      state: String(r.state),
      at: Number(r.due),
      ...(text && { lastUpdate: shortened(text) }),
    }
  })
  const summary = recorded.length
    ? `${done} of ${steps.length} steps done`
    : runs.some((run) => run.lastUpdate)
      ? 'View completed run'
      : rows.length
        ? 'No step results yet'
        : 'No run recorded'
  return { summary, steps, runs }
}
