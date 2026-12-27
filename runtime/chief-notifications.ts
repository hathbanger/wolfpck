import { chiefChat } from './command-center.ts'
import type { Pack } from './store.ts'

export type ChiefNotice = { pack: string; thread: string; event: string; howl?: { title: string; body: string } }

// Deliberately separate from Pack previews, decisions and remote connector replies.
export function chiefNotifications() {
  const cursors = new WeakMap<Pack, number>()
  const tail = (p: Pack) => Number(p.one('select coalesce(max(rowid),0) n from events').n)
  return {
    watch(p: Pack) {
      if (!cursors.has(p)) cursors.set(p, tail(p))
    },
    collect(p: Pack): ChiefNotice[] {
      const after = cursors.get(p), end = tail(p)
      if (after === undefined || after === end) return []
      const chief = chiefChat(p)
      const howl = chief && p.rows("select 1 from sqlite_master where name='howl_actions'").length
      const rows = chief ? p.rows(`select e.id from events e
        join chief_requests request on request.task=e.task
        left join chief_review_turns review on review.task=e.task
        join conversation_work w on w.task=coalesce(review.lead,e.task) and w.thread=e.thread
        join events origin on origin.id=w.origin and origin.thread=e.thread
        where e.rowid>? and e.rowid<=? and e.thread=? and e.author=? and e.kind='text'
          and origin.author='owner' and json_extract(origin.body,'$.chiefConnector') is null
          and json_extract(e.body,'$.defaultView')='full' and json_type(e.body,'$.segment')='text'
          and nullif(trim(json_extract(e.body,'$.text')),'') is not null
          and not exists(select 1 from chief_followups f where f.review=e.task)
          ${howl ? 'and not exists(select 1 from howl_actions pressed where pressed.task=w.task)' : ''}
          and not exists(select 1 from hidden_messages h where h.event=e.id)
        order by e.rowid`,after,end,chief.thread,chief.member) : []
      cursors.set(p,end)
      return chief ? rows.map(row=>({pack:p.id,thread:chief.thread,event:row.id})) : []
    },
  }
}
