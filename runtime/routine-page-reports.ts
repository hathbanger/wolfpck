import { createHash } from 'node:crypto'
import { packAlphaContacts } from './command-center-home.ts'
import { chiefChat } from './command-center.ts'
import { commandCenterPack } from './command-center-id.ts'
import { pageBody, pageLinks } from './pages.ts'
import type { Pack } from './store.ts'
import { workshopAlphaThread } from './workshop/alpha.ts'
import { workshopIdentity } from './workshop/workspace.ts'

export function routineLeadershipReports(p: Pack, routine: string, enabled?: boolean) {
  if (p.id === commandCenterPack) throw Error('Choose a project Pack report routine.')
  const valid = p.rows(`select r.id from chat_routines r
    join app_threads h on h.id=r.thread and h.owner=r.member and h.peer is null
    join events e on e.task=r.request_task and e.thread=r.thread and e.author='owner' and e.kind='text'
    where r.id=? and r.stopped=0 and not exists(select 1 from groups g where g.id=h.id)
    and not exists(select 1 from work_watches w where w.routine=r.id)`, routine).length
  if (!valid) throw Error('Choose an active report routine in a personal chat.')
  return p.tx(() => {
    if (enabled !== undefined) {
      const firstSlot = Math.max(1, Number(p.one('select coalesce(max(slot),0) slot from chat_routine_ticks where routine=?',routine).slot))
      p.run(`insert into routine_leadership_reports values(?,?,?)
        on conflict(routine) do update set enabled=excluded.enabled,
        first_slot=case when routine_leadership_reports.enabled=0 and excluded.enabled=1 then excluded.first_slot
          else routine_leadership_reports.first_slot end`,routine,Number(enabled),firstSlot)
    }
    const route = p.rows('select enabled,first_slot firstSlot from routine_leadership_reports where routine=?',routine)[0]
    const receipts = p.rows(`select d.task,d.role,d.pack,d.thread,d.event,d.token
      from routine_leadership_deliveries d join chat_routine_ticks t on t.task=d.task
      where t.routine=? order by t.slot desc,d.role limit 20`,routine)
    return {routine,enabled:!!route?.enabled,firstSlot:route?.firstSlot ?? null,receipts}
  })
}

/** An event ID is stable across a restart between the receiving and sending DB commits. */
function reportEvent(source: string, task: string, role: 'alpha' | 'chief') {
  const hash = createHash('sha256').update(JSON.stringify([source,task,role])).digest('hex')
  return hash.replace(/^(.{8})(.{4})(.{3})(.{3})(.{12}).*$/,'$1-$2-4$3-8$4-$5')
}

export function syncRoutineLeadershipReports(packs: Iterable<Pack>) {
  const projects = [...packs]
  const center = projects.find(pack => pack.id === commandCenterPack)
  const chief = chiefChat(center)
  for (const source of projects) {
    if (source === center || !source.rows('select 1 from routine_leadership_reports where enabled=1 limit 1').length) continue
    const directory = packAlphaContacts(source)
    const alpha = workshopIdentity(source)
      ? directory.contacts.find(contact => contact.thread === workshopAlphaThread(source))
      : directory.alpha
    const destinations = [
      {role:'alpha' as const,pack:source,member:alpha?.member,thread:alpha?.thread},
      {role:'chief' as const,pack:center,member:chief?.member,thread:chief?.thread},
    ]
    for (const target of destinations) {
      if (!target.pack || !target.member || !target.thread) continue
      const destination = target.pack
      const reports = source.rows(`select t.id task, t.owner, a.name sender, page.token,page.body
      from routine_leadership_reports route join chat_routines r on r.id=route.routine
      join chat_routine_ticks x on x.routine=r.id and x.slot>=route.first_slot
      join tasks t on t.id=x.task and t.owner=r.member
      join active_agents a on a.id=t.owner
      join pages page on page.token=coalesce(
        (select d.token from routine_leadership_deliveries d where d.task=t.id limit 1),
        (select g.token from pages g where g.task=t.id and g.member=t.owner
          and g.revoked is null order by g.published desc,g.rowid desc limit 1))
        and page.task=t.id and page.member=t.owner and page.revoked is null
      where route.enabled=1 and r.stopped=0 and (select paused from pack)=0
        and not exists(select 1 from chat_routine_controls c where c.routine=r.id and c.paused_next is not null)
        and not exists(select 1 from routine_leadership_deliveries sent where sent.task=t.id and sent.role=?)
      order by x.slot,t.id limit 10`,target.role)
      for (const report of reports) {
        const event = reportEvent(source.id,report.task,target.role)
        // The receiving event itself is the durable fence. An interrupted cross-Pack write
        // is reconciled on the next pass without publishing or sending another Page.
        const receipt = destination.tx(() => {
          const earlier = destination.rows('select thread,body from events where id=?',event)[0]
          if (earlier) {
            const body = JSON.parse(earlier.body).routinePageReport
            if (body?.sourcePack !== source.id || body?.sourceTask !== report.task || body?.role !== target.role)
              throw Error('The routine report receipt does not match its source.')
            return {thread:earlier.thread,token:body.token}
          }
          if (!destination.rows(`select 1 from app_threads h join active_agents a on a.id=h.owner
            where h.id=? and h.owner=? and h.peer is null
            and not exists(select 1 from groups g where g.id=h.id)`,target.thread,target.member).length) return
          const page = pageBody.parse(JSON.parse(report.body))
          const packName = String(source.one('select name from pack').name)
          const link = pageLinks(report.token).url
          const text = `**${report.sender} · ${packName}**\n\n${page.title}\n\n${page.summary}\n\n[Open report](${link})`
          destination.event(target.thread!,null,destination===source ? report.owner : target.member!,
            'text',{text,routinePageReport:{sourcePack:source.id,sourceTask:report.task,role:target.role,token:report.token}},event)
          return {thread:target.thread,token:report.token}
        })
        if (receipt) source.run('insert or ignore into routine_leadership_deliveries values(?,?,?,?,?,?)',
          report.task,target.role,destination.id,receipt.thread,event,receipt.token)
      }
    }
  }
}
