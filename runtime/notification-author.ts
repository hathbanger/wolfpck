import type { Pack } from './store.ts'

// Only the exact visible event can supply the native sender; never use its
// thread owner, task assignee, title or a custom avatar URL as a fallback.
export function notificationAuthor(p: Pack, thread: string, event: string) {
  return p.rows(`select a.id member,a.portrait_index,a.color,a.pattern,a.glasses
    from events e join active_agents a on a.id=e.author
    join app_threads h on h.id=e.thread and h.peer is null
    where e.id=? and e.thread=?
      and not exists(select 1 from hidden_messages x where x.event=e.id)
      and not expired_task(e.task)
      and not context_expired(json_extract(e.body,'$.segment'))`,event,thread)[0]
}
