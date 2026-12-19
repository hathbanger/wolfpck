import { createHash } from 'node:crypto'
import { packAlphaContacts } from '../command-center-home.ts'
import { chiefChat } from '../command-center.ts'
import { commandCenterPack } from '../command-center-id.ts'
import type { Pack } from '../store.ts'
import { workshopOf } from './workspace.ts'
import { workshopAlphaThread } from './alpha.ts'

const day = 86_400_000
const week = 7 * day
function weekEnd(now: number) {
  const midnight = now - now % day
  return midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * day
}

function install(w: Pack) {
  w.db.exec(`create table if not exists workshop_impact_routes(pack text primary key, enabled integer not null);
    create table if not exists workshop_impact_reports(pack text not null, period integer not null, text text not null, primary key(pack,period));
    create table if not exists workshop_impact_receipts(pack text not null, period integer not null, role text not null, destination text not null, thread text not null, event text not null, primary key(pack,period,role));`)
}

export function impactReportRoutes(w: Pack) {
  install(w)
  return w.rows(`select route.pack,route.enabled,p.period lastPeriod,
    exists(select 1 from workshop_impact_receipts r where r.pack=route.pack and r.period=p.period and r.role='alpha') alphaDelivered,
    exists(select 1 from workshop_impact_receipts r where r.pack=route.pack and r.period=p.period and r.role='chief') chiefDelivered
    from workshop_impact_routes route join dexter_sources s using(pack) left join workshop_impact_reports p
    on p.pack=route.pack and p.period=(select max(period) from workshop_impact_reports latest where latest.pack=route.pack)`)
}

export function setImpactReport(w: Pack, source: Pack, enabled: boolean) {
  if (source.id === commandCenterPack || workshopOf(source) !== w || !w.rows('select 1 from dexter_sources where pack=?',source.id).length)
    throw Error('Enable autonomous reviews for this Pack first.')
  install(w)
  w.run(`insert into workshop_impact_routes values(?,?) on conflict(pack) do update set enabled=excluded.enabled`,source.id,Number(enabled))
  return impactReportRoutes(w)
}

// Only counts and host-check receipts leave the source Pack. Review snapshots,
// owner instructions, skill bodies, tool arguments, provider details and URLs stay local.
export function impactMetrics(w: Pack, p: Pack, start: number, end: number) {
  const feed = w.one(`select count(*) observations,count(distinct case when kind='task' and state='completed' then subject end) completions,
    count(distinct case when kind='task' and state='waiting_for_input' then subject end) questions,
    count(case when kind='tool' and state in ('failed','denied','setup_required') then 1 end) friction,
    count(distinct case when kind='handoff' and state='received' then subject end) received,
    count(distinct case when kind='handoff' and state='failed' then subject end) failed
    from dexter_observations where pack=? and at>=? and at<?`,p.id,start,end)
  const reviews = w.one(`select count(*) reviews,count(case when status='published' then 1 end) published
    from improvement_reviews where pack=? and created>=? and created<?`,p.id,start,end)
  const skills = w.one(`select count(*) loads,count(case when outcome='applied' then 1 end) applied,
    count(case when outcome='failed' then 1 end) failed from skill_uses where pack=? and at>=? and at<?`,p.id,start,end)
  const repairs = w.one(`select count(*) recoveries from dexter_watch_incidents where pack=? and resolved>=? and resolved<?`,p.id,start,end)
  const blockers = w.one(`select count(*) open from dexter_problems where pack=? and state='open' and first_at<?`,p.id,end)
  // Count goal completion only when the host recorded the completed goal and
  // the latest check receipt lands in this reporting period.
  const verified = p.rows(`select g.root,max(e.at) finished,(select min(t.started) from tasks t where t.root=g.root) started
    from durable_goals g join durable_goal_observations o on o.root=g.root and o.generation=g.generation-1
    join events e on e.id=o.event_id where g.state='done' group by g.root
    having max(e.at)>=? and max(e.at)<?`,start,end)
  const usage = verified.map(goal=>p.one(`select count(*) turns,count(case when measured=1 and total is not null then 1 end) measured,
    count(case when cost is not null and measured=1 then 1 end) priced,sum(total) tokens,sum(cost) cost
    from model_usage where task in (select id from tasks where root=?)`,goal.root))
  const everyMeasured = usage.length && usage.every(row=>row.turns>0 && row.measured===row.turns)
  const everyPriced = everyMeasured && usage.every(row=>row.priced===row.turns)
  const elapsed = verified.length && verified.every(goal=>typeof goal.started==='number' && goal.finished>=goal.started)
    ? verified.reduce((total,goal)=>total+goal.finished-goal.started,0)/verified.length/1000 : null
  return { observations:feed.observations, completions:feed.completions, questions:feed.questions, friction:feed.friction, received:feed.received, failed:feed.failed,
    reviews:reviews.reviews, published:reviews.published, recoveries:repairs.recoveries, open:blockers.open, skillLoads:skills.loads, skillApplied:skills.applied, skillFailed:skills.failed,
    verifiedGoals:verified.length, elapsedPerGoal:elapsed, tokensPerGoal:everyMeasured ? usage.reduce((n,r)=>n+r.tokens,0)/verified.length : null,
    costPerGoal:everyPriced ? usage.reduce((n,r)=>n+r.cost,0)/verified.length : null }
}

function report(w: Pack, p: Pack, end: number) {
  const current = impactMetrics(w,p,end-week,end), prior = impactMetrics(w,p,end-2*week,end-week)
  const date = (at: number) => new Date(at).toISOString().slice(0,10)
  const fmt = (n: number | null,digits=0) => n===null ? 'unmeasured' : n.toFixed(digits)
  const money = (n: number | null) => n===null ? 'unmeasured' : '$'+fmt(n,3)
  const cursor=w.rows('select gaps from dexter_cursors where pack=?',p.id)[0]
  return [`**Workshop impact · ${p.one('select name from pack').name}**`,
    `${date(end-week)} – ${date(end)} UTC · previous week ${date(end-2*week)} – ${date(end-week)} (current / prior)`,
    `• Observed completed tasks ${current.completions} / ${prior.completions}, host-verified goals ${current.verifiedGoals} / ${prior.verifiedGoals}.`,
    `• Failed, denied or setup-required tool observations ${current.friction} / ${prior.friction}; tasks waiting for input ${current.questions} / ${prior.questions}.`,
    `• Handoffs received ${current.received} / ${prior.received}, failed ${current.failed} / ${prior.failed}; each is a distinct observed subject.`,
    `• Reviews ${current.reviews} / ${prior.reviews}, published ${current.published} / ${prior.published}, watch recoveries ${current.recoveries} / ${prior.recoveries}.`,
    `• Skill loads ${current.skillLoads} / ${prior.skillLoads}, reported applied ${current.skillApplied} / ${prior.skillApplied}, reported failed ${current.skillFailed} / ${prior.skillFailed}.`,
    `• Per verified goal: ${fmt(current.elapsedPerGoal)} / ${fmt(prior.elapsedPerGoal)} s, ${fmt(current.tokensPerGoal)} / ${fmt(prior.tokensPerGoal)} tokens, ${money(current.costPerGoal)} / ${money(prior.costPerGoal)} metered cost.`,
    `• Open problem fingerprints now ${current.open}. Feed gaps recorded ${cursor?.gaps ?? 'unknown'}. Retained feed observations ${current.observations} / ${prior.observations}; an empty window has no feed evidence. General task correctness and regression performance require matched evaluation evidence; agent-reported skill outcomes are separate. See Workshop Improvements → Activity for the underlying scoped evidence.`].join('\n')
}

function eventId(source: string, period: number, role: string) {
  return createHash('sha256').update(JSON.stringify(['workshop-impact',source,period,role])).digest('hex')
    .replace(/^(.{8})(.{4})(.{3})(.{3})(.{12}).*$/,'$1-$2-4$3-8$4-$5')
}

export function syncImpactReports(w: Pack, packs: Iterable<Pack>, now=Date.now()) {
  if (w.one('select paused from pack').paused) return
  install(w)
  const routes = w.rows('select r.pack from workshop_impact_routes r join dexter_sources s using(pack) where r.enabled=1')
  if (!routes.length) return
  const all=[...packs], center=all.find(p=>p.id===commandCenterPack), chief=chiefChat(center)
  const period=weekEnd(now)
  for (const route of routes) {
    const source=all.find(p=>p.id===route.pack && p.id!==commandCenterPack && workshopOf(p)===w)
    if (!source || source.one('select paused from pack').paused) continue
    if (!w.rows('select 1 from workshop_impact_reports where pack=? and period=?',source.id,period).length)
      w.run('insert into workshop_impact_reports values(?,?,?)',source.id,period,report(w,source,period))
    const directory=packAlphaContacts(source)
    const alpha=source===w
      ? directory.contacts.find(contact=>contact.thread===workshopAlphaThread(w))
      : directory.alpha
    const destinations=[{role:'alpha',pack:source,thread:alpha?.thread,member:alpha?.member},
      {role:'chief',pack:center,thread:chief?.thread,member:chief?.member}]
    for (const target of destinations) {
      if (!target.pack || !target.thread || !target.member) continue
      const destination=target.pack
      const pending=w.rows(`select p.period,p.text from workshop_impact_reports p where p.pack=? and not exists
        (select 1 from workshop_impact_receipts r where r.pack=p.pack and r.period=p.period and r.role=?) order by p.period limit 1`,source.id,target.role)
      for (const item of pending) {
        const id=eventId(source.id,item.period,target.role)
        const thread=destination.tx(()=>{
          const earlier=destination.rows('select thread,body from events where id=?',id)[0]
          if (earlier) {
            const receipt=JSON.parse(earlier.body).workshopImpactReport
            if (receipt?.sourcePack!==source.id || receipt?.period!==item.period || receipt?.role!==target.role) throw Error('Workshop impact receipt does not match its source.')
            return earlier.thread
          }
          if (!destination.rows(`select 1 from app_threads h join active_agents a on a.id=h.owner where h.id=? and h.owner=? and h.peer is null
            and not exists(select 1 from groups g where g.id=h.id)`,target.thread,target.member).length) return
          destination.event(target.thread!,null,target.member!,'text',{text:item.text,workshopImpactReport:{sourcePack:source.id,period:item.period,role:target.role}},id)
          return target.thread
        })
        if (thread) w.run('insert or ignore into workshop_impact_receipts values(?,?,?,?,?,?)',source.id,item.period,target.role,destination.id,thread,id)
      }
    }
  }
}
