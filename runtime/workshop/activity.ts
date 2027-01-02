import { memoryControls } from './memory-reviews.ts'
import { canaryShapes } from './skill-canary.ts'
import { packageInfo } from './skills.ts'
import { operationalActivity } from './operational-feed.ts'
import type { Row } from '../toolkit/contracts.ts'
import type { Pack } from '../store.ts'
import { workshopIdentity, workshopPack } from './workspace.ts'

const usageCache = new WeakMap<Pack, { key: string; value: Row[] }>()
function databaseVersion(w: Pack) {
  const { n } = w.db.prepare('select total_changes() n').get() as { n: number }
  const { data_version } = w.db.prepare('pragma data_version').get() as { data_version: number }
  return `${n}:${data_version}`
}
export function usageEvidence(w: Pack) {
  const key = databaseVersion(w), hit = usageCache.get(w)
  if (hit?.key === key) return hit.value
  const value = readUsageEvidence(w)
  usageCache.set(w, { key: databaseVersion(w), value })
  return value
}
const usagePage = 10, usageTotals = 80
/** Totals by maintained skill, or by version for one skill, with one page of the newest uses. */
export function usageReport(w: Pack, name?: string, offset = 0) {
  const dexter = workshopIdentity(w)!.dexter
  const totals = w.rows(
    `select u.name,${name ? 'u.scope,u.owner,u.version' : 'count(distinct u.version) versions'},count(*) uses,sum(u.outcome='applied') applied,
    sum(u.outcome is null) unreported,count(distinct u.agent) agents,max(u.at) lastAt
    from skill_uses u join skill_versions v using(scope,owner,name,version)
    where v.author in (?,'Wolfpack') and (? is null or u.name=?)
    group by ${name ? 'u.scope,u.owner,u.version' : 'u.name'} order by lastAt desc`,
    dexter, name ?? null, name ?? null,
  )
  const total = totals.reduce((sum, row) => sum + Number(row.uses), 0)
  const next = offset + usagePage
  return { totals: totals.slice(0, usageTotals), ...(totals.length > usageTotals ? { olderSkills: totals.length - usageTotals } : {}), records: readUsageEvidence(w, { name, offset, limit: usagePage }), ...(next < total ? { nextOffset: next } : {}) }
}
function readUsageEvidence(w: Pack, page: { name?: string; offset?: number; limit?: number } = {}): Row[] {
  const dexter = workshopIdentity(w)!.dexter
  const uses = w.rows(
    `select u.id,u.scope,u.owner,u.name,u.version,u.at,u.outcome,u.detail,u.task,u.pack,u.agent,u.session
    from skill_uses u join skill_versions v using(scope,owner,name,version)
    where v.author in (?,'Wolfpack') and (? is null or u.name=?) order by u.at desc,u.id limit ? offset ?`,
    dexter, page.name ?? null, page.name ?? null, page.limit ?? -1, page.offset ?? 0,
  )
  return uses.map((u) => {
    const feedback = w.rows(
      'select detail,at from improvement_feedback where invocation=? order by id',
      u.id,
    )
    const after = w.rows(
      'select snapshot from improvement_reviews where pack=? and source=? order by created desc limit 1',
      u.pack,
      u.task,
    )[0]
    const current = after && JSON.parse(after.snapshot)
    const request = current?.messages.find(
      (m: { author: string }) => m.author === 'owner',
    )?.text
    // Compare only owner-shared runs of the same assignment by the same member before activation.
    const baseline =
      request &&
      w.rows(
        `select snapshot from improvement_reviews where pack=? and member=? and source!=?
      and json_extract(snapshot,'$.messages[0].text')=? and json_extract(snapshot,'$.messages[0].at') <
        (select created from skill_versions where scope=? and owner=? and name=? and version=?)
      order by json_extract(snapshot,'$.messages[0].at') desc limit 1`,
        u.pack,
        u.agent,
        u.task,
        request,
        u.scope,
        u.owner,
        u.name,
        u.version,
      )[0]
    return {
      id: u.id,
      name: u.name,
      agentId: u.agent,
      sessionId: u.session,
      sourceTask: u.task,
      ...(current && {
        agentName: current.agentName,
        packName: current.packName,
        metrics: current.metrics,
      }),
      scope: u.scope,
      owner: u.owner,
      version: u.version,
      at: u.at,
      outcome: u.outcome,
      detail: u.detail,
      feedback,
      ...(baseline && current
        ? {
            comparison: {
              before: JSON.parse(baseline.snapshot).metrics,
              after: current.metrics,
            },
          }
        : {}),
    }
  })
}
// Count only recorded recommendations from authorized review snapshots, never a reconstructed catalog.
export function guidanceAdoption(w: Pack) {
  return w.rows(`with opportunities as (select distinct r.pack,r.member,r.source,
    s.value->>'scope' scope,s.value->>'owner' owner,s.value->>'name' name,s.value->>'version' version
    from improvement_reviews r,json_each(r.snapshot,'$.recorded') run,json_each(run.value,'$.skills') s where run.value->>'ranked'=1)
    select o.scope,o.owner,o.name,o.version,count(*) opportunities,sum(exists(select 1 from skill_uses u
    where u.pack=o.pack and u.agent=o.member and u.task=o.source and u.scope=o.scope and u.owner=o.owner and u.name=o.name and u.version=o.version)) loaded
    from opportunities o group by o.scope,o.owner,o.name,o.version`)
}
export function improvementsState(w: Pack) {
  const proposals = w
    .rows(
      `select p.*,r.source,r.pack,json_extract(r.snapshot,'$.agentName') agent,json_extract(r.snapshot,'$.packName') packName,
      j.task as canaryTask,t.state as canaryState,result.destination_event as canaryReceipt
    from improvement_proposals p join improvement_reviews r on r.id=p.review
    left join skill_canary_jobs j on j.proposal=p.id left join tasks t on t.id=j.task
    left join workshop_evaluation_receipts result on result.task=j.task
    order by p.created desc`,
    )
    .map((p): Row => ({
      ...p,
      ...(canaryShapes(p.name) && {canary:{fixtures:canaryShapes(p.name),candidate:packageInfo(JSON.parse(p.package)).ref,baseline:w.rows('select v.ref from skill_heads h join skill_versions v using(scope,owner,name,version) where h.scope=? and h.owner=? and h.name=? and h.generation=?',p.scope,p.owner,p.name,p.base)[0]?.ref ?? null}}),
      package: JSON.parse(p.package),
      evidence: JSON.parse(p.evidence),
    }))
  const reviews = w
    .rows(
      `select r.*,case when e.state='verifying' then (select b.reason from dexter_replay_blockers b where b.incident=e.incident) end replayBlocker,e.state engineeringState,et.state engineeringTaskState,engineer.name engineer,i.resolved incidentResolved,(select json_extract(l.detail,'$.reason') from improvement_log l where l.kind in ('no-change','engineering-requested') and l.subject=r.id order by l.id desc limit 1) diagnosis,t.state taskState,j.task is not null automatic from improvement_reviews r join tasks t on t.id=r.task left join dexter_watch_incidents i on i.review=r.id left join dexter_engineering e on e.incident=i.id left join tasks et on et.id=e.task left join agents engineer on engineer.id=et.owner left join dexter_jobs j on j.task=t.id order by r.created desc`,
    )
    .map((r): Row => ({ ...r,
      ...(r.engineeringState==='verifying' && !workshopPack(w,r.pack) &&
        {replayBlocker:'The original source Pack is unavailable. Restore its exact identity or record a supported supersession.'}),
      snapshot: JSON.parse(r.snapshot) }))
  const skills = w
    .rows(
      'select h.*,v.description,v.author,v.ref from skill_heads h join skill_versions v using(scope,owner,name,version) order by name,scope',
    )
    .map((k) => ({
      ...k,
      versions: w.rows(
        'select version,created,author from skill_versions where name=? and scope=? and owner=? order by version desc',
        k.name,
        k.scope,
        k.owner,
      ),
    }))
  const activity = w
    .rows('select * from improvement_log order by id desc limit 250')
    .map((r): Row => {
      if (['no-change','engineering-requested','engineering-expired','review-expired'].includes(r.kind))
        return { ...r, detail: JSON.parse(r.detail).reason }
      if (r.kind === 'janitor-sweep') {
        const d = JSON.parse(r.detail)
        return { ...r, detail: d.summary ?? `${d.reviews} reviews and ${d.replays} source verifications older than ${d.olderThanDays} days` }
      }
      if (r.kind === 'active' || r.kind === 'disabled')
        return { ...r, detail: r.subject + ' · ' + r.detail }
      return r
    })
  return {
    news: w.rows(`select e.id,coalesce(json_extract(e.body,'$.releaseDetail'),json_extract(e.body,'$.text')) text,json_extract(e.body,'$.skillRelease') title,
      json_extract(e.body,'$.auditorUpdate') audit,r.event is not null reviewed,
      scout.scenario,draft.source scoutSource,scout.expected,scout.result,scout.passed,demo.state demoState,
      memory.task is not null memoryUpdate,
      exists(select 1 from workshop_memory_versions v where v.task=memory.task and v.dismissed=0 and not exists(select 1 from workshop_feedback_cases c where c.version=v.id and not c.legacy)) canUndoMemory
      from workshop_inbox_updates n join events e on e.id=n.event
      left join workshop_memory_news memory on memory.event=e.id
      left join dexter_skill_scout_news scout on scout.event=e.id
      left join dexter_skill_scout_drafts draft using(name,version)
      left join tasks demo on demo.id=scout.task
      left join inbox_reviewed r on r.event=e.id where not exists(select 1 from hidden_messages h where h.event=e.id)
      order by reviewed,e.rowid desc limit 40`).map(n => n.memoryUpdate ? { ...n, versions:memoryControls(w,n.id) } : n),
    blockedMemory: w.rows(`select j.task,t.state,j.retries,case when exists(
      select 1 from operations o where o.task=j.task and o.state='unknown') then 'reconciliation' else 'exhausted' end reason from workshop_memory_jobs j join tasks t on t.id=j.task
      join dexter_sources d on d.pack=j.pack join roots r on r.id=t.root where t.state in ('blocked','interrupted')
      and r.cancelled=0 and (j.retries>=2 or exists(select 1 from operations o where o.task=j.task and o.state='unknown')) order by j.rowid desc limit 50`),
    proposals,
    reviews,
    skills,
    operations: operationalActivity(w),
    guidance: guidanceAdoption(w),
    usage: usageEvidence(w),
    activity,
  }
}
