import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { scrub } from './credential-redaction.ts'
import { pageLinks } from './pages.ts'
import { occurrence } from './routines.ts'
import { currentSlackChannel } from './slack-channel.ts'
import { slackChannelId, slackTimestamp, slackUser } from './slack-ids.ts'
import type { Pack } from './store.ts'

export const slackReportDestination = z.strictObject({
  team: z.string().regex(/^T[A-Z0-9]+$/), thread: z.uuid(), channel: slackChannelId,
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/), app: z.string().regex(/^A[A-Z0-9]+$/), bot: slackUser,
})
export type SlackReportDestination = z.infer<typeof slackReportDestination>
export const slackReportConnector = slackReportDestination.omit({name:true})
const grantSchema = z.strictObject({
  task: z.uuid(), event: z.uuid(), member: z.uuid(), destination: slackReportDestination,
  clock: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), zone: z.string().min(1).max(80),
  instruction: z.string().trim().min(1).max(8000),
})
export type SlackReportGrant = z.infer<typeof grantSchema>

export const slackReportRoutineSchema = `
create table if not exists slack_report_requests(
  event text primary key references events, task text not null unique references tasks,
  source_text text not null, card text references cards, source_page text references pages,
  source_reply text references events, approved_answer text,
  readiness_routine text references chat_routines, readiness_instruction text,
  repository text, retry_at integer, attempts integer not null default 0, route_revision text
);
create table if not exists slack_report_routines(
  routine text primary key references chat_routines, owner_event text not null unique references events,
  clock text not null, zone text not null, destination text not null
);
create table if not exists slack_report_deliveries(
  tick text primary key references chat_routine_ticks(task),
  page text not null references pages(token), state text not null,
  attempted integer not null, retry_at integer not null, attempts integer not null, ts text
);`

// Only the primary operator channel is eligible, never notes or monitoring.
function policyMatches(p: Pack, target: SlackReportDestination) {
  const policy = currentSlackChannel(p, target)
  return policy?.id === target.channel && policy.app === target.app && policy.bot === target.bot && (!policy.name || policy.name === target.name)
}

const authorized = `
  select r.id from chat_routines r
  join tasks t on t.id=r.request_task and t.thread=r.thread and t.owner=r.member and t.parent is null
  join roots source on source.id=t.root and source.cancelled=0
  join events e on e.id=? and e.task=t.id and e.thread=t.thread and e.author='owner' and e.kind='text'
  join active_agents a on a.id=r.member
  join active_threads h on h.id=r.thread and h.owner=r.member and h.peer is null
  where r.id=? and r.stopped=0 and (select paused from pack)=0
  and ((json_extract(e.body,'$.text')=t.input and not exists(
    select 1 from slack_report_requests q where q.event=e.id and q.card is not null
  )) or exists(
    select 1 from slack_report_requests q
    join cards c on c.id=q.card and c.task=t.id and c.version=1 and c.kind='input' and c.state='submitted'
    join pages pg on pg.token=q.source_page and pg.member=t.owner and pg.revoked is null and pg.published<=e.at
    join tasks report on report.id=pg.task and report.thread=t.thread and report.owner=t.owner and report.state='completed'
    join events reply on reply.id=q.source_reply and reply.task=report.id and reply.thread=t.thread and reply.author=t.owner and reply.kind='text'
      and reply.rowid<e.rowid and instr(json_extract(reply.body,'$.text'),'/p/'||pg.token)>0
      and not exists(select 1 from hidden_messages where event=reply.id)
      and not expired_task(report.id)
      and not context_expired(json_extract(reply.body,'$.segment'))
    join events a on a.task=t.id and a.thread=t.thread and a.author='owner' and a.kind='text' and e.rowid<a.rowid
      and json_extract(a.body,'$.request')=c.id and json_extract(a.body,'$.text')=json_extract(c.answer,'$.answer')
    where t.state='completed' and q.event=e.id and q.task=t.id and q.source_text=json_extract(e.body,'$.text')
      and json_extract(c.answer,'$.answer')=q.approved_answer and json_extract(c.answer,'$.lesson') is null
      and not exists(select 1 from hidden_messages where event=a.id)
  ))
  and not exists(select 1 from groups where id=h.id)
  and not exists(select 1 from hidden_messages where event=e.id)
  and not exists(select 1 from kit_disabled where tool in ('routine.chat','connections.send','pages.publish'))
  and not exists(select 1 from kit_denials where member=r.member and resource in ('routine.chat','connections.send','pages.publish'))
  and not exists(select 1 from chat_routine_controls c where c.routine=r.id and c.paused_next is not null)`

// Host only: ingress derives the grant from the original owner authorization
// and resolves destination through the Slack broker. Never expose this to a model.
export function registerSlackReportRoutine(p: Pack, raw: SlackReportGrant, now = Date.now()) {
  const grant = grantSchema.parse(raw)
  if (scrub(grant.instruction) !== grant.instruction || !policyMatches(p, grant.destination))
    throw Error('The saved Slack policy does not match the authorized report destination.')
  const zone = new Intl.DateTimeFormat('en', { timeZone: grant.zone }).resolvedOptions().timeZone
  const first = occurrence(now, grant.clock, zone, false)
  const destination = JSON.stringify(grant.destination)
  const register = () => {
    const prior = p.rows(`select s.routine,s.zone,s.clock,s.destination,r.request_task,r.member,r.instruction,r.next_at,r.stopped,
      c.paused_next from slack_report_routines s join chat_routines r on r.id=s.routine
      left join chat_routine_controls c on c.routine=r.id where s.owner_event=?`, grant.event)[0]
    if (prior) {
      if (prior.request_task !== grant.task || prior.member !== grant.member || prior.zone !== zone ||
          prior.clock !== grant.clock || prior.destination !== destination || prior.instruction !== grant.instruction)
        throw Error('This owner event already has a different Slack report workflow.')
      return { id: String(prior.routine), nextAt: prior.next_at as number | null, destination: grant.destination,
        status: prior.stopped ? 'stopped' : prior.paused_next !== null ? 'paused' : 'scheduled' }
    }
    const pending = p.rows('select readiness_routine,readiness_instruction from slack_report_requests where event=?',grant.event)[0]
    const id = pending?.readiness_routine ?? randomUUID()
    let retiredReadinessWatch: Record<string,unknown> | undefined
    if (pending?.readiness_routine) {
      const previous = p.rows(`select w.*,r.instruction,r.first_at,r.next_at from chat_routines r join work_watches w on w.routine=r.id
        where r.id=? and r.request_task=? and r.member=? and r.thread=? and r.every_minutes=1440
          and r.instruction=? and r.stopped=0 and w.status='waiting'
          and not exists(select 1 from chat_routine_ticks where routine=r.id)
          and not exists(select 1 from chat_routine_controls where routine=r.id)
          and not exists(select 1 from work_watch_sources where routine=r.id)
          and not exists(select 1 from durable_goal_watches where routine=r.id)`,
        id,grant.task,grant.member,grant.destination.thread,pending.readiness_instruction)[0]
      if (!previous) throw Error('The saved readiness watch changed before the scheduled report could adopt it.')
      retiredReadinessWatch = previous
      p.run('update chat_routines set instruction=?,first_at=?,next_at=?,occurrences=null where id=?',grant.instruction,first,first,id)
      p.run('delete from work_watches where routine=?',id)
    } else if (!p.run(`insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,first_at,next_at)
      values(?,?,?,?,?,1440,?,?) on conflict(request_task,every_minutes) do nothing`,
      id, grant.member, grant.destination.thread, grant.task, grant.instruction, first, first).changes)
      throw Error('A daily routine already exists for this owner request.')
    if (!p.rows(authorized, grant.event, id).length) throw Error('This Slack report requires an active exact owner authorization and toolkit access.')
    p.run('insert into slack_report_routines values(?,?,?,?,?)', id, grant.event, grant.clock, zone, destination)
    p.event(grant.destination.thread,grant.task,'system','text',{
      text:`Scheduled Page workflow saved for #${grant.destination.name} daily at ${grant.clock} ${zone}. `+
        `First slot: ${new Date(first).toISOString()}.`,
      ...(retiredReadinessWatch && {retiredReadinessWatch}),
      slackReportSchedule:{routine:id,ownerEvent:grant.event,clock:grant.clock,zone,nextAt:first,
        team:grant.destination.team,channel:grant.destination.channel},
    })
    return { id, nextAt: first, destination: grant.destination, status: 'scheduled' as const }
  }
  return p.db.isTransaction ? register() : p.tx(register)
}

export function slackReportRoutineAllowed(p: Pack, id: string, event: string, target: SlackReportDestination) {
  const repository = p.rows('select repository from slack_report_requests where event=?',event)[0]?.repository
  return policyMatches(p, target) && (!repository || currentSlackChannel(p,target)?.repository===repository) &&
    !!p.rows(authorized, event, id).length
}

const slotKey = (p: Pack, tick: string) => createHash('sha256').update(`${p.id}:slack-report:${tick}`).digest('hex')
const candidates = `select s.routine,s.owner_event,s.clock,s.zone, x.task tick, w.scheduled_at scheduled,
  t.owner, d.state, d.attempts, d.attempted, d.retry_at, d.page
  from slack_report_routines s join chat_routine_ticks x on x.routine=s.routine
  join chat_routine_tick_schedule w on w.task=x.task
  join chat_routines routine on routine.id=s.routine
  left join chat_routine_controls controls on controls.routine=routine.id
  join tasks t on t.id=x.task join roots r on r.id=t.root and r.cancelled=0
  left join slack_report_deliveries d on d.tick=x.task
  where s.destination=? and (? is null or x.task=?) and w.scheduled_at<=?
    and ((d.state='sending' and d.retry_at<=?) or (w.scheduled_at>=coalesce(controls.first_at,routine.first_at)
      and w.scheduled_at>? and t.state='completed' and (d.state is null or d.state='retry')))
  order by (d.state='sending'),w.scheduled_at desc limit 25`

export type SlackReportJob = { tick: string; key: string; url: string; startedAt?: number; attempt?: number }
const retryDelay = (attempt: number) => Math.min(60_000 * 2 ** (attempt - 1), 900_000)

// Only a single unrevoked Page from the exact completed tick may be sent.
// A sending fence survives restart even when Slack's ACK was not received.
export function slackReportJobs(p: Pack, target: SlackReportDestination, now = Date.now(), claim?: string): SlackReportJob[] {
  if (!policyMatches(p, target)) return []
  return p.tx(() => {
    const result: SlackReportJob[] = []
    for (const row of p.rows(candidates, JSON.stringify(target), claim ?? null, claim ?? null, now, now, now - 48 * 3600_000)) {
      if (!slackReportRoutineAllowed(p, row.routine, row.owner_event, target)) continue
      const sending = row.state === 'sending'
      if (sending && claim) continue
      const expires = occurrence(row.scheduled, row.clock, row.zone, false)
      if (!sending && (now >= expires || row.retry_at > now)) continue
      const pages = p.rows(`select token from pages where task=? and member=? and revoked is null
          and published>=? and published<? and published<=? and (? is null or token=?) limit 2`,
        row.tick, row.owner, row.scheduled, expires, now, row.page ?? null, row.page ?? null)
      if (pages.length !== 1) continue
      const page = pages[0].token
      const url = pageLinks(page).url
      if (!URL.canParse(url)) continue
      const address = new URL(url)
      if (address.protocol !== 'https:' || address.username || address.password || address.search || address.hash) continue
      if (claim) {
        if (row.attempts >= 5) continue
        p.run(`insert into slack_report_deliveries values(?,?,'sending',?,0,1,null)
          on conflict(tick) do update set state='sending',attempted=excluded.attempted,attempts=attempts+1
          where state='retry'`, row.tick, page, now)
      }
      result.push({ tick: row.tick, key: slotKey(p, row.tick), url,
        ...(claim && {attempt: Number(row.attempts ?? 0)+1}),
        ...(sending && {startedAt: Number(row.attempted),attempt:Number(row.attempts)}) })
    }
    return result
  })
}

export function slackReportQueue(p: Pack, connector: z.infer<typeof slackReportConnector>) {
  const targets = p.rows(`select distinct s.destination from slack_report_routines s
    join chat_routines r on r.id=s.routine and r.stopped=0
    where r.thread=? and json_extract(destination,'$.team')=? and json_extract(destination,'$.channel')=?
    and json_extract(destination,'$.app')=? and json_extract(destination,'$.bot')=?`,
    connector.thread, connector.team, connector.channel, connector.app, connector.bot)
  return targets.flatMap(row => {
    const destination = slackReportDestination.parse(JSON.parse(row.destination))
    const jobs = slackReportJobs(p,destination)
    return jobs.length ? [{destination,jobs}] : []
  })
}

export const slackReportOutcome = z.discriminatedUnion('state', [
  z.strictObject({state: z.literal('confirmed'), ts: slackTimestamp}),
  z.strictObject({state: z.literal('retry'), delay: z.number().int().min(0).max(86_400_000)}),
  z.strictObject({state: z.literal('rejected')}),
  z.strictObject({state: z.literal('unconfirmed')}),
])

// A late ACK still records a real receiving effect, without opening new claims.
export function settleSlackReport(p: Pack, target: SlackReportDestination, tick: string, attempt: number,
  result: z.infer<typeof slackReportOutcome>, now = Date.now()) {
  return p.tx(() => {
    const row = p.rows(`select s.routine,s.owner_event,s.clock,s.zone,r.request_task,r.thread,
      w.scheduled_at scheduled,d.state,d.attempts,d.attempted
      from slack_report_deliveries d join chat_routine_ticks x on x.task=d.tick
      join chat_routine_tick_schedule w on w.task=x.task join slack_report_routines s on s.routine=x.routine
      join chat_routines r on r.id=s.routine where d.tick=? and s.destination=?`, tick, JSON.stringify(target))[0]
    if (!row || row.state !== 'sending' || row.attempts !== attempt) return false
    if (result.state === 'confirmed') {
      p.run("update slack_report_deliveries set state='confirmed',ts=? where tick=?", result.ts, tick)
      p.event(row.thread, row.request_task, 'system', 'text', {
        text: 'Scheduled Page delivered to #' + target.name + '.',
        slackReportReceipt: {routine:row.routine, ownerEvent:row.owner_event, tick, scheduledAt:row.scheduled,
          team:target.team, channel:target.channel, ts:result.ts,
          permalink:`https://app.slack.com/archives/${target.channel}/p${result.ts.replace('.', '')}`},
      })
    } else if (result.state === 'unconfirmed') {
      const expired = now-row.attempted >= 86_400_000
      p.run('update slack_report_deliveries set state=?,retry_at=? where tick=?',expired?'uncertain':'sending',now+300_000,tick)
    } else {
      const retryAt = result.state === 'retry' ? now + Math.max(result.delay, retryDelay(row.attempts)) : 0
      const retry = result.state === 'retry' && row.attempts < 5 && retryAt < occurrence(row.scheduled, row.clock, row.zone, false)
      p.run('update slack_report_deliveries set state=?,retry_at=? where tick=?', retry ? 'retry' : 'rejected', retryAt, tick)
    }
    return true
  })
}
