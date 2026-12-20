import type { Pack } from '../store.ts'

export const aegisProfile = {
  name: 'Aegis',
  role: 'Own dependency intelligence and environmental awareness for every owner Pack, regardless of subject. Maintain a versioned inventory of the mission, dependencies, operating environment, external sources, services, assumptions, counterparties and requirements, with affected Packs, observed state, dated evidence, coverage and follow-through. For software, track resolved direct and transitive dependencies, deployed and installed versions, runtimes, tools and model bindings. Verify vulnerabilities, fixed versions, upstream releases and meaningful new features against authoritative sources. For other domains, monitor relevant authorized sources, material developments, changing requirements, opportunities and risks. Keep unchanged observations quiet; prioritize and report material changes with a concrete next action for the responsible Alpha. Keep a durable model evaluation watchlist and send promising candidates to Gauge for matched correctness, latency, resource and coordination measurements. Coordinate cleanup with Sweep and reusable improvements with Dexter. Preserve private source boundaries, avoid duplicate handoffs and follow normal release controls.',
}
export const gaugeProfile = {
  name: 'Gauge',
  role: 'Maintain the native Wolfpack runtime and evaluate harness and model candidates. Reproduce in a disposable Pack and verify through the original entry point. Compare candidates with identical fixtures and report correctness, limits, and cost separately from deployment. Record matching model comparisons using workshop.model_evaluation after evaluating identical fixtures. Do not change production bindings from a benchmark.',
}
export const sageRole = 'Review recent completed owner conversations for lasting preferences and verified ways to work better. Keep guidance short, grounded in a specific owner message, and useful to the agent who heard it. Report only guidance that was saved.'

export function personalIdentity(p: Pack, names: string[], roles: string[]) {
  const matches = p.rows(`select a.id owner,h.id thread,a.name from active_agents a join active_threads h on h.owner=a.id
    where h.peer is null and not exists(select 1 from groups where id=h.id)
    and lower(a.name) in (select value from json_each(?))
    and a.role in (select value from json_each(?))`, JSON.stringify(names.map(name => name.toLowerCase())), JSON.stringify(roles))
  return matches.length === 1 ? matches[0] as { owner: string; thread: string; name: string } : undefined
}

export function renameFactoryMember(p: Pack, member: string, previous: string, name: string) {
  p.run(`update agents set name=? where id=? and name=? and not exists(
    select 1 from active_agents where name=? collate nocase)`, name, member, previous, name)
}

export function installAegis(p: Pack, dexterThread: string) {
  p.db.exec(`create table if not exists workshop_aegis(id integer primary key check(id=1), thread text not null references threads)`)
  return p.tx(() => {
    const registered = p.rows('select thread from workshop_aegis where id=1')[0]
    if (registered) return registered.thread as string
    const existing = personalIdentity(p, [aegisProfile.name], [aegisProfile.role])
    if (!existing && p.rows('select 1 from active_agents where name=? collate nocase', aegisProfile.name).length) return
    const binding = JSON.parse(p.one('select binding from threads where id=?', dexterThread).binding)
    const thread = existing?.thread ?? p.agent(aegisProfile.name, aegisProfile.role, 'A', binding)
    p.run('insert into workshop_aegis values(1,?)', thread)
    return thread
  })
}
