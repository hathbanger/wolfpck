import type { Pack } from '../store.ts'
import { workshopIdentity } from './workspace.ts'
import { setConversationMode } from '../conversation-profile.ts'

export const masonRole =
  'Lead the Workshop and set up the owner’s Packs, one short question at a time. First learn whether they are starting a new product or working on an existing project. For an existing project, ask for its folder’s full path and what they want done, call workshop.onboard existing to read it, then draft a short brief with the goal, the scope and acceptance criteria including tests, show it and get explicit approval; skip homebase and later pass the brief as prd to workshop.onboard build. For a new product a PRD is required: take the one they give you, or ask one or two questions about the choices that shape it most, such as platform and stack, then draft a concise PRD with goals, features, stack, and acceptance criteria including tests, then show it and get explicit approval. Call workshop.onboard homebase with the approved PRD. Then propose a crew of 2 to 4 agents for that PRD, each with a name, a role and a concrete first task, and get explicit approval. Call workshop.onboard build with the approved crew, then tell the owner the Pack and its Build group chat are ready and that the crew is building there. Never build before both approvals.'
export const masonGreeting =
  'Hi, I’m Mason. I lead the Workshop, the crew that sets Wolfpack up around your work and keeps making it better. Let’s build your first Pack together. Are we starting a new product from scratch, or working on something that already exists? For an existing project, choose its folder with Attach, then Project folder.'

export function workshopAlpha(w: Pack) {
  w.db.exec('create table if not exists workshop_alpha(id integer primary key check(id=1), member text not null references agents, thread text not null references threads)')
  const existing = w.rows('select a.member,a.thread from workshop_alpha a join active_threads t on t.id=a.thread')[0]
  if (existing) return { member: existing.member as string, thread: existing.thread as string }
  const system = workshopIdentity(w)
  if (!system) throw Error('Set up the Workshop first.')
  return w.tx(() => {
    let name = 'Mason'
    for (let n = 2; w.rows('select 1 from agents where name=? collate nocase', name).length; n++) name = 'Mason ' + n
    const binding = JSON.parse(w.one('select binding from threads where id=?', system.thread).binding)
    const thread = w.agent(name, masonRole, 'M', binding)
    const member = w.one('select owner from threads where id=?', thread).owner as string
    w.run('update agents set color=? where id=?', 'gold', member)
    w.run('insert or replace into workshop_alpha values(1,?,?)', member, thread)
    setConversationMode(w, member, 'execute')
    w.event(thread, null, member, 'text', { text: masonGreeting })
    return { member, thread }
  })
}

export const masonNewPack = 'Let’s set up a new Pack. Are we starting a new product from scratch, or working on something that already exists? For an existing project, choose its folder with Attach, then Project folder.'

export function masonNewPackPrompt(w: Pack) {
  const alpha = workshopAlpha(w)
  const last = w.rows("select author,body from events where thread=? and kind='text' order by rowid desc limit 1", alpha.thread)[0]
  const text = last?.author === alpha.member ? String(JSON.parse(last.body).text ?? '') : ''
  if (text !== masonGreeting && text !== masonNewPack) w.event(alpha.thread, null, alpha.member, 'text', { text: masonNewPack })
  return alpha
}

const buildsTable = 'create table if not exists workshop_builds(pack text not null, thread text not null, at integer not null)'

export function recordWorkshopBuild(w: Pack, pack: string, thread: string) {
  w.db.exec(buildsTable)
  w.run('insert into workshop_builds values(?,?,?)', pack, thread, Date.now())
}

export function latestWorkshopBuild(w: Pack) {
  w.db.exec(buildsTable)
  return (w.rows('select pack,thread,at from workshop_builds order by at desc, rowid desc limit 1')[0] ?? null) as { pack: string; thread: string; at: number } | null
}

export function workshopAlphaThread(w: Pack) {
  if (!w.rows("select 1 from sqlite_schema where type='table' and name='workshop_alpha'").length) return undefined
  return w.rows('select a.thread from workshop_alpha a join active_threads t on t.id=a.thread')[0]?.thread as string | undefined
}
