import type { Pack } from '../store.ts'
import { scrub } from '../credential-redaction.ts'

/** Only recurring chat schedules have these tick receipts. PR and work watches have separate evidence. */
export function routineResults(packs: Iterable<Pack>, from: number, now: number) {
  return [...packs].flatMap((p) =>
    p
      .rows(
        `select r.id, a.name wolf, p.name pack, substr(r.instruction,1,320) instruction, den.den,
      coalesce(c.every_minutes,r.every_minutes) minutes, r.next_at next,
      (p.paused or c.paused_next is not null) paused,
      (r.stopped or (r.next_at is null and c.paused_next is null)) ended,
      count(t.id) ticks,
      count(*) filter(where t.state not in ('completed','blocked','interrupted','cancelled','failed')) unfinished,
      min(case when job.state not in ('completed','blocked','interrupted','cancelled','failed')
        then coalesce(d.scheduled_at,job.started,r.first_at) end) pending_since,
      count(*) filter(where t.state='completed') completed,
      count(*) filter(where t.state in ('blocked','interrupted','cancelled','failed')) blocked,
      count(*) filter(where t.state='completed' and reply.id is not null) replies,
      count(*) filter(where t.state='completed' and b.task is not null) briefs,
      count(*) filter(where t.state='completed' and b.changed=0) unchanged,
      count(*) filter(where t.state='completed' and (reply.id is not null or b.task is not null)) reported,
      count(*) filter(where t.id is not null and exists(
        select 1 from segments s join kit_activity k on k.run=s.id
          where s.task=t.id and k.member=r.member and k.outcome='ok')) reads
    from chat_routines r join active_threads th on th.id=r.thread and th.owner=r.member
      join roster_agents a on a.id=r.member cross join pack p
      left join chat_routine_controls c on c.routine=r.id
      left join den_routines den on den.routine=r.id
      left join chat_routine_ticks x on x.routine=r.id
      left join chat_routine_tick_schedule d on d.task=x.task
      left join tasks job on job.id=x.task
      left join tasks t on t.id=x.task and coalesce(d.scheduled_at,t.started,r.first_at) between ? and ?
      left join work_brief_runs b on b.task=t.id
      left join events reply on reply.id=(select e.id from events e
        where e.task=t.id and e.kind='text' and e.thread=r.thread and e.author=r.member
          and length(trim(json_extract(e.body,'$.text')))>0
          and not exists(select 1 from hidden_messages h where h.event=e.id) limit 1)
    where (r.occurrences is null or r.occurrences>1)
      and not exists(select 1 from work_watches v where v.routine=r.id)
    group by r.id having not ended or count(t.id)>0 or pending_since is not null
    order by wolf,r.first_at`,
        from,
        now,
      )
      .map((r) => {
        const instruction = String(r.instruction)
        const body = r.den ? instruction.slice(instruction.indexOf('\n') + 1) : instruction
        const lead = scrub(body.split(/\r?\n|(?<=[.!?])\s/)[0]).trim()
        const title = lead.length > 80 ? lead.slice(0, 79).trimEnd() + '…' : lead || 'Scheduled work'
        return {
          id: String(r.id),
          packId: p.id,
          wolf: String(r.wolf),
          pack: String(r.pack),
          title,
          minutes: Number(r.minutes),
          next: r.ended || r.paused || r.next == null ? null : Number(r.next),
          paused: !r.ended && !!r.paused,
          ended: !!r.ended,
          unfinished: Number(r.unfinished),
          stalled: r.pending_since != null && now - Number(r.pending_since) >= Number(r.minutes) * 60000,
          ticks: Number(r.ticks),
          completed: Number(r.completed),
          replies: Number(r.replies),
          briefs: Number(r.briefs),
          unchanged: Number(r.unchanged),
          reported: Number(r.reported),
          reads: Number(r.reads),
          blocked: Number(r.blocked),
        }
      }),
  )
}
