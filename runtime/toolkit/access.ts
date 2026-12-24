import type { Pack } from '../store.ts'
import {toolAudience, type Principal, type Row} from './contracts.ts'
import {nestedSourceMounts, sourcePathResources} from './sources.ts'

export function toolGrantDenial(p: Pack, tool: string, members: readonly string[]) {
  return p.rows(`select 'pack_disabled' reason from kit_disabled where tool=?
    union all select 'member_denied' reason from kit_denials
    where resource=? and member in(select value from json_each(?)) limit 1`,
    tool,tool,JSON.stringify(members))[0]?.reason as 'pack_disabled'|'member_denied'|undefined
}

// Keep authorization lineage separate from Markdown citations. Derived responses
// remain in the transcript even when they become ineligible for a new prompt.
export function recordAccess(p: Pack, c: Principal, resources: Set<string>) {
  if (c.actor !== 'agent') return
  for (const resource of resources)
    for (const member of toolAudience(c,resource))
      p.run(
        'insert or ignore into kit_exposure values(?,?,?,coalesce((select epoch from kit_epoch where member=? and resource=?),0))',
        c.run,
        member,
        resource,
        member,
        resource,
      )
}
export function inheritAccess(
  p: Pack,
  destination: string,
  tasks: string[],
  contexts: string[] = [],
) {
  p.run(
    'insert or ignore into kit_exposure select ?,member,resource,epoch from kit_exposure where context in(select value from json_each(?) union select value from json_each(?) union select id from segments where task in(select value from json_each(?)))',
    destination,
    JSON.stringify(contexts),
    JSON.stringify(tasks),
    JSON.stringify(tasks),
  )
}

// Earlier versions recorded the selected index but omitted overlapping mounts.
// A pinned read can be reconstructed from its receipt, provided the missing
// grant has never changed. Other derived results and inherited exposures may
// have used a nested file without keeping its path. Retire only affected
// context and keep the original transcript visible to the owner.
const legacyIndexedTools = new Set([
  'source.read','knowledge.search','code.inspect','docs.lookup',
  'computer.run','knowledge.guide','knowledge.librarian',
])

function legacyPathDependencies(p: Pack,source: Row,context: string,member:string) {
  const calls = p.rows(`select a.tool,pr.refs from kit_activity a left join kit_provenance pr on pr.invocation=a.id
    where (a.run=? or a.id=?) and a.member=? and a.actor='agent' and a.outcome in ('ok','partial','failed','unknown')`,context,context,member)
  const dependencies = new Set<string>()
  let verified = false
  for (const call of calls) {
    if (!legacyIndexedTools.has(call.tool)) continue
    const refs = call.refs ? JSON.parse(call.refs) as string[] : []
    const paths = refs.flatMap(ref=>{
      const match = /^([^/]+)\/(.+)#([a-f0-9]{64})$/.exec(ref)
      return match && match[1]===source.id ? [match[2]] : []
    })
    if (call.tool==='source.read' || call.tool==='computer.run') {
      if (call.tool==='computer.run' && refs.includes(source.id)) continue
      if (!paths.length) {
        if (!refs.length || refs.includes(source.id)) return null
        continue
      }
      verified = true
      for (const path of paths)
        for (const id of sourcePathResources(p,source,path)) dependencies.add(id)
    } else {
      // The old receipt did not preserve all inputs to ranking, generated
      // summaries, compiler analysis, documentation, or the Librarian.
      if (!refs.length || refs.some(ref=>ref===source.id || ref.startsWith(source.id+'/') ||
        ref.startsWith(source.id+'#')) || call.tool==='knowledge.guide' || call.tool==='knowledge.librarian')
        return null
    }
  }
  return verified ? dependencies : calls.length ? new Set<string>([source.id]) : null
}

export function migrateNestedSourceLineage(p: Pack) {
  const retired = 'legacy-indexed-source-lineage'
  function retire(context:string,member:string) {
    p.run('insert or ignore into kit_epoch values(?,?,1)',member,retired)
    p.run('insert or ignore into kit_exposure values(?,?,?,0)',context,member,retired)
  }
  for (const source of p.rows("select * from kit_sources where kind='disk'")) {
    if (!nestedSourceMounts(p,source).length) continue
    const exposures = p.rows(`select x.context,x.member,t.root,t.thread,
      coalesce((select min(a.at) from kit_activity a where a.run=s.id),
        (select min(e.at) from events e where e.task=t.id),t.started,0) sequence from kit_exposure x
      left join segments s on s.id=x.context left join tasks t on t.id=coalesce(s.task,x.context)
      where x.resource=? group by x.context,x.member order by sequence,t.rowid,s.rowid`,source.id)
    const previous = new Set<string>()
    for (const row of exposures) {
      const keys = [row.root,row.thread].filter(Boolean).map(id=>JSON.stringify([row.member,id]))
      const dependencies = legacyPathDependencies(p,source,row.context,row.member)
      if (!dependencies || keys.some(key=>previous.has(key))) {
        retire(row.context,row.member)
        for (const key of keys) previous.add(key)
        continue
      }
      if (dependencies.size===1) continue
      for (const key of keys) previous.add(key)
      // No history identifies which epoch authorized the old read. Zero
      // is provable only if this member has never changed that grant.
      for (const id of dependencies) {
        if (id===source.id || p.rows('select 1 from kit_exposure where context=? and member=? and resource=?',row.context,row.member,id).length) continue
        if (p.rows(`select 1 from kit_epoch where member=? and resource=? and epoch>0
          union all select 1 from kit_denials where member=? and resource=?
          union all select 1 from kit_sources where id=? and owner is not null limit 1`,
          row.member,id,row.member,id,id).length) {
          retire(row.context,row.member)
          continue
        }
        p.run('insert or ignore into kit_exposure values(?,?,?,0)',row.context,row.member,id)
        if (p.rows('select 1 from kit_denials where resource=? limit 1',id).length)
          p.run("update segments set manifest=json_set(manifest,'$.privatePeerReply',1) where id=?",row.context)
      }
    }
  }
}

/** Switch a tool or source on for one agent, or a tool on for the whole Pack. */
export function openToolAccess(p: Pack, resource: string, member?: string) {
  if (member) p.run('delete from kit_denials where resource=? and member=?',resource,member)
  else p.run('delete from kit_disabled where tool=?',resource)
}
