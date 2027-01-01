import type { Pack } from '../store.ts'

// A change to a shared note can invalidate a model prompt even though the
// owner still has the transcript. Resolve the saved result in its original
// Pack, never copy text to Workshop or restore the agent's prompt.
export function historicalRoutineAvailable(p: Pack, task: string) {
  const contexts = p.rows(`select id from segments where task=? union all select ? id`, task, task)
  let changed = false
  for (const { id } of contexts) {
    const stale = p.rows('select doc,version,name from expired_context where context=?', id)
    if (!stale.length) continue
    const access = p.rows(
      `select x.resource, x.member from kit_exposure x
      join kit_epoch e on e.member=x.member and e.resource=x.resource
      where x.context=? and x.epoch<e.epoch`,
      id,
    )
    // An epoch change for a tool, mount or grant is not an edit to a note.
    if (stale.filter((r) => !r.doc).length !== access.length) return false
    for (const entry of access) {
      const match = /^(?:directory-memory|teammate-list)\/(.+)$/.exec(entry.resource)
      if (!match || !readableNote(p, match[1], entry.member)) return false
      changed = true
    }
    for (const source of stale) {
      if (!source.doc) continue
      if (source.doc.startsWith('memory/')) {
        const memory = source.doc.slice('memory/'.length)
        if (
          !p.rows(
            `select 1 from kit_sources where id=? and kind='memory' and owner is null and location='shared'`,
            source.name,
          ).length ||
          p.rows(`select 1 from segments where id=? and manifest->>'memoryRecallRetired'=1`, id).length
        )
          return false
        const members = p.rows('select distinct member from kit_exposure where context=?', id)
        if (!members.length || members.some((x) => !readableNote(p, memory, x.member))) return false
      } else if (
        !p.rows(
          `select 1 from knowledge_docs where id=? and name=? and active=1 and head<>?`,
          source.doc,
          source.name,
          source.version,
        ).length
      )
        return false
      changed = true
    }
  }
  return changed
}

function readableNote(p: Pack, memory: string, member: string) {
  return !!p.rows(
    `select 1 from kit_memory m
    join kit_versions v on v.memory=m.id and v.version=m.head
    join active_agents a on a.id=?
    where m.id=? and m.visibility='shared' and v.state='active'
    and not exists(select 1 from kit_versions x where x.memory=m.id and x.state<>'active')
    and not exists(select 1 from kit_disabled where tool='memory.search')
    and not exists(select 1 from kit_denials d where d.member=a.id and
      (d.resource in ('memory.search','memory/'||m.id,'teammate-list/'||m.id,'directory-memory/'||m.id)
        or d.resource in (select id from kit_sources where kind='memory')))`,
    member,
    memory,
  ).length
}
