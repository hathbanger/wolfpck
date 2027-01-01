import { shownState } from './answerable.ts'
import type { Pack } from './store.ts'

export type MemberWorkload = {
  id: string
  name: string
  runs: number
  completed: number
  completedRoots: number
  running: number
  queued: number
  waiting: number
  needsInput: number
  paused: number
  needsReview: number
  availability: 'available' | 'working' | 'at_capacity' | 'paused'
}

const assignmentProjection = `with recursive paused_branch(id) as (
    select task from task_pauses union select t.id from tasks t join paused_branch b on t.parent=b.id
  ), builds as (
    select i.worker task,s.builder,i.batch,i.url,i.closed_at from issue_batch_items i join serial_issue_batches s on s.batch=i.batch
    union select i.task,s.builder,i.batch,i.url,item.closed_at from issue_build_attempts i join serial_issue_batches s on s.batch=i.batch
    join issue_batch_items item on item.batch=i.batch and item.url=i.url
  ), ownership as materialized (
    select t.rowid ordinal,t.id task,t.thread,t.root,coalesce((select 'build:' || b.batch || ':' || b.url from builds b where b.task=t.id limit 1),'root:' || t.root) assignment,
      coalesce((select b.builder from builds b where b.task=t.id limit 1),t.owner) member,
      t.state,case when r.cancelled=0 and t.thread in (select id from active_threads) then
        case when ${shownState()}='running' then 5
          when t.state in ('queued','awaiting_delivery') and t.id not in (select id from paused_branch) then 4
          when t.state in ('waiting_for_input','waiting_for_approval','review_pending') then 3
          when t.state in ('waiting_for_teammate','waiting_for_event') then 2
          when t.id in (select id from paused_branch) and t.state in ('queued','awaiting_delivery') then 1
          else 0 end else 0 end urgency,
      r.cancelled=0 and t.thread in (select id from active_threads) active,
      exists(select 1 from builds b where b.task=t.id and b.closed_at is not null) closed
    from tasks t join roots r on r.id=t.root
  ), roots_by_member as (
    select member,assignment,count(*) runs,sum(state='completed') completed,max(urgency) urgency,
      max(ordinal) latest from ownership group by member,assignment
  )`

export function packWorkload(p: Pick<Pack, 'rows'>): MemberWorkload[] {
  const rows = p.rows(`${assignmentProjection}, workload as (
    select a.id,a.name,
      coalesce(sum(work.runs),0) runs,
      coalesce(sum(work.completed),0) completed,
      count(*) filter(where work.urgency=0 and (recent.state='completed' or recent.closed=1)) completedRoots,
      count(*) filter(where work.urgency=5) running,
      count(*) filter(where work.urgency=4) queued,
      count(*) filter(where work.urgency=3) needsInput,
      count(*) filter(where work.urgency=2) waiting,
      count(*) filter(where work.urgency=1) paused,
      count(*) filter(where work.urgency=0 and recent.active=1 and recent.closed=0 and recent.state in ('blocked','interrupted','failed')) needsReview
    from roster_agents a left join roots_by_member work on work.member=a.id
    left join ownership recent on recent.ordinal=work.latest
    group by a.id
  ) select workload.*,(select paused from pack) packPaused from workload order by running desc, queued desc, needsInput desc, waiting desc, name collate nocase,id`)
  return rows.map(({packPaused,...row}) => ({
    ...row,
    availability: packPaused ? 'paused' : row.queued ? 'at_capacity' : row.running ? 'working' : 'available',
  })) as MemberWorkload[]
}

export function packWorkloadReviews(p: Pick<Pack, 'rows'>) {
  return p.rows(`${assignmentProjection}
    select work.assignment || ':' || work.member subject,a.name, recent.task,recent.thread,recent.root,recent.state
    from roots_by_member work join roster_agents a on a.id=work.member
    join ownership recent on recent.ordinal=work.latest
    where work.urgency=0 and recent.active=1 and recent.closed=0 and recent.state in ('blocked','interrupted','failed')`)
}
