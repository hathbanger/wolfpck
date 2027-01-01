import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { commandCenterPack } from './command-center-id.ts'
import { isPersonalAgentChat } from './conversation-profile.ts'
import { currentSlackChannel, namedSlackReportChannel } from './slack-channel.ts'
import { registerSlackReportRoutine, slackReportDestination } from './slack-report-routines.ts'
import type { Pack } from './store.ts'

// Match the entire direct request. A quote, proposal, negation, or channel
// alternative is not an authorization to publish or send anything.
const channel = String.raw`#[a-z0-9][a-z0-9_-]{0,79}`
const time = String.raw`(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)?\s+(Pacific(?: time)?|P[SD]?T|[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+)`
const schedule = String.raw`(?:every day|daily) at ${time}`
const report = String.raw`(?:a )?(?:fresh|new) (?:24h|24[- ]hours?|last 24 hours of) (?:GitHub )?closed[- ]issues? (?:Wolfpack )?(?:Page|report Page)`
const action = String.raw`(?:publish|create|generate) ${report} (?:in|to|and (?:post|send|share)(?: it)? (?:in|to)) (${channel})`
const requestFirst = new RegExp(String.raw`^(?:please )?${action} ${schedule}[.!]?$`, 'i')
const scheduleFirst = new RegExp(String.raw`^(?:please )?${schedule},? (?:please )?${action}[.!]?$`, 'i')

export function slackReportIntent(text: string) {
  const trimmed = text.trim()
  if (trimmed.length > 500 || /[\r\n]/.test(trimmed)) return
  const direct = requestFirst.exec(trimmed)
  const prefix = direct ? null : scheduleFirst.exec(trimmed)
  if (!direct && !prefix) return
  const [, recipient, hour, minute, meridiem, zone] = direct ?? ['', prefix![5], ...prefix!.slice(1,5)]
  let hours = Number(hour)
  if (meridiem) {
    if (hours < 1 || hours > 12) return
    hours = hours % 12 + (meridiem.toLowerCase().startsWith('p') ? 12 : 0)
  } else if (minute === undefined || hours > 23) return
  const inputZone = /^(?:Pacific(?: time)?|P[SD]?T)$/i.test(zone) ? 'America/Los_Angeles' : zone
  try {
    const canonicalZone = new Intl.DateTimeFormat('en', {timeZone:inputZone}).resolvedOptions().timeZone
    return {recipient:recipient.toLowerCase(), clock:`${String(hours).padStart(2,'0')}:${minute ?? '00'}`, zone:canonicalZone}
  } catch { return }
}

type Intent = NonNullable<ReturnType<typeof slackReportIntent>>
const reportInstruction = (repository:string) => [
  `Publish exactly one new public Wolfpack Page about GitHub issues closed in ${repository}, the repository bound to this Pack’s Slack channel,`,
  'during the exact preceding 24 hours given in the slot below. Use only authorized evidence and cite it.',
  'Do not reuse an earlier Page, copy private chat, include private data, or send a message yourself.',
  'Report a verified zero as zero; if the tracker or exact window cannot be verified, do not publish.',
].join(' ')

export function acceptSlackReportRequest(p: Pack, thread: string, key: string, text: string) {
  if (p.id === commandCenterPack || !isPersonalAgentChat(p,thread) || !slackReportIntent(text)) return
  const accept = () => {
    const prior = p.rows('select result from commands where id=?', key)[0]
    if (prior) return String(prior.result)
    const task = p.message(thread,text,true,undefined,false,undefined,undefined,undefined,{requestKey:key})
    const event = p.one(`select id from events where task=? and thread=? and author='owner' and kind='text'
      and json_extract(body,'$.requestKey')=? and json_extract(body,'$.text')=?`,task,thread,key,text).id
    // The host verifies the channel; no model run or owner input card is needed.
    if (!p.run("update tasks set state='waiting_for_event' where id=? and state='queued'",task).changes)
      throw Error('Could not bind the Slack report to the new owner task.')
    p.run(`insert into slack_report_requests(event,task,source_text,retry_at) values(?,?,?,0)`,event,task,text)
    p.run('insert into commands values(?,?)',key,task)
    return task
  }
  return p.db.isTransaction ? accept() : p.tx(accept)
}

const legacyPin = z.strictObject({
  task:z.uuid(), event:z.uuid(), card:z.uuid(), sourceTask:z.uuid(), sourceReply:z.uuid(),
  approvalDigest:z.string().regex(/^[a-f0-9]{64}$/),
  readinessRoutine:z.uuid().optional(), readinessDigest:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  recipient:z.string().regex(/^#[a-z0-9][a-z0-9_-]{0,79}$/), clock:z.literal('07:00'), zone:z.literal('America/Los_Angeles'),
})
type LegacyPin = z.infer<typeof legacyPin>

// Installation-specific authorization is private data, not a default route.
export function loadSlackReportRecovery(base: string): LegacyPin | undefined {
  try {
    return legacyPin.parse(JSON.parse(readFileSync(join(dirname(base),'server','slack-report-recovery.json'),'utf8')))
  } catch { return }
}

export function recoverSlackReportRequest(p: Pack, pin: LegacyPin) {
  if (!legacyPin.safeParse(pin).success || !!pin.readinessRoutine !== !!pin.readinessDigest) return
  // Input submission may rewrite tasks.input. Bind the real original event, the
  // submitted card, and its actual owner answer on that same completed task.
  const matches = p.rows(`select e.id event, json_extract(e.body,'$.text') sourceText,
      c.id card, json_extract(c.answer,'$.answer') answer,t.owner,t.thread
    from tasks t join roots r on r.id=t.root and r.cancelled=0
    join events e on e.task=t.id and e.thread=t.thread and e.author='owner' and e.kind='text'
    join cards c on c.task=t.id and c.kind='input' and c.state='submitted' and c.version=1
    join events a on a.task=t.id and a.thread=t.thread and a.author='owner' and a.kind='text'
      and json_extract(a.body,'$.request')=c.id and json_extract(a.body,'$.text')=json_extract(c.answer,'$.answer') and json_extract(c.answer,'$.lesson') is null
    where t.id=? and t.parent is null and t.state='completed' and e.rowid<a.rowid
    and e.id=? and c.id=?
    and not exists(select 1 from hidden_messages where event in (e.id,a.id))`,pin.task,pin.event,pin.card)
  if (matches.length !== 1) return
  const {event,sourceText,card,answer,owner,thread} = matches[0]
  if (!isPersonalAgentChat(p,thread) || typeof sourceText !== 'string' || typeof answer !== 'string') return
  // The installation pins the exact approval from the existing owner decision.
  if (createHash('sha256').update(answer).digest('hex') !== pin.approvalDigest) return
  const pages = p.rows(`select pg.token from pages pg
    join tasks t on t.id=pg.task and t.thread=? and t.owner=? and t.state='completed'
    join events reply on reply.id=? and reply.task=t.id and reply.thread=t.thread and reply.author=t.owner and reply.kind='text'
    join events request on request.id=? and request.thread=t.thread
    where pg.task=? and pg.member=? and pg.revoked is null and pg.published<=request.at
      and reply.rowid<request.rowid and instr(json_extract(reply.body,'$.text'),'/p/'||pg.token)>0
      and not exists(select 1 from hidden_messages where event=reply.id)
      and not expired_task(t.id)
      and not context_expired(json_extract(reply.body,'$.segment')) limit 2`,
    thread,owner,pin.sourceReply,event,pin.sourceTask,owner)
  if (pages.length !== 1) return
  const readiness = pin.readinessRoutine ? p.rows(`select r.instruction from chat_routines r
    join work_watches w on w.routine=r.id where r.id=? and r.request_task=? and r.member=? and r.thread=?
      and r.every_minutes=1440 and r.stopped=0 and w.status='waiting'`,pin.readinessRoutine,pin.task,owner,thread)[0] : undefined
  if (pin.readinessRoutine && (!readiness || createHash('sha256').update(readiness.instruction).digest('hex') !== pin.readinessDigest)) return
  p.run(`insert into slack_report_requests(event,task,source_text,card,source_page,source_reply,approved_answer,readiness_routine,readiness_instruction,retry_at)
    values(?,?,?,?,?,?,?,?,?,0) on conflict(task) do nothing`,event,pin.task,sourceText,card,pages[0].token,pin.sourceReply,answer,pin.readinessRoutine??null,readiness?.instruction??null)
}

type Broker = (op:string, args:Record<string,unknown>, signal?:AbortSignal)=>Promise<unknown>

export function slackReportIngress(broker: Broker, pin?: LegacyPin, now = Date.now, enabled = () => true) {
  const processing = new Set<string>()
  const resolved = z.strictObject({destination:slackReportDestination})
  const intentFor = (row:Record<string,any>): Intent | undefined => row.card === null ? slackReportIntent(row.source_text) : row.task === pin?.task ? pin : undefined
  const revisionFor = (p:Pack, thread:string, intent:Intent) => {
    const binding = namedSlackReportChannel(p,thread)
    if (binding && '#'+binding.name===intent.recipient) return createHash('sha256').update(JSON.stringify(binding)).digest('hex')
  }
  return async function sync(p: Pack) {
    if (!enabled() || p.id === commandCenterPack || processing.has(p.id) || p.one('select paused from pack').paused) return
    processing.add(p.id)
    try {
      if (pin && !p.rows('select 1 from slack_report_requests where task=?',pin.task).length)
        recoverSlackReportRequest(p,pin)
      // Reconsider an exhausted request only when its owner-configured, named
      // primary channel has changed. A repeated provider failure stays parked.
      for (const failed of p.rows(`select q.*,t.thread from slack_report_requests q join tasks t on t.id=q.task
        join roots r on r.id=t.root and r.cancelled=0 where q.retry_at is null and q.attempts>=5
        and t.parent is null and (q.card is null and t.state='blocked' or q.card is not null and t.state='completed')
        and not exists(select 1 from slack_report_routines s where s.owner_event=q.event)`)) {
        const intent = intentFor(failed)
        const revision = intent && revisionFor(p,failed.thread,intent)
        if (!revision || revision===failed.route_revision) continue
        p.tx(()=>{
          p.run('update slack_report_requests set retry_at=0,attempts=0,route_revision=? where event=?',revision,failed.event)
          if (failed.card===null) p.run("update tasks set state='waiting_for_event' where id=? and state='blocked'",failed.task)
        })
      }
      const row = p.rows(`select q.*, t.owner, t.thread from slack_report_requests q
        join tasks t on t.id=q.task and t.parent is null
        join roots r on r.id=t.root and r.cancelled=0
        where q.retry_at<=? and (q.card is null and t.state='waiting_for_event' or q.card is not null and t.state='completed')
        order by q.retry_at,q.event limit 1`,now())[0]
      if (!row) return
      const intent = intentFor(row)
      if (!intent) return
      const revision = revisionFor(p,row.thread,intent)
      let failure = 'Slack could not verify the exact configured channel and bot membership.'
      try {
        const result = resolved.safeParse(await broker('slackResolveReportChannel',{
          pack:p.id, thread:row.thread, recipient:intent.recipient,
        },AbortSignal.timeout(20_000)))
        if (!enabled()) return
        if (result.success && result.data.destination.thread === row.thread && '#'+result.data.destination.name === intent.recipient) {
          const repository = currentSlackChannel(p,result.data.destination)?.repository
          if (!repository) throw Error('The saved Slack repository is unavailable.')
          p.tx(() => {
            p.run('update slack_report_requests set repository=? where event=?',repository,row.event)
            registerSlackReportRoutine(p,{
              task:row.task,event:row.event,member:row.owner,destination:result.data.destination,
              clock:intent.clock,zone:intent.zone,instruction:reportInstruction(repository),
            },now())
            p.run('update slack_report_requests set retry_at=null,route_revision=? where event=?',revision??null,row.event)
            if (row.card === null) p.run("update tasks set state='completed' where id=? and state='waiting_for_event'",row.task)
          })
          return
        }
      } catch { failure = 'The exact Slack report authorization or connection could not be verified.' }
      if (!enabled()) return
      const attempts = Number(row.attempts) + 1
      p.tx(() => {
        p.run('update slack_report_requests set attempts=?,retry_at=?,route_revision=? where event=?',attempts,
          attempts < 5 ? now()+60_000*attempts : null,revision??null,row.event)
        if (attempts === 5) {
          if (row.card === null) p.run("update tasks set state='blocked' where id=? and state='waiting_for_event'",row.task)
          p.event(row.thread,row.task,'system','text',{text:failure+' No Slack report schedule was created.'})
        }
      })
    } finally { processing.delete(p.id) }
  }
}
