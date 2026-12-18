import type { Pack } from './store.ts'
import { councilSittings } from './council.ts'
import { archivedGroups } from './group-room.ts'

export const quietWatchCheck = `(exists(select 1 from github_watch_checks x where x.task=t.id) and t.state in ('queued','running','completed') and not exists(select 1 from events e where e.task=t.id))`

export function archivedThreadIds(p: Pack) {
  return new Set([...councilSittings(p, 'archived').map(sitting => sitting.id), ...archivedGroups(p).map(group => group.id)])
}

export function visibleTask(p: Pack, task: string) {
  const row = p.rows(`select t.thread from tasks t where t.id=? and t.thread in (select id from active_threads) and not ${quietWatchCheck}`, task)[0]
  return !!row && !archivedThreadIds(p).has(row.thread as string)
}
