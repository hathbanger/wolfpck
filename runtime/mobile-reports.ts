import { readOwnerReportPage } from './owner-report-page.ts'
import { effectiveAccess } from './page-access.ts'
import { packPageAccess, pageLinks } from './pages.ts'
import { planExecution } from './plan-execution.ts'
import { pageBody } from './page-schema.ts'
import { pageRevision } from './page-identity.ts'
import type { Pack } from './store.ts'

type Report = {
  id: string
  kind: 'page' | 'owner' | 'council'
  category?: 'page' | 'plan' | 'report'
  title: string
  pack: string
  packName: string
  author: string
  at: number
  thread?: string
  url?: string
  execution?: ReturnType<typeof planExecution>
  restricted?: boolean
}

// Called only from the admin command. Report contents are fetched when the owner opens one.
export function mobileReports(packs: Iterable<Pack>, library = false): Report[] {
  const reports: Report[] = []
  for (const p of packs) {
    const pack = { pack: p.id, packName: String(p.one('select name from pack').name) }
    const base = packPageAccess(p)
    const category = library
      ? `case
      when json_extract(g.body,'$.plan') is not null then 'plan'
      when exists(select 1 from routine_leadership_deliveries d where d.task=g.task and d.token=g.token)
        or exists(select 1 from owner_report_pages r join events e on e.task=r.task and e.author=g.member
          where r.task=g.task and json_extract(e.body,'$.ownerPage')=r.id
            and instr(coalesce(json_extract(e.body,'$.text'),''),g.token)>0) then 'report'
      else 'page' end`
      : "'page'"
    const candidates = `select g.token,g.title,g.access,g.published,g.rowid ordinal,a.name,${category} category
      from pages g join active_agents a on a.id=g.member
      where g.revoked is null and not expired_task(g.task)
        ${library ? '' : "and json_extract(g.body,'$.plan') is null"} and json_extract(g.body,'$.poll') is null
        and not exists(select 1 from watering_holes h where h.page=g.token)`
    const published = p.rows(
      library
        ? `select * from (select *,row_number() over(partition by category order by published desc,ordinal desc) pos
        from (${candidates})) where pos<=25`
        : `${candidates} order by published desc,ordinal desc limit 25`,
    )
    for (const row of published) {
      let execution: Report['execution']
      if (library && row.category === 'plan') {
        const doc = p.one(
          'select g.body,coalesce(l.member,g.member) lead from pages g left join page_leads l on l.page=g.token where g.token=?',
          row.token,
        )
        const body = pageBody.parse(JSON.parse(doc.body))
        if (body.plan) execution = planExecution(p, row.token, pageRevision(body, doc.lead), body.plan.steps)
      }
      reports.push({
        ...pack,
        ...(execution && { execution }),
        id: row.token,
        kind: 'page',
        ...(library && { category: row.category }),
        title: row.title,
        author: row.name,
        at: row.published,
        url: pageLinks(row.token).url,
        restricted: effectiveAccess(row.access, base).mode === 'signed-in',
      })
    }
    const privatePages =
      p.rows(`select r.id,r.created,t.thread,a.name,e.body from owner_report_pages r join tasks t on t.id=r.task
      join active_agents a on a.id=t.owner join events e on e.id=r.source
      where not exists(select 1 from pages g join events receipt on receipt.task=t.id and receipt.author=t.owner
        where g.task=t.id and g.revoked is null and json_extract(receipt.body,'$.ownerPage')=r.id
          and instr(coalesce(json_extract(receipt.body,'$.text'),''),g.token)>0)
      order by r.created desc,r.rowid desc limit 25`)
    for (const row of privatePages) {
      const allowed = readOwnerReportPage(p, row.id, { thread: row.thread })
      if (!allowed) continue
      const heading = String(allowed.result).match(/^#{1,3}\s+(.+)$/m)?.[1]
      reports.push({
        ...pack,
        id: row.id,
        kind: 'owner',
        title: (heading || JSON.parse(row.body).text || 'Owner report').slice(0, 160),
        author: row.name,
        at: row.created,
        thread: row.thread,
      })
    }
    const councils = p.rows(`select r.id,r.at,s.objective,c.name,c.id thread,coalesce(m.name,c.name) author
      from council_reports r join council_sessions s on s.id=r.session join councils c on c.id=s.council
      join councils series on series.id=coalesce(json_extract(c.config,'$.series'),c.id)
      left join council_members m on m.council=c.id and m.id=r.author
      where json_extract(series.config,'$.archivedAt') is null and r.version=(select max(x.version) from council_reports x where x.session=s.id)
      order by r.at desc,r.rowid desc limit 25`)
    for (const row of councils)
      reports.push({
        ...pack,
        id: row.id,
        kind: 'council',
        at: row.at,
        title: row.objective || row.name,
        author: row.author,
        thread: row.thread,
      })
  }
  const latest = reports.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
  if (!library) return latest.slice(0, 25)
  const counts = new Map<string, number>()
  return latest.filter((row) => {
    const category = row.category ?? 'report'
    const count = counts.get(category) ?? 0
    counts.set(category, count + 1)
    return count < 25
  })
}
