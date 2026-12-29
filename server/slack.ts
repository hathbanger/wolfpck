import { address, connectedReply, type OutboundConnection } from './connected-message.ts'
import { createHash, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { imageExtension, uploadLimits } from '../runtime/upload-types.ts'
import type { ConnectorImage } from '../runtime/chat-uploads.ts'
import { commandCenterPack } from '../runtime/command-center-id.ts'
import { log } from './http.ts'
import { maxSlackForwards, maxSlackShares, maxSlackForwardText, slackForwardsInput, type SlackForwards } from '../runtime/slack-forwarding.ts'
import { scrub } from '../runtime/toolkit/contracts.ts'
import { slackAction, slackActionLedger, slackIdentity } from './slack-actions.ts'
import { slackPreviews, slackReplyParts } from './slack-format.ts'
import { slackAttachmentLimit, slackAttachmentTextLimit, type SlackChannelInput } from '../runtime/slack-attachments.ts'
import { slackSentryAlert } from './slack-sentry.ts'
import { councilReportPdf } from './council-report-pdf.ts'
import { readSlackDocument } from './slack-document.ts'
import { slackChannelId, slackChannelIds, slackChannelPolicy, slackReceivingChannels, slackTimestamp, slackUser } from '../runtime/slack-channel.ts'

import { slackReportBridge } from './slack-reports.ts'

const configSchema = z.object({ team: z.string().regex(/^T[A-Z0-9]+$/), pack: z.uuid(), thread: z.uuid(), pairingHash: z.string().regex(/^[0-9a-f]{64}$/), pairingExpires: z.number().int().positive(), channel:slackChannelPolicy.optional() })
type SlackConfig = z.infer<typeof configSchema>
const chiefSlackConfig = z.strictObject({
  team:configSchema.shape.team,user:z.string().regex(/^[UW][A-Z0-9]+$/),
})
type Command = (action: string, args: Record<string, unknown>) => Promise<unknown>
type Incoming = { channel: string; ts: string; root: string; user: string; text: string; files?: string[]; forwards?: SlackForwards }
type Turn = Omit<Incoming,'files'|'forwards'> & { key: string; origin: string | null; created: number }
type Reply = { id: string; origin: string; text: string; question?: true; verdict?:string; ownerResult?:true }
type Report = {id:string;origin:string;root:string;file:{name:string;text:string}}
type UploadReceipt = {file:string;state:'pending'|'confirmed'|'rejected';started:number}
const fileId = /^F[A-Z0-9]{1,63}$/
const forwardRequest = 'Please review the Slack messages I shared.'
const imageRequest = 'Please review the attached image.'
const unavailableAttachment = 'I couldn’t open the Slack image or document. Try sharing the attachment directly.'
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
type ReactionTarget = Pick<Incoming,'channel'|'ts'>
const reactionQueue = () => ({running:false, next:0, delay:2000})
function requestKey(team: string, event: ReactionTarget) {
  const hash = sha(`${team}:${event.channel}:${event.ts}`)
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`
}

// Slack puts a message quoted by a shared message in its children. Shared messages
// come first, so a quote never displaces something the sender shared directly.
function slackShares(attachments: unknown) {
  const shared = (items: unknown): any[] => Array.isArray(items)
    ? items.filter(item => item?.is_app_unfurl !== true && (item?.is_share === true || item?.is_msg_unfurl === true)) : []
  const found: {item: any; quotedIn?: number}[] = shared(attachments).slice(0,maxSlackShares).map(item => ({item}))
  for (let i = 0; i < found.length; i++)
    for (const item of shared(found[i].item.children))
      if (found.length < maxSlackForwards) found.push({item,quotedIn:i+1})
  return found
}

function slackForwards(attachments: unknown) {
  const forwards = slackShares(attachments).map(({item,quotedIn}) => {
    const text = scrub((typeof item.text === 'string' && item.text.trim()) ||
      (typeof item.fallback === 'string' && item.fallback.trim()) || '')
    const author = typeof item.author_name === 'string' ? scrub(item.author_name.trim()).slice(0,120) : undefined
    const fileIds = item.is_share===true && Array.isArray(item.files) ? slackFileIds({files:item.files},uploadLimits.count) : []
    return {text:text.slice(0,maxSlackForwardText) || null, ...(author && {author}),
      ...(fileIds.length && {fileIds}), ...(quotedIn && {quotedIn}),
      ...(text.length>maxSlackForwardText && {truncated:true as const})}
  })
  return forwards.length ? forwards : undefined
}

function slackFileIds(event: any,limit=slackAttachmentLimit) {
  const uploads = Array.isArray(event.files) ? event.files : []
  const shares = [...(Array.isArray(event.attachments) ? event.attachments : []),
    ...slackShares(event.attachments).flatMap(({item,quotedIn}) => quotedIn ? [item] : [])]
    .filter((item: any)=>item?.is_share===true && item?.is_app_unfurl!==true)
  return [...new Set<string>([...uploads,...shares.flatMap((item: any)=>Array.isArray(item.files) ? item.files : [])]
    .flatMap(file=>typeof file?.id==='string' && fileId.test(file.id) ? [file.id] : []))].slice(0,limit+1)
}

export function slackDM(envelope: any, team: string): Incoming | undefined {
  const p = envelope?.payload
  const e = p?.event
  if (envelope?.type !== 'events_api' || p?.team_id !== team || e?.type !== 'message' || e.channel_type !== 'im' ||
      (e.subtype && e.subtype !== 'file_share') || e.bot_id || typeof e.user !== 'string' || !/^[UW][A-Z0-9]+$/.test(e.user) ||
      typeof e.channel !== 'string' || !/^D[A-Z0-9]+$/.test(e.channel) || typeof e.ts !== 'string' ||
      !/^\d+\.\d+$/.test(e.ts)) return
  let text = typeof e.text === 'string' ? e.text.trim() : ''
  if (text.length > 12_000) return
  const files = slackFileIds(e,uploadLimits.count)
  if (!files.length && (e.subtype === 'file_share' || Array.isArray(e.files) && e.files.length ||
    Array.isArray(e.attachments) && e.attachments.some((a:any)=>a?.is_share===true && a.is_app_unfurl!==true && a.files?.length)))
    text = [text, '[Slack attachment: its contents are unavailable in this chat.]'].filter(Boolean).join('\n\n')
  const root = typeof e.thread_ts === 'string' && /^\d+\.\d+$/.test(e.thread_ts) ? e.thread_ts : e.ts
  const forwards = slackForwards(e.attachments)
  return { channel: e.channel, ts: e.ts, root, user: e.user, text, ...(files.length && {files}), ...(forwards && {forwards}) }
}

export function slackChannelMention(envelope: any, team: string, policy: NonNullable<SlackConfig['channel']>): Incoming | undefined {
  const payload = envelope?.payload
  const event = payload?.event
  if (envelope?.type !== 'events_api' || payload?.team_id !== team || payload.api_app_id !== policy.app ||
      payload.is_ext_shared_channel === true || event?.type !== 'app_mention' || !slackChannelIds(policy).includes(event.channel) ||
      (event.team && event.team !== team) || event.bot_id || (event.subtype && event.subtype !== 'file_share') || !slackUser.safeParse(event.user).success ||
      event.user === policy.bot || !slackTimestamp.safeParse(event.ts).success ||
      (event.thread_ts !== undefined && !slackTimestamp.safeParse(event.thread_ts).success) ||
      typeof event.text !== 'string' || !event.text.includes('<@'+policy.bot+'>')) return
  const files = slackFileIds(event)
  const forwards = slackForwards(event.attachments)
  const text = event.text.replaceAll('<@'+policy.bot+'>','').trim()
    .replace(/<(https?:\/\/[^<>|\s]+)(?:\|[^<>]*)?>/gi,'$1')
  const request = text || (files.length ? 'Review the attached files.' : forwards?.length ? forwardRequest
    : event.channel===policy.notes?.id ? 'Summarize the latest AI huddle notes.' : '')
  if (!request || request.length > 4000) return
  return {channel:event.channel, ts:event.ts, root:event.thread_ts ?? event.ts, user:event.user, text:request,
    ...(files.length && {files}), ...(forwards?.length && {forwards})}
}

export function slackInbox(file: string, config: SlackConfig, pinnedUser?: string) {
  const db = new DatabaseSync(file)
  db.exec(`pragma busy_timeout=5000;
    create table if not exists slack_owners(team text primary key, user text not null);
    create table if not exists slack_dm_turns(
      key text primary key, team text not null, pack text not null, thread text not null,
      channel text not null, ts text not null, root text not null, user text not null, text text not null,
      origin text, created integer not null, reaction_pending integer not null default 0
    );
    create table if not exists slack_owner_reactions(
      request text primary key, channel text not null, ts text not null, root text not null,
      emoji text not null, summary text not null
    );
    create table if not exists slack_channel_posts(event text not null, part integer not null, created integer not null, primary key(event,part));
    create table if not exists slack_dm_forwards(key text primary key, quotes text not null);
    create table if not exists slack_dm_images(key text primary key, files text not null);
    create table if not exists slack_dm_posts(event text primary key, created integer not null);
    create table if not exists slack_dm_post_progress(
      event text primary key references slack_dm_posts(event), next_part integer not null
    );
    create table if not exists slack_channel_delivery(
      event text not null, part integer not null, channel text not null, ts text not null,
      primary key(event,part)
    );
    create table if not exists slack_channel_uploads(
      event text primary key, file text not null, state text not null, started integer not null
    );
    create table if not exists slack_dm_questions(
      event text primary key, origin text not null, delivered integer not null
    );
    create index if not exists slack_dm_questions_origin on slack_dm_questions(origin);`)
  if (!db.prepare('pragma table_info(slack_dm_turns)').all().some(column => column.name === 'reaction_pending'))
    db.exec('alter table slack_dm_turns add column reaction_pending integer not null default 0')
  const owner = db.prepare('select user from slack_owners where team=?')
  const current = () => pinnedUser ?? owner.get(config.team)?.user
  const where = 'team=? and pack=? and thread=?'
  const scope = [config.team, config.pack, config.thread]
  return {
    actions:slackActionLedger(db),
    isOwner(user:string) { return current()===user },
    ownerUser() { const user = current(); return typeof user === 'string' ? user : undefined },
    ownerRequest(key:string, origin:string) {
      return !!db.prepare(`select 1 from slack_dm_turns where ${where}
        and key=? and channel like 'D%' and user=? and (origin=? or origin is null)`)
        .get(...scope,key,current() ?? '',origin)
    },
    ownerReaction(key:string) {
      return db.prepare('select channel,ts,root,emoji,summary from slack_owner_reactions where request=?')
        .get(key) as {channel:string;ts:string;root:string;emoji:string;summary:string} | undefined
    },
    reserveOwnerReaction(key:string, target:ReactionTarget & {root:string;text:string}, emoji:string) {
      db.prepare('insert or ignore into slack_owner_reactions values(?,?,?,?,?,?)')
        .run(key,target.channel,target.ts,target.root,emoji,target.text)
      return this.ownerReaction(key)!
    },
    connectedOrigins(channel: string) {
      return (db.prepare(`select origin from slack_dm_turns where ${where}
        and channel=? and user=? and origin!='' order by created desc limit 8`)
        .all(...scope,channel,current() ?? null) as {origin:string}[]).map(row=>row.origin)
    },
    connectedDMs() {
      return db.prepare(`select distinct user,channel from slack_dm_turns where ${where}
        and user=? and origin is not null and channel like 'D%'`).all(...scope,current() ?? null) as {user:string;channel:string}[]
    },
    receive(e: Incoming) {
      const channel = !pinnedUser && slackReceivingChannels(config.channel).includes(e.channel)
      const existing = current()
      if (!channel && !existing) {
        const candidate = /^link ([0-9A-F]{16})$/i.exec(e.text)?.[1]?.toUpperCase()
        if (e.files?.length || e.forwards?.length || !candidate || Date.now() >= config.pairingExpires || !timingSafeEqual(Buffer.from(sha(candidate), 'hex'), Buffer.from(config.pairingHash, 'hex'))) return 'ignored'
        return db.prepare('insert or ignore into slack_owners values(?,?)').run(config.team,e.user).changes ? 'linked' : 'ignored'
      }
      if (!channel && (e.user !== existing || (!e.files?.length && !e.forwards?.length && /^link\s/i.test(e.text)))) return 'ignored'
      const key = requestKey(config.team,e)
      if (!e.text && !e.files?.length && !e.forwards?.length) return 'received'
      db.exec('begin immediate')
      try {
        const queued = db.prepare('insert or ignore into slack_dm_turns(key,team,pack,thread,channel,ts,root,user,text,created,reaction_pending) values(?,?,?,?,?,?,?,?,?,?,?)')
          .run(key,...scope,e.channel,e.ts,e.root,e.user,e.text,Date.now(),Number(channel)).changes > 0
        if (queued && e.files?.length)
          db.prepare('insert into slack_dm_images values(?,?)').run(key,JSON.stringify(e.files))
        if (queued && e.forwards?.length)
          db.prepare('insert into slack_dm_forwards values(?,?)').run(key,JSON.stringify(e.forwards))
        db.exec('commit')
        return queued ? 'queued' : 'ignored'
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    },
    queued() { return (db.prepare(`select t.*,i.files media,f.quotes from slack_dm_turns t
      left join slack_dm_images i on t.key=i.key left join slack_dm_forwards f on t.key=f.key
      where ${where} and origin is null and (? is null or user=?) order by created limit 8`)
      .all(...scope,pinnedUser??null,pinnedUser??null) as (Turn & {media:string | null; quotes:string | null})[])
      .map(({ media, quotes,...turn }) => ({...turn,...(media && {files:JSON.parse(media) as string[]}),
        ...(quotes && {forwards:slackForwardsInput.parse(JSON.parse(quotes))})})) },
    accepted(key: string, origin: string) {
      db.exec('begin immediate')
      try {
        db.prepare(`update slack_dm_turns set origin=?,text='',reaction_pending=
          case when ?='' then 0 when channel like 'D%' then 1 else reaction_pending end
          where key=? and origin is null`).run(origin,origin,key)
        db.prepare('delete from slack_dm_images where key=?').run(key)
        db.prepare('delete from slack_dm_forwards where key=?').run(key)
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    },
    pendingReactions(channel?: string) {
      return db.prepare(`select key,channel,ts from slack_dm_turns where ${where} and reaction_pending=1 and created>?
        and (channel=? or (? is null and channel like 'D%' and user=?)) order by created limit 8`)
        .all(...scope,Date.now()-3*86_400_000,channel ?? null,channel ?? null,current() ?? '') as Pick<Turn,'key'|'channel'|'ts'>[]
    },
    finishReaction(key: string) {
      db.prepare(`update slack_dm_turns set reaction_pending=0 where ${where} and key=?`).run(...scope,key)
    },
    channelOrigin(channel:string,root:string,origin:string) {
      return db.prepare(`select * from slack_dm_turns where ${where} and channel=? and root=? and origin=?`)
        .get(...scope,channel,root,origin) as Turn | undefined
    },
    recent(channel?: string) {
      return db.prepare(`select * from slack_dm_turns where ${where} and origin!='' and created>?
        and channel like ? and (? is null or user=?) order by created desc limit 64`)
        .all(...scope,Date.now()-3*86_400_000,channel ?? 'D%',pinnedUser??null,pinnedUser??null) as Turn[]
    },
    threadOrigins(turn: Turn) {
      return db.prepare(`select origin from slack_dm_turns where ${where} and channel=? and root=? and user=? and origin!=''
        order by created desc limit 64`).all(...scope,turn.channel,turn.root,turn.user).map(row => String(row.origin))
    },
    threadRootOrigin(turn: Turn) {
      if (turn.root === turn.ts) return
      return db.prepare(`select origin from slack_dm_turns where ${where} and channel=? and ts=? and user=? and origin!=''`)
        .get(...scope,turn.channel,turn.root,turn.user)?.origin
    },
    deliveredQuestions(turn: Turn, origins: string[]) {
      if (!origins.length) return []
      return db.prepare(`select event from slack_dm_questions
        where delivered<=? and origin in (select value from json_each(?))
        order by delivered desc limit 64`).all(turn.created,JSON.stringify(origins)).map(row => String(row.event))
    },
    questionDelivered(reply: Reply) {
      db.prepare('insert or ignore into slack_dm_questions values(?,?,?)').run(reply.id,reply.origin,Date.now())
    },
    nextPart(event: string) {
      const row = db.prepare(`select c.next_part from slack_dm_posts p
        left join slack_dm_post_progress c on c.event=p.event where p.event=?`).get(event)
      return row ? row.next_part as number | null : 0
    },
    reserve(event: string, part = 0) {
      if (part === 0 && db.prepare('insert or ignore into slack_dm_posts values(?,?)').run(event,Date.now()).changes) return true
      return db.prepare('delete from slack_dm_post_progress where event=? and next_part=?').run(event,part).changes > 0
    },
    advance(event: string, part: number) {
      db.prepare(`insert into slack_dm_post_progress values(?,?)
        on conflict(event) do update set next_part=excluded.next_part`).run(event,part)
    },
    channelReceipt(event: string, channel: string) {
      return db.prepare('select ts from slack_channel_delivery where event=? and channel=? and part=0')
        .get(event,channel)?.ts as string | undefined
    },
    channelPost(event: string, part: number) {
      return db.prepare('select channel,ts from slack_channel_delivery where event=? and part=?')
        .get(event,part) as {channel:string;ts:string} | undefined
    },
    reservePost(event: string, part: number) {
      return db.prepare('insert or ignore into slack_channel_posts values(?,?,?)').run(event,part,Date.now()).changes===1
    },
    releasePost(event: string, part: number) {
      db.prepare('delete from slack_channel_posts where event=? and part=?').run(event,part)
    },
    hasChannelDelivery(event: string) {
      return !!db.prepare('select 1 from slack_channel_delivery where event=?').get(event)
    },
    channelDelivery(event: string, part: number, channel: string, ts: string) {
      db.prepare('insert or ignore into slack_channel_delivery values(?,?,?,?)').run(event,part,channel,ts)
    },
    uploadReceipt(event:string) {
      return db.prepare('select file,state,started from slack_channel_uploads where event=?').get(event) as UploadReceipt | undefined
    },
    reserveUpload(event:string,file:string) {
      return db.prepare("insert or ignore into slack_channel_uploads values(?,?,'pending',?)")
        .run(event,file,Date.now()).changes>0
    },
    finishUpload(event:string,state:'confirmed'|'rejected') {
      db.prepare('update slack_channel_uploads set state=? where event=?').run(state,event)
    },
    close() { db.close() },
  }
}

class SlackRejected extends Error {
  readonly method: string
  readonly code?: string
  readonly retryAfter: number
  constructor(method: string, code?: string, retryAfter = 0) {
    super('Slack rejected ' + method)
    this.method = method
    this.code = code
    this.retryAfter = Number.isFinite(retryAfter) ? retryAfter : 0
  }
}

export function slackBridge(dir: string, command: Command, allowed: () => boolean, chief = false) {
  const name = chief ? 'chief-slack' : 'slack'
  const path = join(dir,name+'.json')
  const unavailable = {outbound:undefined, ownerChannel:undefined, alertWatch:undefined, directMessage:undefined, messageAction:undefined, channelPost:undefined, resolveReportChannel:undefined, changed() {}, close() {}}
  if (!existsSync(path)) return unavailable
  let config: SlackConfig, bot: string, app: string, pinnedUser: string | undefined
  const privateText = (file: string) => {
    const full = join(dir,file)
    if (statSync(full).mode & 0o077) throw Error('Slack credentials must be private')
    return readFileSync(full,'utf8').trim()
  }
  try {
    const raw = JSON.parse(privateText(name+'.json'))
    if (chief) {
      const owner = chiefSlackConfig.parse(raw)
      pinnedUser = owner.user
      config = {team:owner.team,pack:commandCenterPack,thread:commandCenterPack,pairingHash:'0'.repeat(64),pairingExpires:0}
    } else config = configSchema.parse(raw)
    bot = privateText(name+'-bot-token')
    app = privateText(name+'-app-token')
    if (!bot.startsWith('xoxb-') || !app.startsWith('xapp-')) throw Error('Invalid Slack credentials')
    if (chief && ['bot','app'].some(kind=>existsSync(join(dir,'slack-'+kind+'-token')) &&
        privateText('slack-'+kind+'-token')===(kind==='bot'?bot:app)))
      throw Error('Chief needs a dedicated Slack app.')
  } catch { log(`${name}.configuration_failed`); return unavailable }
  const file = join(dir,'server.sqlite')
  const inbox = slackInbox(file,config,pinnedUser)
  const source = chief ? 'slack:'+config.team+':'+pinnedUser : undefined
  let socket: WebSocket | undefined
  let botUser: string | undefined, botScopes: string[] | undefined
  let verifiedChannel: SlackConfig['channel'], reportBotId: string | undefined
  let closed = false, running = false, opening = false, authorized = false, dirty = true, flushFailures = 0, flushRetryAt = 0
  let nextConnect = 0
  let retryDelay = 1000
  const dmReactions = reactionQueue(), channelReactions = reactionQueue()
  const abort = new AbortController()
  let canReact = true, canReadFiles = true
  let canReadThread = false
  const receipts = new Map<string,Promise<void>>()
  const receiptKey = (e: ReactionTarget) => e.channel+':'+e.ts
  function activeChannel() {
    if (!verifiedChannel) return
    try {
      const current = configSchema.parse(JSON.parse(privateText(name+'.json')))
      if (current.team===config.team && current.pack===config.pack && current.thread===config.thread &&
          JSON.stringify(current.channel)===JSON.stringify(verifiedChannel)) return verifiedChannel
    } catch { /* The channel policy is unavailable. */ }
  }
  async function api(method: string, token: string, args: Record<string,string | boolean | object> = {}, timeout = 8_000, signal?:AbortSignal) {
    const url = new URL('https://slack.com/api/' + method)
    const read = method === 'conversations.list' || method === 'files.info' || method === 'files.list' || method === 'conversations.replies' || method === 'conversations.history' || method === 'conversations.info'
    const json = method === 'chat.update' || method === 'chat.delete' || method === 'reactions.remove' || method === 'chat.postMessage' || method === 'reactions.add' || method === 'files.completeUploadExternal' || method === 'conversations.open'
    if (read) for (const [key,value] of Object.entries(args)) url.searchParams.set(key,String(value))
    const response = await fetch(url.href, {
      method:read ? 'GET' : 'POST',
      redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':json ? 'application/json' : 'application/x-www-form-urlencoded'},
      body:read ? undefined : json ? JSON.stringify(args) : new URLSearchParams(Object.entries(args).map(([key,value])=>[key,String(value)])),
      signal:AbortSignal.any([abort.signal,AbortSignal.timeout(timeout),...(signal ? [signal] : [])]),
    })
      const result = await response.json() as { ok?: boolean; team_id?: string; user_id?: string; bot_id?: string; url?: string; error?: string; file?: unknown; file_id?: string; upload_url?: string; files?: unknown; messages?: unknown; content?: unknown; channel?:unknown; ts?:string }
    if (!result.ok) {
      if (response.status>=500 || result.ok!==false) throw Error('Slack response uncertain')
      throw new SlackRejected(method, result.error, Number(response.headers.get('retry-after')) * 1000 || 0)
    }
    return {...result, scopes:response.headers.get('x-oauth-scopes')?.split(',').map(scope=>scope.trim())}
  }
  const reportOrigin = () => {
    const policy = activeChannel()
    if (chief || !authorized || closed || !allowed() || !policy) return
    try {
      if (privateText(name+'-bot-token')!==bot || privateText(name+'-app-token')!==app) return
    } catch { return }
    return {team:config.team,thread:config.thread,channel:policy.id,app:policy.app,bot:policy.bot,botId:reportBotId,channelName:policy.name}
  }
  const {resolveReportChannel,flushPageReports} = slackReportBridge({
    pack:config.pack,reportOrigin,command,
    api:(method,args,signal)=>api(method,bot,args,8000,signal),
    savedReceipt:(key,channel)=>inbox.channelReceipt(key,channel),
    saveReceipt:(key,channel,ts)=>inbox.channelDelivery(key,0,channel,ts),
    classify:error=>error instanceof SlackRejected ? error : undefined,
    closed:()=>closed,onFailure:()=>log(`${name}.delivery_failed`),
  })
  async function directMessage(args:Record<string,unknown>, signal:AbortSignal) {
    const {scope,input} = z.object({
      scope:z.object({team:configSchema.shape.team,home:z.uuid(),key:z.uuid(),origin:z.uuid()}).optional(),
      input:z.union([
        z.object({to:z.string().trim().min(1).max(254), text:z.string().trim().min(1).max(3000)}),
        z.object({self:z.literal(true), text:z.string().trim().min(1).max(3000)}),
      ]),
    }).parse(args)
    const canSend = () => !chief && authorized && !closed && allowed() && !signal.aborted && args.pack===config.pack &&
      (!scope || scope.team===config.team && scope.home===config.thread && inbox.ownerRequest(scope.key,scope.origin))
    if (!canSend()) return {failure:'The Pack’s Slack connection is unavailable.'}
    try {
      let user: string | undefined
      if ('self' in input) {
        user = inbox.ownerUser()
        if (!user) return {failure:'Slack hasn’t paired the owner yet. Send the Slack app one direct message to pair, then try again.'}
      } else if (/^U[A-Z0-9]{6,15}$/.test(input.to)) user = input.to
      else {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.to)) return {failure:'Give a Slack member ID (U…) or their work email.'}
        const found = await api('users.lookupByEmail',bot,{email:input.to},8_000,signal) as unknown as {user?:{id?:string;deleted?:boolean;is_bot?:boolean}}
        if (!found.user?.id || found.user.deleted || found.user.is_bot) return {failure:'No active Slack member uses that email.'}
        user = found.user.id
      }
      const paired = 'self' in input ? [...new Set(inbox.connectedDMs().filter(dm=>dm.user===user).map(dm=>dm.channel))] : []
      const channel = paired.length===1 ? paired[0]
        : (await api('conversations.open',bot,{users:user},8_000,signal) as unknown as {channel?:{id?:string}}).channel?.id
      if (!channel || !/^D[A-Z0-9]+$/.test(channel)) throw Error('Slack did not open a direct message.')
      if (!canSend()) return {failure:'The Pack’s Slack connection is unavailable. Nothing was sent.'}
      if ('self' in input && inbox.ownerUser()!==user) return {failure:'The Slack owner pairing changed. Nothing was sent.'}
      const response = await api('chat.postMessage',bot,{channel,text:input.text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'),
        ...slackPreviews(input)},8_000,signal)
      if (response.channel!==channel || !response.ts || !/^\d+\.\d+$/.test(response.ts)) throw Error('Slack receipt did not match the conversation.')
      recordAuthorship(channel,response.ts)
      return {user,channel,ts:response.ts}
    } catch (error) {
      if (error instanceof SlackRejected) {
        if (error.code==='not_allowed_token_type') return {failure:'Slack rejected the token type. Ask the Slack app manager to verify the existing connection uses the bot token for this workspace. Do not change agent grants.'}
        if (error.code==='missing_scope') {
          const scope = error.method==='conversations.open' ? 'im:write' : error.method==='chat.postMessage' ? 'chat:write' : 'users:read.email and users:read'
          return {failure:`Slack rejected ${error.method}. Ask the Slack app manager to verify ${scope} on the installed bot in this workspace. If missing and approved, reinstall the same app with the required scope and refresh its credential securely. Do not change agent grants.`}
        }
        if (error.code==='users_not_found') return {failure:'No Slack member uses that email.'}
        if (error.code==='cannot_dm_bot' || error.code==='user_disabled') return {failure:'That Slack member can’t receive direct messages.'}
        return {failure:'Slack refused the message ('+(error.code ?? 'unknown')+').'}
      }
      throw error
    }
  }
  const currentBot = () => botUser ? {team:config.team, pack:config.pack, thread:config.thread, user:botUser, bot:reportBotId, scopes:botScopes} : undefined
  function recordAuthorship(channel:string, ts:string, parent?:string) {
    const identity = currentBot()
    if (!closed && !chief && identity) inbox.actions.authored(slackIdentity(identity),channel,ts,parent)
  }
  function currentConnection(){
    try {
      const current = configSchema.parse(JSON.parse(privateText(name+'.json')))
      return current.team===config.team && current.pack===config.pack && current.thread===config.thread &&
        JSON.stringify(current.channel)===JSON.stringify(config.channel) && (!config.channel || verifiedChannel) &&
        privateText(name+'-bot-token')===bot && privateText(name+'-app-token')===app
    } catch { return false }
  }
  async function messageAction(args:Record<string,unknown>, signal:AbortSignal) {
    const identity = currentBot()
    const scope = z.object({team:configSchema.shape.team,home:z.uuid(),key:z.uuid(),origin:z.uuid()}).optional().parse(args.scope)
    const eligible = () => !chief && authorized && !closed && allowed() && !signal.aborted && args.pack===config.pack &&
      botUser===identity?.user && !!currentConnection() &&
      (!scope || scope.team===config.team && scope.home===config.thread && inbox.ownerRequest(scope.key,scope.origin))
    if (!identity || !eligible()) return {failure:'The Pack’s Slack connection is unavailable.'}
    return slackAction({request:args.request,input:args.input},{
      identity,ledger:inbox.actions,allowed:eligible,signal:AbortSignal.any([signal,abort.signal]),
      api:async(method,fields)=>{
        if (!eligible()) throw Error('Slack access changed')
        return api(method,bot,fields,8000,signal)
      },
      rejection:e=>e instanceof SlackRejected ? e.code ?? 'unknown' : undefined,
    })
  }
  async function channelPost(args:Record<string,unknown>, signal:AbortSignal) {
    const {scope,input} = z.object({
      scope:z.object({team:configSchema.shape.team,home:z.uuid(),key:z.uuid(),origin:z.uuid()}).optional(),
      input:z.object({request:z.uuid(),channel:z.string().trim().min(1).max(81),text:z.string().trim().min(1).max(3000)}),
    }).parse(args)
    const canSend = () => !chief && authorized && !closed && allowed() && !signal.aborted && args.pack===config.pack &&
      (!scope || scope.team===config.team && scope.home===config.thread && inbox.ownerRequest(scope.key,scope.origin))
    if (!canSend()) return {failure:'The Pack’s Slack connection is unavailable. Nothing was posted.'}
    const wanted = input.channel.replace(/^#/,'')
    const policy = config.channel
    const isId = /^[CG](?=[A-Z]*\d)[A-Z0-9]{8,}$/.test(wanted)
    const name = wanted.toLowerCase()
    const known = [policy && {id:policy.id,name:policy.name},policy?.notes,
      policy?.sentry && {id:policy.sentry.id,name:'alerts-'+policy.sentry.environment}].find(item=>item?.name===name)?.id
    // The app cannot list channels without another scope, but Slack resolves a name it is given.
    const target = isId ? wanted : known ?? '#'+name
    const label = isId ? wanted : '#'+name
    const event = 'post/'+sha(JSON.stringify([input.request,target,input.text]))
    const link = (channel:string,ts:string) => 'https://app.slack.com/archives/'+channel+'/p'+ts.replace('.','')
    const parts = slackReplyParts(input.text)
    if (!parts.length) return {failure:'The message has no text to post.'}
    let first = inbox.channelPost(event,0)
    let posted = false
    for (const [index,part] of parts.entries()) {
      if (inbox.channelPost(event,index)) continue
      if (!inbox.reservePost(event,index))
        return {failure:'Slack never confirmed this same message in '+label+', so it may already be there. Check the channel before posting it again.'}
      if (!canSend()) { inbox.releasePost(event,index); return {failure:'The Pack’s Slack connection changed. '+(first ? 'Only the first part was posted: '+link(first.channel,first.ts) : 'Nothing was posted.')} }
      try {
        const response = await api('chat.postMessage',bot,{channel:first?.channel ?? target,...(first && {thread_ts:first.ts}),
          ...part,...slackPreviews(part),parse:'none',mrkdwn:false},8_000,signal)
        const ts = String(response.ts), channel = String(response.channel)
        if (!slackTimestamp.safeParse(ts).success || !slackChannelId.safeParse(channel).success || first && first.channel!==channel || (isId || known) && channel!==target)
          throw Error('Slack receipt did not match the channel.')
        recordAuthorship(channel,ts,first?.ts)
        inbox.channelDelivery(event,index,channel,ts)
        first ??= {channel,ts}
        posted = true
      } catch (error) {
        const partial = first ? ' Only part of it was posted: '+link(first.channel,first.ts) : ''
        if (!(error instanceof SlackRejected))
          return {failure:'Slack did not confirm the post in '+label+', so it may already be there. Check the channel before posting it again.'+partial}
        inbox.releasePost(event,index)
        if (error.code==='channel_not_found') return {failure:'Slack has no channel '+label+' that this app can see. Check the name, or invite the app to it if it is private.'}
        if (error.code==='not_in_channel') return {failure:'The Slack app is not in '+label+'. Someone in the channel can add it with /invite.'}
        if (error.code==='is_archived') return {failure:label+' is archived.'}
        return {failure:'Slack refused the post ('+(error.code ?? 'unknown')+').'+partial}
      }
    }
    return {channel:first!.channel,ts:first!.ts,permalink:link(first!.channel,first!.ts),duplicate:!posted}
  }
  const pausedFile = join(dir,name+'-alerts-paused.json')
  const alertsPaused = () => {
    try { return z.object({at:z.number()}).parse(JSON.parse(readFileSync(pausedFile,'utf8'))).at }
    catch { return existsSync(pausedFile) ? 0 : undefined }
  }
  function alertWatch(args:Record<string,unknown>) {
    const {pack,action} = z.object({pack:z.uuid(),action:z.enum(['status','pause','resume'])}).parse(args)
    const policy = config.channel?.sentry
    if (pack!==config.pack || !policy) return {failure:'This Pack has no Slack alert watch configured.'}
    if (action==='pause' && alertsPaused()===undefined) writeFileSync(pausedFile,JSON.stringify({at:Date.now()}),{mode:0o600})
    if (action==='resume') rmSync(pausedFile,{force:true})
    const since = alertsPaused()
    if (action!=='status') log(`${name}.alert_watch_${since===undefined ? 'resumed' : 'paused'}`)
    return {channel:'#alerts-'+policy.environment,id:policy.id,paused:since!==undefined,...(since ? {since:new Date(since).toISOString()} : {})}
  }
  async function ownerChannel(args:Record<string,unknown>, signal:AbortSignal) {
    const {scope,input} = z.object({
      scope:z.object({team:configSchema.shape.team,home:z.uuid(),key:z.uuid(),origin:z.uuid()}),
      input:z.object({
        action:z.enum(['latest_alert','react_to_latest_alert']),
        channel:z.string(),emoji:z.string().regex(/^[a-z0-9_+-]{1,60}$/).optional(),
      }),
    }).parse(args)
    const active = activeChannel()
    const policy = active?.sentry
    const eligible = () => !chief && authorized && !closed && allowed() && !signal.aborted &&
      args.pack===config.pack && scope.team===config.team && scope.home===config.thread &&
      !!active && activeChannel()===active && inbox.ownerRequest(scope.key,scope.origin)
    if (!eligible() || !policy)
      return {failure:'The paired Slack connection or configured alert channel is unavailable.'}
    const channel = input.channel.replace(/^#/,'')
    if (channel!==policy.id && channel!=='alerts-'+policy.environment)
      return {failure:'Use the configured Slack alert channel #alerts-'+policy.environment+'.'}
    const emoji = input.action==='react_to_latest_alert' ? input.emoji : undefined
    if (input.action==='react_to_latest_alert' && (!emoji || !canReact))
      return {failure:'A Slack reaction needs an emoji name and reactions:write access.'}
    const history = async (filters:Record<string,string|boolean>) => {
      const result = await api('conversations.history',bot,{channel:policy.id,...filters},8_000,signal)
      if (!Array.isArray(result.messages)) throw Error('Slack history was unavailable')
      return result.messages
    }
    const parseAlert = (message:Record<string,unknown>) => slackSentryAlert({
      type:'events_api',payload:{team_id:scope.team,api_app_id:active.app,event:{...message,channel:policy.id}},
    },scope.team,active.app,policy)
    let target = emoji ? inbox.ownerReaction(scope.key) : undefined
    try {
      if (!target) {
        const alert = (await history({limit:'30'})).map(parseAlert).find(Boolean)
        if (!alert) return {failure:'No verified Sentry alert appeared in the latest 30 Slack channel messages.'}
        if (!eligible()) return {failure:'The Slack owner pairing or channel permission changed during the lookup.'}
        target = emoji ? inbox.reserveOwnerReaction(scope.key,alert,emoji) :
          {...alert,emoji:'',summary:alert.text}
      }
    } catch (error) {
      return {failure:error instanceof SlackRejected
        ? 'Slack refused alert history ('+(error.code ?? 'unknown')+').' : 'Slack alert history could not be verified.'}
    }
    if (target.channel!==policy.id || emoji && target.emoji!==emoji)
      return {failure:'This owner request already reserved a different Slack reaction. Start a new request for a different reaction.'}
    const permalink = 'https://app.slack.com/archives/'+target.channel+'/p'+target.ts.replace('.','')+
      (target.root!==target.ts ? '?thread_ts='+target.root+'&cid='+target.channel : '')
    if (!eligible()) return {failure:'The Slack owner pairing or channel permission changed during the lookup.'}
    const receipt = {channel:target.channel,ts:target.ts,permalink,summary:target.summary}
    if (!emoji) return {...receipt,reacted:false}
    const pinned = target
    const matches = (message:any) => message?.ts===pinned.ts && Array.isArray(message.reactions) &&
      message.reactions.some((reaction:any)=>reaction?.name===emoji && reaction.users?.includes(active.bot))
    // Check the reserved message first. This also covers a previous response lost after Slack accepted the reaction.
    const readback = () => history({latest:pinned.ts,inclusive:true,limit:'1'}).then(messages=>messages.some(matches))
    if (await readback().catch(()=>false)) return {...receipt,reacted:true,emoji}
    if (!eligible()) return {failure:'The Slack owner pairing or channel permission changed before adding the reaction.'}
    try {
      await api('reactions.add',bot,{channel:pinned.channel,timestamp:pinned.ts,name:emoji},8_000,signal)
      return {...receipt,reacted:true,emoji}
    } catch (error) {
      if (error instanceof SlackRejected && error.code==='already_reacted') return {...receipt,reacted:true,emoji}
      if (eligible() && await readback().catch(()=>false)) return {...receipt,reacted:true,emoji}
      return {failure:'Slack did not confirm the reaction on '+permalink+
        (error instanceof SlackRejected && error.code ? ' ('+error.code+').' : '.')}
    }
  }

  const post = (e: Incoming, message: { text: string; blocks?: ReturnType<typeof slackReplyParts>[number]['blocks'] }) => api('chat.postMessage',bot,{
    channel:e.channel, thread_ts:e.root, ...message, ...slackPreviews(message), parse:'none', mrkdwn:false,
  })

  async function postReply(e: Incoming, part: ReturnType<typeof slackReplyParts>[number], resultGuard?:()=>Promise<boolean>) {
    try { return await post(e,part) }
    catch (error) {
      if (!(error instanceof SlackRejected) || !['invalid_blocks', 'invalid_blocks_format'].includes(error.code ?? '')) throw error
      if (closed || !allowed()) throw error
      if (resultGuard && !await resultGuard()) throw Error('Slack result access changed before fallback delivery')
      return await post(e,{ text: part.text })
    }
  }
  async function deliverReport(turn: Turn, reply: Report) {
    const eligible = () => !closed && allowed() && !!activeChannel() &&
      (!turn.channel.startsWith('D') || inbox.ownerRequest(turn.key,reply.origin))
    if (!eligible()) return 'unavailable'
    const prior = inbox.uploadReceipt(reply.id)
    if (prior?.state==='confirmed') return 'confirmed'
    if (prior?.state==='rejected') return 'unavailable'
    try {
      if (prior) {
        const {file} = await api('files.info',bot,{file:prior.file},4000)
        const shares = z.object({
          id:z.literal(prior.file),
          shares:z.record(z.string(),z.record(z.string(),z.array(
            z.object({ts:slackTimestamp,thread_ts:slackTimestamp.optional()}),
          ))).optional(),
        }).parse(file).shares
        if (Object.values(shares ?? {}).some(group=>group[turn.channel]?.some(share=>share.thread_ts===turn.root))) {
          inbox.finishUpload(reply.id,'confirmed')
          return 'confirmed'
        }
        if (Date.now()-prior.started<30_000) return 'pending'
        return 'uncertain'
      }
      if (Buffer.byteLength(reply.file.text)>2*1024*1024) return 'unavailable'
      const bytes = reply.file.name.endsWith('.pdf') ? await councilReportPdf(reply.file.text) : Buffer.from(reply.file.text)
      if (!bytes.length || bytes.length>2*1024*1024) return 'unavailable'
      const slot = await api('files.getUploadURLExternal',bot,{filename:reply.file.name,length:String(bytes.length)})
      const id = slot.file_id
      const url = new URL(slot.upload_url ?? '')
      if (!id || !fileId.test(id) || url.origin!=='https://files.slack.com' || url.username || url.password)
        return 'unavailable'
      if (!eligible()) return 'unavailable'
      const response = await fetch(url.href,{
        method:'POST',redirect:'error',headers:{'content-type':'application/octet-stream'},body:new Uint8Array(bytes),
        signal:AbortSignal.any([abort.signal,AbortSignal.timeout(8000)]),
      })
      if (!response.ok) return 'unavailable'
      if (!eligible() || !inbox.reserveUpload(reply.id,id)) return 'pending'
      const result = await api('files.completeUploadExternal',bot,{
        files:[{id,title:reply.file.name}],channel_id:turn.channel,thread_ts:turn.root,
      })
      if (!closed && !reply.file.name.endsWith('.pdf') && Array.isArray(result.files) && result.files.some(file=>file?.id===id)) {
        inbox.finishUpload(reply.id,'confirmed')
        return 'confirmed'
      }
      return 'pending'
    } catch (error) {
      if (closed) return 'pending'
      if (!prior && error instanceof SlackRejected) {
        inbox.finishUpload(reply.id,'rejected')
        return 'unavailable'
      }
      return inbox.uploadReceipt(reply.id)
        ? prior && Date.now()-prior.started>=30_000 ? 'uncertain' : 'pending'
        : 'unavailable'
    }
  }

  async function deliver(turn: Incoming, event: string, text: string, question?: Reply, resultGuard?:()=>Promise<boolean>) {
    const start = inbox.nextPart(event)
    if (start === null) return true
    const parts = slackReplyParts(text)
    for (let index = start; index < parts.length; index++) {
      if (closed || !allowed() || resultGuard && !await resultGuard() || !inbox.reserve(event,index)) return false
      try {
        const receipt = await postReply(turn,parts[index],resultGuard)
        if (slackChannelId.safeParse(turn.channel).success) {
          if (receipt.channel !== turn.channel || !receipt.ts || !slackTimestamp.safeParse(receipt.ts).success)
            throw Error('Slack delivery receipt is uncertain')
          if (!closed) inbox.channelDelivery(event,index,receipt.channel,receipt.ts)
        }
      }
      catch (error) {
        // A lost response might mean Slack posted this part. Only reopen an explicit rejection.
        if (!closed && error instanceof SlackRejected) { inbox.advance(event,index); dirty = true }
        if (!closed) log(`${name}.delivery_failed`)
        return false
      }
      if (!closed && index + 1 < parts.length) inbox.advance(event,index + 1)
    }
    if (!closed && question) inbox.questionDelivered(question)
    return true
  }

  function react(event: ReactionTarget, pending?: {key:string;queue:ReturnType<typeof reactionQueue>}) {
    if (closed || !canReact || !allowed() || pending && pending.queue.next>Date.now()) return
    const key = receiptKey(event)
    const previous = receipts.get(key)
    if (previous) return previous
    const finish = () => {
      if (closed || !pending) return
      inbox.finishReaction(pending.key)
      if (pending.queue.next<=Date.now()) pending.queue.delay = 2000
    }
    const receipt = api('reactions.add',bot,{channel:event.channel,timestamp:event.ts,name:'eyes'},pending?.queue===dmReactions ? 8_000 : 2_000)
      .then(finish)
      .catch(error => {
        if (closed) return
        const code = error instanceof SlackRejected ? error.code : undefined
        // Slack deduplicates reactions by bot, emoji and message even after a lost response.
        if (code==='already_reacted' || pending && ['message_not_found','not_reactable','thread_locked','channel_not_found'].includes(code ?? ''))
          return finish()
        if (code==='missing_scope') {
          canReact = false
          log(`${name}.reactions_scope_missing`)
          return
        }
        if (pending) {
          const retryAfter = error instanceof SlackRejected ? error.retryAfter : 0
          pending.queue.next = Math.max(pending.queue.next,Date.now()+Math.max(pending.queue.delay,retryAfter))
          pending.queue.delay = Math.min(pending.queue.delay*2,60_000)
        }
        log(`${name}.reaction_failed`)
      })
      .finally(() => receipts.delete(key))
    receipts.set(key,receipt)
    return receipt
  }

  async function slackFile(file: string) {
    if (!fileId.test(file)) throw Error('Invalid Slack file reference.')
    return z.object({
      id:z.literal(file), size:z.number().int().positive(),
      name:z.string().optional(), mimetype:z.string().max(200),
      is_external:z.boolean().optional(), url_private:z.string().optional(), url_private_download:z.string().optional(),
    }).parse((await api('files.info',bot,{file})).file)
  }

  async function downloadSlackFile(metadata: Awaited<ReturnType<typeof slackFile>>, limit: number) {
    const url = new URL(metadata.url_private_download ?? metadata.url_private ?? '')
    if (metadata.size>limit || metadata.is_external || url.origin!=='https://files.slack.com' || url.username || url.password)
      throw Error('Slack file must be hosted by Slack and within the upload limit.')
    if (closed || !allowed()) throw Error('Slack access is unavailable.')
    const response = await fetch(url.href,{
      headers:{authorization:'Bearer '+bot},redirect:'error',
      signal:AbortSignal.any([abort.signal,AbortSignal.timeout(8_000)]),
    })
    if (!response.ok || !response.body) throw Error('Slack file download failed.')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const {done,value} = await reader.read()
      if (done) break
      size += value.byteLength
      if (size>limit) {
        await reader.cancel()
        throw Error('Slack file exceeds the upload limit.')
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  }

  async function readSlackFiles(ids: string[], preserveDocuments = false,limit=slackAttachmentLimit,forwards?:SlackForwards):Promise<{files:NonNullable<SlackChannelInput['files']>;images:ConnectorImage[];documents?:SlackChannelInput['documents']}> {
    const images: ConnectorImage[] = []
    const files: NonNullable<SlackChannelInput['files']> = []
    const attribution = (id:string) => {
      const forwardedFrom = forwards?.flatMap((forward,index)=>forward.fileIds?.includes(id) ? [index+1] : []) ?? []
      return forwardedFrom.length ? {forwardedFrom} : {}
    }
    if (!canReadFiles) return {files:ids.slice(0,limit).map((id,index)=>({name:'Slack attachment '+(index+1),status:'Slack file access is unavailable.',...attribution(id)})),images}
    const documents: NonNullable<SlackChannelInput['documents']> = []
    let documentBudget = uploadLimits.total
    const documentLimit = 12 * 1024 * 1024
    let imageBudget = uploadLimits.total
    let textBudget = slackAttachmentTextLimit
    type Source = NonNullable<SlackChannelInput['files']>[number] & {
      data?:Buffer
      extension?:NonNullable<ReturnType<typeof imageExtension>>
      pdf?:Buffer
    }
    const sources = await Promise.all(ids.slice(0,limit).map(async (id,index):Promise<Source> => {
      let name = 'Slack attachment '+(index+1)
      try {
        const file = await slackFile(id)
        name = scrub(file.name ?? '').replace(/[\x00-\x1f\x7f]/g,'').trim().slice(0,200) || name
        if (file.is_external) return {name,status:'Slack shared an external file. Use its separately authorized source.'}
        const isImage = ['image/png','image/jpeg','image/gif','image/webp'].includes(file.mimetype)
        const limit = isImage ? uploadLimits.each : documentLimit
        if (file.size>limit) return {name,status:'This attachment exceeds Wolfpack’s Slack file limit.'}
        const data = await downloadSlackFile(file,limit)
        if (!isImage) return {name,...await readSlackDocument(name,file.mimetype,data,abort.signal),
          ...(preserveDocuments && file.mimetype==='application/pdf' && name.length<=160 && data.length<=uploadLimits.each && data.subarray(0,5).toString()==='%PDF-' && {pdf:data})}
        const extension = imageExtension(data)
        if (!extension) return {name,status:'Slack did not return a readable image.'}
        return {name,data,extension}
      } catch (error) {
        if (error instanceof SlackRejected && error.code==='missing_scope') canReadFiles = false
        return {name,status:'Wolfpack could not open this Slack attachment.'}
      }
    }))
    for (const [index,{data,extension,pdf,...source}] of sources.entries()) {
      const file = {...source,...attribution(ids[index])}
      if (pdf && pdf.length<=documentBudget) {
        documentBudget -= pdf.length
        documents.push({name:file.name,bytes:pdf.toString('base64')})
      }
      if (data && extension) {
        if (data.length>imageBudget || images.length===uploadLimits.count) {
          files.push({...file,status:'This image exceeds the remaining image limit for the request.'})
          continue
        }
        imageBudget -= data.length
        images.push({name:`slack-image.${extension}`,bytes:data.toString('base64')})
        files.push({...file,image:images.length})
      } else if (file.text) {
        if (!textBudget) {
          files.push({...file,text:undefined,truncated:undefined,status:'This file exceeds the remaining document context for the request.'})
          continue
        }
        files.push({...file,text:file.text.slice(0,textBudget),truncated:file.truncated || file.text.length>textBudget})
        textBudget = Math.max(0,textBudget-file.text.length)
      } else {
        files.push(file)
      }
    }
    if (ids.length>limit) files.push({name:'Additional Slack attachments',status:'Send these in another tagged reply to review them.'})
    return {files,images,...(documents.length && {documents})}
  }

  async function readChannelThread(turn: Turn) {
    try {
      const result = await api('conversations.replies',bot,{
        channel:turn.channel,ts:turn.root,latest:turn.ts,limit:'8',
      },3000)
      const messages = Array.isArray(result.messages) ? result.messages.filter(message=>
        (message?.ts===turn.root || message?.thread_ts===turn.root) &&
        slackTimestamp.safeParse(message?.ts).success && message.ts!==turn.ts &&
        !message.bot_id && slackUser.safeParse(message.user).success && message.user!==verifiedChannel?.bot,
      ).slice(0,8) : []
      const threadContext = messages.flatMap(message=>typeof message.text==='string' && message.text.trim()
        ? [{from:message.user,text:scrub(message.text).slice(0,1200),ts:message.ts}] : [])
      const rootMessage = messages.find(message=>message.ts===turn.root)
      const rootFiles = rootMessage ? slackFileIds(rootMessage) : []
      return {threadContext,rootFiles,rootForwards:slackForwards(rootMessage?.attachments)}
    } catch (error) {
      if (error instanceof SlackRejected && ['missing_scope','not_allowed_token_type'].includes(error.code ?? ''))
        canReadThread = false
      return {}
    }
  }

  async function readChannelNotes(turn: Turn, policy: NonNullable<SlackConfig['channel']>) {
    if (turn.channel!==policy.notes?.id) return {}
    const source = '#'+policy.notes.name
    const date = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(turn.text)?.[1]
    const day = date ? Date.parse(date+'T00:00:00Z') : NaN
    const validDay = Number.isFinite(day) && new Date(day).toISOString().slice(0,10)===date
    const requested = /https:\/\/[a-z0-9.-]+\.slack\.com\/(?:docs\/T[A-Z0-9]+|files\/[UW][A-Z0-9]+)\/(F[A-Z0-9]{1,63})\b/i.exec(turn.text)?.[1]?.toUpperCase()
    const from = Math.floor((validDay ? day-12*3600_000 : Date.now()-14*86_400_000)/1000)
    const to = validDay ? String(Math.floor((day+36*3600_000)/1000)) : undefined
    const noteFile = z.object({
      id:z.string().regex(fileId), title:z.string().max(300), created:z.number().int().positive(),
      mimetype:z.literal('application/vnd.slack-docs'),groups:z.array(slackChannelId).optional(),
    })
    try {
      let candidates: unknown[]
      if (requested) {
        const {file} = await api('files.info',bot,{file:requested},5000)
        const candidate = noteFile.safeParse(file)
        if (!candidate.success || candidate.data.id!==requested || !candidate.data.groups?.includes(turn.channel))
          return {files:[{name:source,status:'The requested canvas was not verified in this private channel.'}]}
        candidates = [candidate.data]
      } else {
        const result = await api('files.list',bot,{
          channel:turn.channel,ts_from:String(from),count:'100',...(to && {ts_to:to}),
        },5000)
        candidates = z.array(z.unknown()).parse(result.files)
      }
      const notes = candidates.flatMap(file=>{
        const item = noteFile.safeParse(file)
        return item.success && /\bHuddle AI notes\b/i.test(item.data.title) ? [item.data] : []
      }).sort((a,b)=>b.created-a.created)
      if (!notes.length) return {files:[{name:source,status:date?'No AI huddle notes found for the requested date.':'No recent AI huddle notes were available.'}]}
      const selected = validDay ? notes.filter(note=>{
        const titleDate = /\b(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/.exec(note.title)
        if (!titleDate) return new Date(note.created*1000).toISOString().slice(0,10)===date
        const [,month,day,year] = titleDate
        return (year.length===2 ? '20'+year : year)+'-'+month.padStart(2,'0')+'-'+day.padStart(2,'0')===date
      }) : notes
      if (!selected.length) return {files:[{name:source,status:'No AI huddle notes found for the requested date.'}]}
      const files = await Promise.all(selected.slice(0,2).map(async note=>{
        const name = scrub(note.title.replace(/&amp;/g,'&').replace(/&lt;#[CG][A-Z0-9]+&gt;/g,source)).slice(0,200)
        const link = 'https://app.slack.com/docs/'+config.team+'/'+note.id
        try {
          if (!activeChannel() || !allowed() || closed) return {name,source:link,status:'The Slack notes grant changed.'}
          const reply = await api('canvases.getContent',bot,{canvas_id:note.id,content_type:'markdown'},5000)
          if (typeof reply.content!=='string' || !reply.content.trim())
            return {name,source:link,status:'Slack returned an empty canvas.'}
          const text = scrub(reply.content.split(/^#{1,6}\s+(?:Huddle\s+)?Transcript\s*$/im)[0])
          const max = Math.floor(slackAttachmentTextLimit/2)
          return {name,source:link,text:text.slice(0,max),truncated:text.length>max}
        } catch {
          return {name,source:link,status:'Slack could not open this notes canvas.'}
        }
      }))
      return {files}
    } catch {
      return {files:[{name:source,status:'Slack did not provide the channel’s AI notes.'}]}
    }
  }

  async function connect() {
    if (closed || !allowed() || opening || socket || nextConnect > Date.now()) return
    opening = true
    try {
      const identity = await api('auth.test',bot)
      if (identity.team_id !== config.team) throw Error('Slack workspace mismatch')
      botUser = identity.user_id
      botScopes = identity.scopes
      const channel = verifiedChannel = config.channel?.bot === identity.user_id ? config.channel : undefined
      if (config.channel && !channel) log(`${name}.configuration_failed`)
      if (identity.scopes) {
        canReact = identity.scopes.includes('reactions:write')
        canReadFiles = identity.scopes.includes('files:read')
        if (!canReact) log(`${name}.reactions_scope_missing`)
        if (!canReadFiles) log(`${name}.files_scope_missing`)
      }
      canReadThread = identity.scopes?.some((scope:string)=>scope==='groups:history' || scope==='channels:history') === true
      reportBotId = /^B[A-Z0-9]+$/.test(identity.bot_id ?? '') ? identity.bot_id : undefined
      authorized = true
      const url = new URL((await api('apps.connections.open',app)).url ?? '')
      if (url.protocol !== 'wss:' || !url.hostname.endsWith('.slack.com') || closed) return
      const ws = new WebSocket(url)
      socket = ws
      const timeout = setTimeout(() => { if (ws.readyState === WebSocket.CONNECTING) ws.close() }, 12_000)
      timeout.unref()
      ws.addEventListener('close', () => {
        clearTimeout(timeout)
        if (socket === ws) socket = undefined
        nextConnect = Date.now() + retryDelay
        retryDelay = Math.min(retryDelay * 2, 60_000)
      })
      ws.addEventListener('error', () => ws.close())
      ws.addEventListener('message', ({ data }) => {
        if (closed || typeof data !== 'string') return
        try {
          const envelope = JSON.parse(data)
          if (envelope.type === 'hello') { retryDelay = 1000; log(`${name}.connected`); return }
          if (envelope.type === 'disconnect') { ws.close(); return }
          const kind = envelope?.payload?.event?.type
          const active = kind==='app_mention' || kind==='message' && verifiedChannel?.sentry &&
            envelope.payload.event.channel===verifiedChannel.sentry.id && alertsPaused()===undefined ? activeChannel() : undefined
          const event = allowed() ? slackDM(envelope,config.team) ?? (active && (
            kind==='app_mention' ? slackChannelMention(envelope,config.team,active)
              : active.sentry && slackSentryAlert(envelope,config.team,active.app,active.sentry)
          )) : undefined
          const outcome = event && inbox.receive(event)
          if (outcome === 'queued') dirty = true
          if (typeof envelope.envelope_id === 'string') ws.send(JSON.stringify({ envelope_id:envelope.envelope_id }))
          if (event && active && outcome==='queued') {
            void react(event,{key:requestKey(config.team,event),queue:channelReactions})
            void flush()
          }
          if (event && (outcome === 'linked' || outcome === 'received')) react(event)
          if (event && outcome === 'linked') {
            void Promise.resolve(receipts.get(receiptKey(event))).then(() => {
              if (!closed && allowed()) return post(event,{text:'Wolfpack is linked. Send a DM here to talk to your Pack.'})
            }).catch(() => log(`${name}.delivery_failed`))
          }
        } catch { log(`${name}.delivery_failed`) }
      })
    } catch { if (!closed) log(`${name}.connection_failed`); nextConnect = Date.now() + retryDelay; retryDelay = Math.min(retryDelay*2,60_000) }
    finally { opening = false }
  }
  async function reactToPendingMessages(channel?: string) {
    const queue = channel ? channelReactions : dmReactions
    if (closed || !authorized || !canReact || !allowed() || queue.running || queue.next > Date.now()) return
    queue.running = true
    try {
      for (const turn of inbox.pendingReactions(channel)) {
        if (closed || !allowed() || !canReact || queue.next>Date.now() || channel && !slackReceivingChannels(activeChannel()).includes(channel)) return
        if (turn.channel===verifiedChannel?.sentry?.id && alertsPaused()!==undefined) continue
        await react(turn,{key:turn.key,queue})
      }
    } catch {
      if (!closed) {
        queue.next = Date.now()+queue.delay
        log(`${name}.reaction_failed`)
      }
    } finally { queue.running = false }
  }
  async function acceptIncoming(action: 'slackDMMessage'|'slackChannelMessage',args: Record<string,unknown>) {
    try { return await command(action,args) }
    catch { if (!closed) { dirty=true; log(`${name}.ingress_failed`) } }
  }
  async function flush() {
    if (closed || !authorized || !allowed() || running || !dirty || Date.now() < flushRetryAt) return
    running = true
    dirty = false
    let failed = false
    try {
      const turns = inbox.queued()
      if (turns.length === 8) dirty = true
      for (const turn of turns) {
        if (closed || !allowed()) return
        if (slackChannelId.safeParse(turn.channel).success) {
          const active = activeChannel()
          if (!active || !slackReceivingChannels(active).includes(turn.channel)) continue
          if (active.sentry?.id===turn.channel) {
            if (alertsPaused()!==undefined) { inbox.accepted(turn.key,turn.key); continue }
            const id = 'sentry-alert/'+turn.key
            if (!await deliver(turn,id,turn.text)) { dirty=true; continue }
            if (!inbox.hasChannelDelivery(id)) {
              // An uncertain reply can only be recovered from the original Slack thread.
              const target = 'https://app.slack.com/archives/'+turn.channel+'/p'+turn.ts.replace('.','')
              try {
                const readback = await api('conversations.replies',bot,{
                  channel:turn.channel,ts:turn.root,oldest:turn.ts,limit:'20',
                },4000)
                const match = Array.isArray(readback.messages) && readback.messages.find(message=>
                  message?.user===active.bot && message.thread_ts===turn.root && slackTimestamp.safeParse(message.ts).success &&
                  (String(message.text).includes(target) || JSON.stringify(message.blocks ?? []).includes(target)),
                )
                if (match) inbox.channelDelivery(id,0,turn.channel,match.ts)
              } catch { /* Leave an uncertain send reserved. */ }
              if (!inbox.hasChannelDelivery(id)) {
                if (Date.now()-turn.created<60_000) { dirty=true; continue }
                log('slack.sentry_reply_unconfirmed')
              }
            }
            if (!closed) inbox.accepted(turn.key,turn.key)
            continue
          }
          const notesOnly = active.notes?.id===turn.channel
          const alphaOwner = !!active.alphaHandoffs?.length && inbox.isOwner(turn.user)
          const {threadContext,rootFiles,rootForwards} = (!notesOnly || alphaOwner) && canReadThread && turn.ts!==turn.root ? await readChannelThread(turn) : {}
          const ids = turn.files?.length ? turn.files : rootFiles
          const forwards = turn.files?.length ? turn.forwards : rootForwards ?? turn.forwards
          const attachments = ids?.length && activeChannel() && (!notesOnly || alphaOwner)
            ? await readSlackFiles(ids,alphaOwner,slackAttachmentLimit,forwards) : notesOnly ? await readChannelNotes(turn,active) : {}
          if (closed || !allowed()) return
          if (!activeChannel()) continue
          const accepted = await acceptIncoming('slackChannelMessage',{
            pack:config.pack,thread:config.thread,team:config.team,key:turn.key,
            channel:turn.channel,root:turn.root,user:turn.user,text:turn.text,app:active.app,
            ...attachments, ...(threadContext?.length && {threadContext}), ...(forwards?.length && {forwards}),
          })
          if (!closed && (typeof accepted==='string' || accepted===null)) inbox.accepted(turn.key,accepted ?? '')
          continue
        }
        const {files,images} = turn.files ? await readSlackFiles(turn.files,false,uploadLimits.count,turn.forwards) : {files:[],images:[]}
        if (closed || !allowed()) return
        if (!turn.text && !images.length && !files.some(file=>file.text) && !turn.forwards?.length) {
          const delivered = await deliver(turn,'image/'+turn.key,unavailableAttachment + (files.length ? '\n'+files.map(file=>file.name+': '+(file.status ?? 'Unavailable.')).join('\n') : ''))
          if (closed) return
          if (delivered) inbox.accepted(turn.key,'')
          else dirty = true
          continue
        }
        const text = turn.text || (turn.forwards?.length ? forwardRequest : files.some(file=>file.text) ? 'Please review the attached documents.' : imageRequest)
        const scope = {pack:config.pack,thread:config.thread,team:config.team,key:turn.key}
        if (source) {
          const accepted = await command('chiefConnectorMessage',{
            source,key:turn.key,text,images,...(files.length && {files}),forwards:turn.forwards,replyTo:inbox.threadRootOrigin(turn),
          })
          if (!closed && typeof accepted==='string') inbox.accepted(turn.key,accepted)
          continue
        }
        const answer = turn.files || turn.forwards?.length ? null : /^answer\s+([a-f0-9]{8}-[1-9]\d{0,8})\s*:\s*([\s\S]*)$/i.exec(turn.text)
        const origins = turn.root === turn.ts && !answer ? [] : inbox.threadOrigins(turn)
        const deliveredQuestions = turn.files || turn.forwards?.length || answer || turn.text.startsWith('/') ? [] : inbox.deliveredQuestions(turn,origins)
        if (answer || deliveredQuestions.length) {
          const value = (answer ? answer[2] : turn.text).trim()
          let reply: string | undefined
          if (!value || value.length > 2000) {
            reply = 'Send a text answer between 1 and 2,000 characters.'
          } else {
            const accepted = await command('slackDMAnswer',{
              ...scope,origins,reference:answer?.[1].toLowerCase(),deliveredQuestions,answer:value,
            })
            if (accepted === true) reply = 'Answer saved. The original task is queued to continue.'
            else if (accepted === 'ambiguous') reply = 'Several questions are open in this thread. Use the reply reference shown with the question you want to answer.'
            else if (answer) reply = 'That question is no longer open in this Slack thread.'
          }
          if (reply) {
            const delivered = await deliver(turn,'answer/'+turn.key,reply)
            if (closed) return
            if (delivered) inbox.accepted(turn.key,'')
            else dirty = true
            continue
          }
        }
        const quoted = connectedReply(file,'slack',config.team,config.pack,turn.channel,turn.root)
        const accepted = await acceptIncoming('slackDMMessage',{...scope,text,images,...(files.length && {files}),slackOwnerDM:true,forwards:turn.forwards,replyTo:inbox.threadRootOrigin(turn),
          ...(quoted && {connectedReply:quoted})})
        if (!closed && typeof accepted === 'string') {
          inbox.accepted(turn.key,accepted)
          void reactToPendingMessages()
        }
      }
      if (closed) return
      const active = activeChannel()
      const channels = slackChannelIds(active)
      const channel = active?.id
      const dms = inbox.recent()
      const channelTurns = channels.flatMap(id=>inbox.recent(id))
      const byOrigin = new Map([...dms,...channelTurns].map(turn => [turn.origin!,turn]))
      const scope = {pack:config.pack,thread:config.thread,team:config.team}
      const origins = dms.map(turn=>turn.origin!)
      const replies = (origins.length ? source ? await command('chiefConnectorReplies',{source,origins})
        : await command('slackDMReplies',{...scope,origins,includeVerdicts:!!active}) : []) as Reply[]
      for (const id of channels) {
        const roots = new Map<string,string[]>()
        for (const turn of channelTurns.filter(turn=>turn.channel===id)) {
          const list = roots.get(turn.root) ?? []
          list.push(turn.origin!)
          roots.set(turn.root,list)
        }
        for (const [root, origins] of roots)
          replies.push(...await command('slackChannelReplies',{...scope,channel:id,root,origins}) as Reply[])
      }
      for (const reply of replies) {
        const turn = byOrigin.get(reply.origin)
        if (closed || !allowed() || !turn) continue
        if (slackChannelId.safeParse(turn.channel).success && !slackChannelIds(activeChannel()).includes(turn.channel)) continue
        if (inbox.nextPart(reply.id)!==null) {
          const resultGuard = reply.ownerResult ? async()=>!!activeChannel() && inbox.isOwner(turn.user) &&
            await command('slackChannelResultAccess',{...scope,channel:turn.channel,root:turn.root,origin:reply.origin,reply:reply.id})===true : undefined
          if (resultGuard && !await resultGuard()) {
            if (inbox.isOwner(turn.user)) await deliver(turn,'result-unavailable/'+reply.id,'The earlier handoff result is no longer available for this Slack request.')
            continue
          }
          if (!await deliver(turn,reply.id,reply.text,reply.question ? reply : undefined,resultGuard)) return
        }
        const failure = 'verdict-file/'+reply.verdict
        if (source || !reply.verdict || !turn.channel.startsWith('D') || !activeChannel() ||
            !inbox.ownerRequest(turn.key,reply.origin) || inbox.uploadReceipt(reply.verdict)?.state==='confirmed' ||
            inbox.nextPart(failure)===null) continue
        const file = await command('slackDMVerdict',{...scope,origin:reply.origin,reply:reply.id,report:reply.verdict}) as Report['file'] | undefined
        if (!file) continue
        const status = await deliverReport(turn,{id:reply.verdict,origin:reply.origin,root:turn.root,file})
        if (status==='pending') dirty=true
        else if (status!=='confirmed' && !await deliver(turn,failure,'Slack did not confirm the verdict PDF upload. The report link above is available.')) return
      }
      if (!channel || !activeChannel()) return
      const binding = {...scope,channel}
      const reports = await command('slackChannelReports',binding) as Report[]
      for (const report of reports ?? []) {
        const turn = inbox.channelOrigin(channel,report.root,report.origin)
        if (!turn || closed || !allowed() || !activeChannel()) continue
        const status = await deliverReport(turn,report)
        if (status==='pending') { dirty=true; continue }
        if (status!=='confirmed') {
          const message = status==='uncertain'
            ? 'Slack did not confirm the report upload. The report is available in Wolfpack.'
            : 'Slack did not accept the report upload. The report is available in Wolfpack.'
          if (!await deliver(turn,'council-file/'+report.id,message)) return
        }
        await command('slackChannelReportDelivered',{...binding,id:report.id,status})
      }
    } catch { failed = true; if (!closed) { dirty = true; log(`${name}.delivery_failed`) } }
    finally {
      running = false
      flushFailures = failed ? flushFailures + 1 : 0
      flushRetryAt = failed ? Date.now() + Math.min(30_000, 2_000 * 2 ** (flushFailures - 1)) : 0
    }
  }
  const outbound: OutboundConnection | undefined = chief ? undefined : {
    channel:'slack',identity:config.team,scope:{pack:config.pack,thread:config.thread},
    async resolve(recipient) {
      if (closed || !authorized || !allowed()) return []
      return inbox.connectedDMs().filter(dm=>address(recipient)==='me' ? inbox.isOwner(dm.user) : [dm.user,dm.channel].some(value=>address(value)===address(recipient)))
        .map(dm=>({id:dm.channel}))
    },
    context(channel) {
      if (closed || !authorized || !allowed() || !inbox.connectedDMs().some(dm=>dm.channel===channel)) return
      const origins = inbox.connectedOrigins(channel)
      if (!origins.length) return
      const root = join(dir,'..','packs',config.pack,'state.sqlite')
      if (!existsSync(root)) return
      const pack = new DatabaseSync(root,{readOnly:true,timeout:1000})
      try {
        const history = pack.prepare(`select case when e.author='owner' then 'Recipient' else 'Agent' end speaker,
          substr(json_extract(e.body,'$.text'),1,400) text
          from slack_conversations s join threads h on h.id=s.thread join events e on e.thread=h.id
          where s.team=? and s.home=? and e.kind='text' and e.author in ('owner',h.owner)
            and not exists(select 1 from hidden_messages m where m.event=e.id) and json_type(e.body,'$.text')='text'
            and (e.id in (select value from json_each(?))
              or e.task in (select task from events where id in (select value from json_each(?)))
              or json_extract(e.body,'$.conversationTurn') in (select value from json_each(?)))
          order by e.rowid desc limit 8`).all(config.team,config.thread,...Array(3).fill(JSON.stringify(origins)))
        return history.length ? JSON.stringify(history.reverse()).slice(0,4000) : undefined
      } finally {pack.close()}
    },
    async send(channel,text,signal) {
      signal.throwIfAborted()
      if (closed || !authorized || !allowed() || !inbox.connectedDMs().some(dm=>dm.channel===channel)) return null
      try {
        const response = await api('chat.postMessage',bot,{
          channel,text:text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'),
          ...slackPreviews({text}),parse:'none',mrkdwn:false,
        },8_000,signal)
        if (response.channel!==channel || !response.ts || !/^\d+\.\d+$/.test(response.ts))
          throw Error('Slack receipt did not match the conversation.')
        return response.ts
      } catch (error) {
        if (error instanceof SlackRejected) return null
        throw error
      }
    },
  }
  const timer = setInterval(() => {
    if (!allowed()) { authorized = false; dirty = true; socket?.close(); return }
    void connect()
    for (const channel of slackReceivingChannels(activeChannel())) void reactToPendingMessages(channel)
    void flush()
    void flushPageReports()
    void reactToPendingMessages()
  },2_000)
  timer.unref()
  void connect()
  return { outbound, ownerChannel, alertWatch, directMessage, channelPost, messageAction, resolveReportChannel, changed(pack: string) { if (pack === config.pack) dirty = true }, close() { closed = true; clearInterval(timer); abort.abort(); socket?.close(); inbox.close() } }
}
