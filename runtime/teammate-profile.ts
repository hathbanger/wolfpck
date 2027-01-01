// Pack-local public descriptions and evidence of completed, shared work.
import { z } from 'zod'
import type { Pack } from './store.ts'
import { scrub, type Principal } from './toolkit/contracts.ts'
import { recordAccess } from './toolkit/access.ts'
import { listedSource, rememberSources } from './source-context.ts'
import { noteInstructed } from './taught-stops.ts'

const profileText = z
  .string()
  .trim()
  .max(360)
  .refine((s) => scrub(s) === s, 'Keep credentials in the Secure Vault.')
export const profileMigration = `
  create table if not exists teammate_profiles(member text primary key references agents, specialties text not null, ownership text not null);
  insert or ignore into teammate_profiles(member,specialties,ownership)
    select a.id,substr(json_extract(s.value,'$.title'),1,360),substr(json_extract(s.value,'$.role'),1,360)
    from team_audit b,json_each(b.report,'$.team') s join team_recruits r on r.specialty=json_extract(s.value,'$.id')
    join agents a on a.id=r.member where a.role=json_extract(s.value,'$.title')||'. '||json_extract(s.value,'$.role');
  create trigger if not exists teammate_example_revised after update of head on kit_memory when new.head != old.head begin
    insert into kit_epoch(member,resource,epoch)
      select distinct member,resource,1 from kit_exposure where resource='directory-memory/'||new.id
      on conflict(member,resource) do update set epoch=epoch+1;
  end;
  pragma user_version=33;`
export function saveTeammateProfile(
  p: Pack,
  member: string,
  specialties: unknown,
  ownership: unknown,
  details: { description?: unknown; dayToDay?: unknown } = {},
) {
  p.one('select id from active_agents where id=?', member)
  const current = p.rows('select * from teammate_profiles where member=?', member)[0]
  const next = {
    specialties: profileText.parse(specialties ?? current?.specialties ?? ''),
    ownership: profileText.parse(ownership ?? current?.ownership ?? ''),
    description: profileText.parse(details.description ?? current?.description ?? ''),
    dayToDay: profileText.parse(details.dayToDay ?? current?.dayToDay ?? ''),
  }
  if (Object.entries(next).some(([field, text]) => text !== (current?.[field] ?? ''))) noteInstructed(p, member)
  p.run(
    `insert into teammate_profiles(member,specialties,ownership,description,dayToDay) values(?,?,?,?,?)
     on conflict(member) do update set specialties=excluded.specialties,ownership=excluded.ownership,
       description=excluded.description,dayToDay=excluded.dayToDay`,
    member,
    next.specialties,
    next.ownership,
    next.description,
    next.dayToDay,
  )
}

const change = (value: z.ZodType<string>) => z.strictObject({ base: z.string().max(4000), value }).optional()
export const profileChanges = z.strictObject({
  name: change(z.string().trim().min(1).max(60)),
  role: change(z.string().trim().min(1).max(4000)),
  description: change(profileText),
  specialties: change(profileText),
  ownership: change(profileText),
  dayToDay: change(profileText),
})
const detailFields = ['description', 'specialties', 'ownership', 'dayToDay'] as const
const profileFields = ['name', 'role', ...detailFields] as const
type EditableProfile = Record<typeof profileFields[number], string>

export function readAgentProfile(p: Pack, member: string) {
  const { avatar, ...profile } = p.one(`select a.name,a.role,a.avatar,
    coalesce(x.description,'') description,coalesce(x.specialties,'') specialties,
    coalesce(x.ownership,'') ownership,coalesce(x.dayToDay,'') dayToDay
    from active_agents a left join teammate_profiles x on x.member=a.id where a.id=?`, member) as EditableProfile & { avatar: string }
  return { avatar, profile }
}

// Runs inside the command transaction so a desktop save cannot land between comparison and write.
export function patchAgentProfile(p: Pack, member: string, input: unknown) {
  const changes = profileChanges.parse(input)
  const fields = profileFields.filter(field => changes[field] !== undefined)
  if (!fields.length) throw Error('Choose a profile change.')
  const { avatar, profile } = readAgentProfile(p, member)
  const conflicts = fields.filter(field => {
    const edit = changes[field]!
    // A client that lost the success response may submit exactly the same change again.
    return profile[field] !== edit.base && profile[field] !== edit.value
  })
  if (conflicts.length) return { profile, conflicts }

  const updated = { ...profile }
  for (const field of fields) updated[field] = changes[field]!.value
  const renamed = updated.name !== profile.name
  if (renamed) p.checkAgentName(updated.name, member)
  if (renamed || updated.role !== profile.role) {
    const nextAvatar = renamed && avatar === profile.name[0]?.toUpperCase() ? updated.name[0].toUpperCase() : avatar
    p.run('update agents set name=?,role=?,avatar=? where id=?', updated.name, updated.role, nextAvatar, member)
  }
  const details = detailFields.some(field => updated[field] !== profile[field])
  if (details) saveTeammateProfile(p, member, updated.specialties, updated.ownership, updated)
  return { profile: updated, conflicts }
}

export type WorkExample = {
  kind: 'memory' | 'note'
  id: string
  version: string
  title: string
  thread: string
  task: string
  member: string
  event: string | null
}
export function workExamples(
  p: Pack,
  viewer: string,
  members: string[],
): WorkExample[] {
  if (
    !members.length ||
    !p.rows('select id from active_agents where id=?', viewer).length
  )
    return []
  // Only live published revisions with a successful operation and a finished
  // task qualify. Never use the owner's assignment or the agent's chat reply as a label.
  return p.rows(
    `
    with eligible as (select value as member from json_each(?)),
    examples as (
      select 'memory' kind,m.id,cast(v.version as text) version,v.title,v.at,t.thread,t.id task,t.owner member
        from kit_memory m join kit_versions v on v.memory=m.id and v.version=m.head
        join kit_activity x on x.id=v.origin and x.actor='agent' and x.outcome='ok' and x.member=v.editor
        join segments s on s.id=x.run join tasks t on t.id=s.task and t.owner=x.member
        where m.visibility='shared' and v.state='active' and t.state='completed' and t.owner in eligible
        and not exists(select 1 from kit_disabled where tool='memory.search')
        and not exists(select 1 from kit_denials where member=? and (resource in ('memory.search','memory/'||m.id) or resource in (select id from kit_sources where kind='memory')))
      union all
      select 'note',d.id,d.head,d.name,v.at,t.thread,t.id,t.owner
        from knowledge_docs d join knowledge_versions v on v.id=d.head
        join operations o on o.id=v.source and o.state='completed' join tasks t on t.id=o.task
        where d.active=1 and t.state='completed' and t.owner in eligible
        and exists(select 1 from kit_sources where id='vault')
        and not exists(select 1 from kit_disabled where tool='knowledge.search')
        and not exists(select 1 from kit_denials where member=? and resource in ('vault','knowledge.search'))
    ), ranked as (
      select *,row_number() over(partition by member order by at desc, kind,id) priority from examples where thread in (select id from active_threads)
    )
    select kind,id,version,title,thread,task,member,
      (select e.id from events e where e.thread=ranked.thread and e.task=ranked.task and not exists(select 1 from hidden_messages h where h.event=e.id) order by e.rowid desc limit 1) event
    from ranked where priority<=3 order by member,priority`,
    JSON.stringify(members),
    viewer,
    viewer,
  ) as WorkExample[]
}

const rosterQuery = `select a.id,a.name,substr(a.role,1,600) role,coalesce(s.specialties,'') specialties,coalesce(s.ownership,'') ownership
    from roster_agents a left join teammate_profiles s on s.member=a.id`
export function publicRoster(p: Pack, exclude?: string) {
  return p.rows(
    rosterQuery + ' where a.id!=? order by a.name,a.id',
    exclude ?? '',
  )
}
export function teammateDirectory(p: Pack, viewer: string) {
  const members = p.rows(
    rosterQuery +
      `
    where a.id!=? and not exists(select 1 from kit_disabled where tool='team.consult')
    and not exists(select 1 from kit_denials where resource='team.consult' and member in (?,a.id)) order by a.name,a.id`,
    viewer,
    viewer,
  )
  const examples = workExamples(
    p,
    viewer,
    members.map((m) => m.id),
  )
  return members.map(({ id, name, role, specialties, ownership }) => ({
    id: String(id),
    name: String(name),
    role: String(role),
    specialties: String(specialties),
    ownership: String(ownership),
    examples: examples.filter((e) => e.member === id),
  }))
}
export const cardRoleLimit = 280
function cardRole(role: string) {
  if (role.length <= cardRoleLimit) return role
  const cut = role.slice(0, cardRoleLimit)
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.\n'))
  return sentence > 120 ? cut.slice(0, sentence + 1) : cut.slice(0, cut.lastIndexOf(' ')) + '…'
}
export function publicCard(
  member: ReturnType<typeof teammateDirectory>[number],
) {
  return {
    id: member.id,
    name: member.name,
    role: cardRole(member.role),
    ...(member.specialties && { askMeAbout: member.specialties }),
    ...(member.ownership && { owns: member.ownership }),
    ...(member.examples.length && {
      completedWork: member.examples.map((e) => ({
        kind: e.kind,
        title: scrub(e.title).slice(0, 140),
      })),
    }),
  }
}
export function recordDirectorySources(
  p: Pack,
  principal: Principal,
  members: ReturnType<typeof teammateDirectory>,
) {
  const examples = members.flatMap((m) => m.examples)
  const resources = new Set<string>()
  if (examples.some((e) => e.kind === 'memory'))
    for (const source of p.rows(
      "select id from kit_sources where kind='memory'",
    ))
      resources.add(source.id)
  // Only titles are shown, so editing the text of a note or a document does not make this list out of date.
  for (const example of examples) {
    if (example.kind === 'memory') {
      resources.add('memory.search')
      resources.add('memory/' + example.id)
      resources.add('teammate-list/' + example.id)
    } else {
      resources.add('knowledge.search')
      resources.add('vault')
      rememberSources(p, principal.run, [listedSource(example.id, example.title)])
    }
  }
  recordAccess(p, principal, resources)
  if (
    resources.size &&
    p.rows(
      'select 1 from kit_denials where resource in (select value from json_each(?)) limit 1',
      JSON.stringify([...resources]),
    ).length
  )
    p.run(
      "update segments set manifest=json_set(manifest,'$.privatePeerReply',1) where id=?",
      principal.run,
    )
}
