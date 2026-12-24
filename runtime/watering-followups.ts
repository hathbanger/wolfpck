import { limits, type Pack } from './store.ts'
import { applyTaskAmendment } from './conversation-work.ts'
import { isNote, noteMarker, releaseNotes } from './watering-notes.ts'

export type FollowUp = {
  request: string
  page: string
  sender: string
  payload: string
  task: string
  thread: string
  member: string
  operator: string
  text: string
}

const working = "('queued','running','awaiting_delivery','waiting_for_teammate')"

/** Work on this job a new instruction would stop: the lead mid-turn, or a teammate who has not finished. */
export function openWork(p: Pack, task: string): number {
  return p.one(
    `select count(*) n from tasks t join tasks lead on lead.id=? where t.root=lead.root
      and (t.id=lead.id and t.state in ('running','awaiting_delivery','waiting_for_teammate') or t.id!=lead.id and t.state in ${working})
      and not exists(select 1 from task_pauses where task=t.id)`,
    task,
  ).n
}

export function deliverFollowUp(p: Pack, row: FollowUp) {
  const work = p.one(
    'select t.state,w.revision from conversation_work w join tasks t on t.id=w.task where t.id=?',
    row.task,
  )
  p.run(
    `update roots set request_limit=null,budget_windows=budget_windows+(ms>=budget_windows*?),ms=min(ms,budget_windows*?)
      where id=(select root from tasks where id=?)`,
    limits.computeMs,
    limits.computeMs,
    row.task,
  )
  const { event, revision } = applyTaskAmendment(p, {
    thread: row.thread,
    task: row.task,
    member: row.member,
    revision: work.revision,
    mode: ['completed', 'blocked', 'interrupted'].includes(work.state) ? 'continue' : 'steer',
    text: row.operator + '\n' + (isNote(p, row.request) ? noteMarker(row.request) : row.text),
    origin: { pack: p.id, thread: row.thread, task: row.task, event: row.request },
  })
  p.run("update events set body=json_set(body,'$.wateringHole',1,'$.operator',?) where id=?", row.operator, event)
  p.run(
    'insert into watering_deliveries values(?,?,?,?,?,?,?,?)',
    row.request,
    row.page,
    row.sender,
    row.payload,
    row.task,
    event,
    revision,
    Date.now(),
  )
  p.run('delete from watering_followups where request=?', row.request)
  return { event, revision }
}

export function holdFollowUp(p: Pack, row: FollowUp) {
  if (p.one('select count(*) n from watering_followups where task=? and failed is null', row.task).n >= 20)
    throw Error('Twenty follow-ups are already waiting for this assignment.')
  p.run(
    `insert into watering_followups(request,page,sender,payload,task,thread,member,operator,text,created)
      values(?,?,?,?,?,?,?,?,?,?)`,
    row.request,
    row.page,
    row.sender,
    row.payload,
    row.task,
    row.thread,
    row.member,
    row.operator,
    row.text,
    Date.now(),
  )
}

export const waitingFollowUps = (p: Pack, task: string) =>
  p.rows('select * from watering_followups where task=? and failed is null order by rowid', task) as FollowUp[]

/** Delivers follow-ups whose assignment has come to rest. Those waiting together arrive together. */
export function tickFollowUps(p: Pack) {
  p.tx(() => releaseNotes(p))
  for (const { task } of p.rows('select distinct task from watering_followups where failed is null')) {
    if (openWork(p, task)) continue
    for (const row of waitingFollowUps(p, task)) {
      // Information alone never resumes a paused job or retires a pending question or approval.
      if (
        isNote(p, row.request) &&
        p.rows(
          `select 1 from tasks where id=? and (state in ('waiting_for_input','waiting_for_approval')
        or exists(select 1 from task_pauses where task=tasks.id))`,
          row.task,
        ).length
      )
        continue
      try {
        p.tx(() => deliverFollowUp(p, row))
      } catch (error) {
        if ((error as { code?: string }).code === 'ERR_SQLITE_ERROR') throw error
        p.run(
          'update watering_followups set failed=? where request=?',
          error instanceof Error ? error.message : 'The follow-up could not be delivered.',
          row.request,
        )
      }
    }
  }
}
