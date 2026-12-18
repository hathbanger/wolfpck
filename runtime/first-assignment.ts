import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { storedWorkspace } from './pack-config.ts'
import type { Pack } from './store.ts'

// Freeze what the owner reviewed, even when a later ceremony replaces the audit.
export const captureFirstAssignments = `
  insert or ignore into first_assignments(member,revision,homebase,objective,brief)
  select r.member,b.revision,b.homebase,json_extract(s.value,'$.firstTask'),
    json_object('goal',json_extract(b.answers,'$.goal'),'questions',json(b.questions),
      'answers',json_extract(b.answers,'$.answers'),'evidence',json_extract(s.value,'$.evidence'))
  from team_audit b,json_each(b.report,'$.team') s join team_recruits r on r.specialty=json_extract(s.value,'$.id')
  where b.state='ready' and b.answers is not null and json_type(s.value,'$.firstTask')='text'`

export const firstAssignmentMigration = `
  create table if not exists first_assignments(member text primary key references agents(id), revision text not null,
    homebase text not null, objective text not null, brief text not null, task text unique references tasks(id));
  ${captureFirstAssignments};
  pragma user_version=32;`

export type FirstAssignmentRecord = {
  member: string
  revision: string
  objective: string
  evidence: string[]
  thread: string
  task: string | null
  state: string | null
  applicable: number
}

export function firstAssignments(p: Pack): FirstAssignmentRecord[] {
  const rows =
    p.rows(`select a.member,a.revision,a.objective,json_extract(a.brief,'$.evidence') evidence,
      a.task,t.state,h.id thread,a.homebase=w.homebase applicable
    from first_assignments a join app_threads h on h.owner=a.member and h.peer is null
    join pack_workspace w on w.id=1 left join tasks t on t.id=a.task
    where not exists(select 1 from groups where id=h.id)`)
  return rows.map(
    ({
      member,
      revision,
      objective,
      evidence,
      task,
      state,
      thread,
      applicable,
    }) => ({
      member,
      revision,
      objective,
      task,
      state,
      thread,
      applicable,
      evidence: JSON.parse(evidence),
    }),
  )
}

export function startFirstAssignment(
  p: Pack,
  member: unknown,
  revision: unknown,
) {
  const id = z.uuid().parse(member),
    rev = z.uuid().parse(revision)
  return p.tx(() => queueFirstAssignment(p, id, rev))
}

// Called inside the transaction that recruits the team or starts one assignment.
export function queueFirstAssignment(p: Pack, id: string, rev: string) {
  const entry = p.rows(
    `select a.*,h.id thread from first_assignments a join active_threads h on h.owner=a.member
    where a.member=? and a.revision=? and h.peer is null and not exists(select 1 from groups where id=h.id)`,
    id,
    rev,
  )[0]
  if (!entry) throw Error('Open the current assignment for an active agent.')
  if (entry.task) return { task: entry.task, thread: entry.thread }
  if (entry.homebase !== storedWorkspace(p).homebase)
    throw Error('This assignment belongs to a different homebase.')
  if (
    p.rows(
      "select 1 from tasks where thread=? and state not in ('completed','cancelled','failed','blocked','interrupted') limit 1",
      entry.thread,
    ).length
  )
    throw Error(
      'Finish or stop the current work in this chat before starting the assignment.',
    )
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, entry.objective)
  p.run('update threads set root=? where id=?', root, entry.thread)
  const task = p.task(root, id, entry.thread, entry.objective)
  p.event(entry.thread, task, 'owner', 'text', {
    text: entry.objective,
    firstAssignment: true,
  })
  p.run('update first_assignments set task=? where member=?', task, id)
  return { task, thread: entry.thread }
}

// Follow only task and consultation ancestry. Later messages may reuse the same root.
export function taskAssignment(
  p: Pack,
  task: string,
): Record<string, any> | undefined {
  return p.rows(
    `with recursive ancestry(id) as (
      select ? union select t.parent from tasks t join ancestry b on t.id=b.id where t.parent is not null
      union select e.task from consultations c join ancestry b on c.continuation=b.id join events e on e.id=c.request
    ) select a.*,t.thread from ancestry b join first_assignments a on a.task=b.id join tasks t on t.id=a.task limit 1`,
    task,
  )[0]
}

export function assignmentBrief(
  p: Pack,
  member: string,
  task: string,
  thread: string,
) {
  const build = p.rows(`select t.input from tasks t join issue_batch_items item on item.worker=t.id
    join tasks batch on batch.id=item.batch join roots root on root.id=batch.root
    where t.id=? and t.owner=? and t.thread=? and t.state='running' and item.closed_at is null
      and batch.state='waiting_for_teammate' and root.cancelled=0`,task,member,thread)[0]
  if (build) {
    const recovery = p.rows(`select json_extract(body,'$.text') text from events where task=?
      and author='system' and kind='text' and json_extract(body,'$.builderDraftRecovery')=1
      order by rowid desc limit 1`,task)[0]?.text
    return recovery ? build.input+'\n\n'+recovery : build.input as string
  }
  const row = taskAssignment(p, task)
  if (!row || row.member !== member || row.thread !== thread) return
  const b = JSON.parse(row.brief)
  return [
    b.goal,
    ...b.questions.flatMap((q: string, i: number) =>
      b.answers[i] ? [q, b.answers[i]] : [],
    ),
    'Evidence references',
    ...b.evidence,
  ].join('\n\n')
}
