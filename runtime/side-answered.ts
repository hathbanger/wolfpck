import { typedSide } from './side-origin.ts'
import type { SideSession } from './side-sessions.ts'
import type { Pack } from './store.ts'

const said = `kind='text' and author not in ('owner','system') and json_extract(body,'$.sideMessage') is null`

/**
 * What the owner wrote to a session that it has read, with nothing it wrote back since. Before its first reply that
 * includes the goal the owner typed. `reminded` says whether a step already ended silently over it.
 */
export function owedAnswer(p: Pack, side: SideSession) {
  const last = p.one(`select coalesce(max(rowid),0) at from events where thread=? and ${said}`, side.thread).at
  const asked = p.rows(
    `select rowid,json_extract(body,'$.text') text from events where thread=? and author='owner' and kind='text'
      and rowid>? and rowid<=? and id not in (select event from hidden_messages) order by rowid`,
    side.thread,
    last,
    side.heard,
  )
  const typed = !last && typedSide.test(p.one('select input from tasks where id=?', side.origin).input)
  if (!asked.length && !typed) return
  const words = [...(typed ? [side.goal] : []), ...asked.map(({ text }) => String(text))]
  return {
    words,
    reminded:
      p.rows(
        "select 1 from events where thread=? and rowid>? and json_extract(body,'$.unanswered')=1 limit 1",
        side.thread,
        asked.at(-1)?.rowid ?? 0,
      ).length > 0,
  }
}
