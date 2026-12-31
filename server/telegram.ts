import { telegramMaterial, prepareTelegramUpload, type PendingUpload, reviewTelegramFile, unsupportedFile, tooLarge, TelegramFileTooLarge, downloadFailed } from './telegram-upload.ts'
import { address, connectedReply, type OutboundConnection } from './connected-message.ts'
import { guestAccessDecision, guestLevelDecision, telegramAdmission, normalizeTelegramGuestHandle, telegramGuestHandle, telegramGuestSchema, type TelegramGuestLevel } from '../runtime/telegram-guest-access.ts'
import { imageExtension, uploadLimits } from '../runtime/upload-types.ts'
import { createHash, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { commandCenterPack } from '../runtime/command-center-id.ts'
import { telegramRepository } from '../runtime/telegram-owner.ts'
import { log } from './http.ts'
import { recordTelegramConversationMessage, telegramConversationLog } from '../runtime/telegram-conversation-log.ts'
import { telegramReply, telegramReplies } from '../runtime/telegram-format.ts'

const userId = z.string().regex(/^[1-9]\d{0,15}$/)
const invite = z.object({ hash: z.string().regex(/^[0-9a-f]{64}$/), expires: z.number().int().positive() })
const configSchema = z.strictObject({
  pack: z.uuid(),
  member: z.uuid(),
  users: z.array(userId).max(32).default([]),
  invites: z.array(invite).max(8).default([]),
  brief: z.string().max(8000).default(''),
  owner: z.strictObject({user:userId,repository:telegramRepository}).optional(),
})
type TelegramConfig = z.infer<typeof configSchema>
const chiefTelegramConfig = z.strictObject({user:userId})
type Command = (action: string, args: Record<string, unknown>) => Promise<unknown>
type Turn = { update_id: number; user: string; message_id: number; text: string; answer: string | null; attempts: number; photo?: string | null; material?: PendingUpload; reply_to?: number | null }
type Update = { id: number; dm?: Omit<Turn,'answer' | 'attempts'> & {handle?: string; at?: number} }
const pairWindowMs = 2000
const ownerAnswer = /^answer ([0-9a-f]{8}-[1-9]\d*):\s*(\S[\s\S]*)$/i
const photoId = z.string().regex(/^[A-Za-z0-9_-]{1,512}$/)
const photoSize = z.object({ file_id:photoId, width:z.number().int().positive(),height:z.number().int().positive(),file_size:z.number().int().positive().optional() })
const hash = (text: string) => createHash('sha256').update(text).digest('hex')

export function telegramUpdate(value: unknown): Update | undefined {
  const update = z.object({ update_id: z.number().int().safe().nonnegative(), message: z.unknown().optional() }).safeParse(value)
  if (!update.success) return
  const { update_id, message } = update.data
  const found = z.object({
    message_id: z.number().int().safe().positive(),
    date: z.number().int().nonnegative().optional(),
    reply_to_message: z.unknown().optional(),
    from: z.object({ id: z.number().int().safe().positive(), is_bot: z.literal(false), username: z.unknown().optional() }),
    chat: z.object({ id: z.number().int().safe().positive(), type: z.literal('private') }),
    // A Telegram forward can contain 4096 characters, each up to two UTF-16 code units.
    text: z.string().trim().min(1).max(8192).optional(),
    caption: z.string().trim().max(4000).optional(),
    photo: z.array(photoSize).max(20).optional(),
    sender_chat: z.never().optional(),
  }).safeParse(message)
  const dm = found.data
  if (!dm || dm.from.id!==dm.chat.id) return {id:update_id}
  const photo = dm.photo?.filter(item=>!item.file_size || item.file_size<=uploadLimits.each)
    .sort((a,b)=>b.width*b.height-a.width*a.height)[0]?.file_id
  const replyTo = z.object({message_id:z.number().int().safe().positive()}).safeParse(dm.reply_to_message).data?.message_id
  const handle = telegramGuestHandle.safeParse(dm.from.username).data
  const text = dm.text || dm.caption || ''
  const material = telegramMaterial(message as Record<string,unknown>, text, !!dm.photo?.length)
  return {id:update_id,dm:{
    update_id,user:String(dm.from.id),message_id:dm.message_id,
    text:material?.forwardedFrom ? '' : text || (dm.photo?.length ? 'Please review this photo.' : ''),
    ...(material && {material}),
    ...(handle && {handle:normalizeTelegramGuestHandle(handle)}),
    ...(dm.date && {at:dm.date*1000}),
    ...(replyTo && {reply_to:replyTo}),
    ...(dm.photo?.length ? {photo:photo ?? ''} : {}),
  }}
}

export function telegramInbox(file: string, bot: string, config: TelegramConfig, ownerScope?: string, acceptsPhotos = false, ownerUser = config.owner?.user) {
  const db = new DatabaseSync(file)
  db.exec(`pragma busy_timeout=5000;
    create table if not exists telegram_cursor(bot text primary key, next_update integer not null);
    create table if not exists telegram_links(
      scope text not null, invite text not null, user text not null, primary key(scope,invite)
    );
    create table if not exists telegram_turns(
      scope text not null, update_id integer not null, user text not null, message_id integer not null,
      text text not null, answer text, delivery text not null default 'queued', retry_at integer not null default 0,
      attempts integer not null default 0,
      primary key(scope,update_id)
    );
    create table if not exists telegram_reply_targets(
      scope text not null, update_id integer not null, reply_to integer not null, primary key(scope,update_id)
    );
    create table if not exists telegram_material(
      scope text not null, update_id integer not null, details text not null,
      primary key(scope,update_id)
    );
    create table if not exists telegram_pending_request(
      scope text primary key, update_id integer not null, message integer not null, user text not null,
      sent integer not null, deadline integer not null, part text not null
    );
    create table if not exists telegram_photos(
      scope text not null, update_id integer not null, file_id text not null,
      primary key(scope,update_id)
    );
    create table if not exists telegram_chief_origins(
      scope text not null, update_id integer not null, origin text not null, at integer not null,
      primary key(scope,update_id)
    );
    create table if not exists telegram_chief_posts(
      scope text not null, event text not null, at integer not null, primary key(scope,event)
    );
    create table if not exists telegram_chief_reply_receipts(
      scope text not null,event text not null,user text not null,original integer not null,
      message integer not null,at integer not null,primary key(scope,event)
    );`)
  db.exec(telegramGuestSchema)
  db.exec(telegramConversationLog)
  const baseScope = [bot,config.pack,config.member].join(':')
  const scope = ownerScope ? baseScope+':owner:'+ownerScope : baseScope
  const pinned = acceptsPhotos && (config.pack===commandCenterPack || (!!config.owner && ownerScope===config.owner.user+':'+config.owner.repository))
  const clearMaterial = db.prepare('delete from telegram_material where scope=? and update_id=?')
  const advance = db.prepare(`insert into telegram_cursor values(?,?)
    on conflict(bot) do update set next_update=max(next_update,excluded.next_update)`)
  const admit = (user: string) => telegramAdmission(db,scope,user,config.users,config.invites,!acceptsPhotos)
  return {
    connectedUsers() {
      return (db.prepare(`select distinct user from telegram_turns where scope=? or scope like ?
        union select user from telegram_guest_handles where scope=?
        union select user from telegram_guest_denials where scope=?`)
        .all(baseScope,baseScope+':owner:%',baseScope,baseScope) as {user:string}[])
        .map(row=>row.user).filter(user=>admit(user) || user===config.owner?.user)
    },
    offset() { return Number(db.prepare('select next_update from telegram_cursor where bot=?').get(bot)?.next_update ?? 0) },
    admit,
    guestLevel(user: string) { return guestLevelDecision(db,scope,user) },
    scopedGuests() {
      return db.prepare("select user,level from telegram_guest_access where scope=? and allowed=1 and level!='brief' order by rowid").all(scope) as {user:string;level:'read'|'work'}[]
    },
    receive(update: Update, now = Date.now()) {
      db.exec('begin immediate')
      try {
        const { id, dm } = update
        if (id < this.offset()) { db.exec('commit'); return }
        let received = !!dm && admit(dm.user)
        let queued = false
        if (dm) {
          const code = !dm.material && dm.photo===undefined && /^\/(?:start|link) ([A-Fa-f0-9]{24})$/.exec(dm.text)?.[1]?.toUpperCase()
          if (code) {
            const digest = Buffer.from(hash(code),'hex')
            const entry = config.invites.find(item=>item.expires>now && timingSafeEqual(Buffer.from(item.hash,'hex'),digest))
            if (entry && guestAccessDecision(db,scope,dm.user)!==0 && db.prepare('insert or ignore into telegram_links values(?,?,?)').run(scope,entry.hash,dm.user).changes) {
              received = true
              db.prepare('insert or ignore into telegram_turns(scope,update_id,user,message_id,text,answer) values(?,?,?,?,?,?)')
                .run(scope,id,dm.user,dm.message_id,'','Wolfpack is linked. Send me a message here.')
              queued = true
            }
          } else if (received && (!dm.text.startsWith('/') || dm.material)) {
            const owner = pinned && (config.pack===commandCenterPack || config.owner?.user===dm.user)
            // Only a plain request and standalone material can complement one another.
            const tooLong = dm.text.length>4000
            const part = !owner || tooLong || (dm.photo!==undefined && !dm.material) ? undefined
              : dm.material ? (!dm.text ? 'material' : undefined)
              : dm.text && !ownerAnswer.test(dm.text) ? 'request' : undefined
            const previous = owner && db.prepare('delete from telegram_pending_request where scope=? returning *').get(scope)
            const sent = dm.at ?? now
            // The first task cannot be claimed during this window. Persist the pairing and cursor together.
            const paired = previous && part && part!==previous.part &&
              previous.user===dm.user && Number(previous.deadline)>now &&
              sent>=Number(previous.sent) && sent-Number(previous.sent)<=pairWindowMs &&
              dm.message_id===Number(previous.message)+1 && (!dm.reply_to || dm.reply_to===previous.message)
            const turnId = paired && previous ? Number(previous.update_id) : id
            const problem = tooLong ? 'Please split your request into messages of up to 4,000 characters.'
              : dm.material && !owner ? 'This chat cannot receive forwarded files. Please send your question as text.'
              : dm.material?.problem || (dm.photo!==undefined && !acceptsPhotos || !dm.text && !dm.material ? unsupportedFile : undefined)
            const question = problem ? '' : dm.text || reviewTelegramFile
            if (!paired) {
              db.prepare('insert into telegram_turns(scope,update_id,user,message_id,text,answer) values(?,?,?,?,?,?)')
                .run(scope,id,dm.user,dm.message_id,question,problem??null)
              if (dm.reply_to) db.prepare('insert into telegram_reply_targets values(?,?,?)').run(scope,id,dm.reply_to)
            } else if (problem) {
              db.prepare("update telegram_turns set text='',answer=? where scope=? and update_id=?").run(problem,scope,turnId)
            } else if (part==='request') {
              db.prepare('update telegram_turns set text=? where scope=? and update_id=?').run(question,scope,turnId)
            }
            if (!problem) {
              if (dm.material) db.prepare('insert into telegram_material values(?,?,?)').run(scope,turnId,JSON.stringify(dm.material))
              if (dm.photo!==undefined) db.prepare('insert into telegram_photos values(?,?,?)').run(scope,turnId,dm.photo)
              if (part && !paired && (!dm.reply_to || part==='request'))
                db.prepare('insert into telegram_pending_request values(?,?,?,?,?,?,?)').run(scope,id,dm.message_id,dm.user,sent,now+pairWindowMs,part)
              if (config.pack!==commandCenterPack && dm.user!==ownerUser) {
                recordTelegramConversationMessage(db,baseScope,dm.user,dm.message_id,'incoming',dm.text,dm.at??now)
                if (dm.reply_to && !dm.material && dm.photo===undefined)
                  db.prepare('insert or ignore into telegram_conversation_reply_links values(?,?,?,?)').run(baseScope,dm.user,dm.message_id,dm.reply_to)
              }
              queued = true
            }
          }
        }
        if (dm && received && config.owner && dm.user!==config.owner.user) {
          if (dm.handle) db.prepare(`insert into telegram_guest_handles values(?,?,?,?)
            on conflict(scope,user) do update set handle=excluded.handle,seen_at=excluded.seen_at`).run(baseScope,dm.user,dm.handle,now)
          else db.prepare('delete from telegram_guest_handles where scope=? and user=?').run(baseScope,dm.user)
          db.prepare('delete from telegram_guest_denials where scope=? and user=?').run(baseScope,dm.user)
        } else if (dm && !received && !ownerScope && config.owner && dm.user!==config.owner.user) {
          // Record only the verified account metadata needed to diagnose access.
          // Never retain an unadmitted person's message body or attachment.
          db.prepare(`insert into telegram_guest_denials values(?,?,?,?)
            on conflict(scope,user) do update set handle=excluded.handle,seen_at=excluded.seen_at`).run(baseScope,dm.user,dm.handle??null,now)
        }
        advance.run(bot,id+1)
        db.exec('commit')
        return queued
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    },
    next(now = Date.now()) {
      const row = db.prepare(`select t.update_id,t.user,t.message_id,t.text,t.answer,t.attempts,p.file_id photo,r.reply_to from telegram_turns t
        left join telegram_photos p on p.scope=t.scope and p.update_id=t.update_id
        left join telegram_reply_targets r on r.scope=t.scope and r.update_id=t.update_id
        where t.scope=? and t.delivery='queued' and t.retry_at<=? order by t.update_id limit 1`).get(scope,now) as Turn | undefined
      if (!row) return
      const pending = db.prepare('select deadline from telegram_pending_request where scope=? and update_id=?').get(scope,row.update_id)
      if (pending && Number(pending.deadline)>now) return
      if (pending) db.prepare('delete from telegram_pending_request where scope=?').run(scope)
      if (!admit(row.user)) {
        clearMaterial.run(scope,row.update_id)
        db.prepare('delete from telegram_photos where scope=? and update_id=?').run(scope,row.update_id)
        db.prepare("delete from telegram_turns where scope=? and update_id=?").run(scope,row.update_id)
        db.prepare('delete from telegram_reply_targets where scope=? and update_id=?').run(scope,row.update_id)
        return
      }
      const media=db.prepare('select details from telegram_material where scope=? and update_id=?').get(scope,row.update_id)
      if (media) row.material=JSON.parse(String(media.details))
      return row
    },
    recipientHistory(user: string) {
      return (db.prepare(`select substr(text,1,400) inbound,substr(answer,1,400) outbound from telegram_turns
        where scope=? and user=? and text!='' order by update_id desc limit 6`).all(baseScope,user) as
        {inbound:string;outbound:string|null}[]).reverse().flatMap(turn=>[
          {speaker:'Recipient',text:turn.inbound},...(turn.outbound ? [{speaker:'Agent',text:turn.outbound}] : []),
        ])
    },
    history(user: string, before: number) {
      return (db.prepare(`select text as question, answer from telegram_turns
        where scope=? and user=? and update_id<? and delivery='sent' and text!=''
        order by update_id desc limit 8`).all(scope,user,before) as { question: string; answer: string }[])
        .map(({ question, answer }) => ({ question, answer })).reverse()
    },
    beginAnswer(id: number) {
      db.prepare('update telegram_turns set attempts=attempts+1 where scope=? and update_id=?').run(scope,id)
    },
    answer(id: number, reply: string) {
      db.prepare('update telegram_turns set answer=? where scope=? and update_id=?').run(reply,scope,id)
    },
    postpone(id: number, until: number) {
      db.prepare("update telegram_turns set delivery='queued',retry_at=? where scope=? and update_id=?").run(until,scope,id)
    },
    reserve(id: number) {
      return db.prepare("update telegram_turns set delivery='uncertain' where scope=? and update_id=? and delivery='queued'")
        .run(scope,id).changes === 1
    },
    delivered(user: string, message: number, text: string, at: number) {
      if (config.pack!==commandCenterPack && user!==ownerUser)
        recordTelegramConversationMessage(db,baseScope,user,message,'outgoing',text,at)
    },
    sent(id: number, user: string) {
      clearMaterial.run(scope,id)
      db.prepare("update telegram_turns set delivery='sent',text=case when ? then '' else text end where scope=? and update_id=?").run(pinned ? 1 : 0,scope,id)
      db.prepare('delete from telegram_photos where scope=? and update_id=?').run(scope,id)
      db.prepare('delete from telegram_reply_targets where scope=? and update_id=?').run(scope,id)
      db.prepare(`delete from telegram_turns where scope=? and user=? and delivery!='queued' and update_id not in
        (select update_id from telegram_turns where scope=? and user=? order by update_id desc limit 32)`).run(scope,user,scope,user)
    },
    acceptChief(turn: Turn, origin: string) {
      db.exec('begin immediate')
      try {
        db.prepare('insert or ignore into telegram_chief_origins values(?,?,?,?)').run(scope,turn.update_id,origin,Date.now())
        db.prepare("update telegram_turns set delivery='accepted',text='' where scope=? and update_id=?").run(scope,turn.update_id)
        db.prepare('delete from telegram_reply_targets where scope=? and update_id=?').run(scope,turn.update_id)
        clearMaterial.run(scope,turn.update_id)
        db.prepare('delete from telegram_photos where scope=? and update_id=?').run(scope,turn.update_id)
        db.exec('commit')
      } catch(error) {
        db.exec('rollback')
        throw error
      }
    },
    chiefOrigins(user: string, historicalOffset?:number) {
      return db.prepare(`select x.origin,t.message_id from telegram_chief_origins x join telegram_turns t
        on t.scope=x.scope and t.update_id=x.update_id where x.scope=? and t.user=? and x.at>?
        order by x.at desc,x.update_id desc limit 64 offset ?`).all(scope,user,
          historicalOffset===undefined ? Date.now()-3*86_400_000 : 0,historicalOffset ?? 0) as {origin:string;message_id:number}[]
    },
    confirmChiefReply(event:string,user:string,original:number,message:number) {
      db.prepare('insert or ignore into telegram_chief_reply_receipts values(?,?,?,?,?,?)')
        .run(scope,event,user,original,message,Date.now())
    },
    reserveChiefReply(event: string) {
      return db.prepare('insert or ignore into telegram_chief_posts values(?,?,?)').run(scope,event,Date.now()).changes===1
    },
    retryChiefReply(event: string) {
      db.prepare('delete from telegram_chief_posts where scope=? and event=?').run(scope,event)
    },
    close() { db.close() },
  }
}

class TelegramRejected extends Error {
  readonly retryAfter?: number

  constructor(retryAfter?: number) {
    super('Telegram rejected the request')
    this.retryAfter = retryAfter
  }
}

export function telegramBridge(dir: string, command: Command, allowed: () => boolean, chief = false, externalChanged?: (history: boolean) => void) {
  const name = chief ? 'chief-telegram' : 'telegram'
  const file = join(dir,name+'.json')
  const unavailable = {outbound:undefined,close() {}}
  if (!existsSync(file)) return unavailable
  let config: TelegramConfig, token: string, pinnedUser: string | undefined, ownerUser: string | undefined
  const privateText = (path: string) => {
    const entry = statSync(path)
    if (!entry.isFile() || (entry.mode & 0o077) !== 0) throw Error('Telegram setup files must be private')
    return readFileSync(path,'utf8').trim()
  }
  try {
    const raw = JSON.parse(privateText(file))
    if (chief) {
      pinnedUser = chiefTelegramConfig.parse(raw).user
      config = {pack:commandCenterPack,member:commandCenterPack,users:[pinnedUser],invites:[],brief:''}
    } else config = configSchema.parse(raw)
    token = privateText(join(dir,name+'-bot-token'))
    if (!chief && existsSync(join(dir,'chief-telegram.json'))) {
      try { ownerUser = chiefTelegramConfig.parse(JSON.parse(privateText(join(dir,'chief-telegram.json')))).user }
      catch { /* The guest bot can run without a Chief connection. */ }
    }
    if (config.owner) {
      try {
        if (ownerUser !== config.owner.user) throw Error('Telegram owner identity does not match')
      } catch {
        log('telegram.owner_configuration_failed')
        config.owner = undefined
      }
    }
    const guest = join(dir,'telegram-bot-token')
    if (chief && existsSync(guest) && privateText(guest).split(':',1)[0]===token.split(':',1)[0])
      throw Error('Chief needs a dedicated Telegram bot.')
    if (!/^[1-9]\d{0,15}:[A-Za-z0-9_-]{20,}$/.test(token)) throw Error('Invalid Telegram credentials')
  } catch { log(`${name}.configuration_failed`); return unavailable }
  const bot = token.split(':',1)[0]
  const db = join(dir,'server.sqlite')
  const inbox = telegramInbox(db,bot,config,undefined,chief,ownerUser ?? config.owner?.user)
  const owner = config.owner
  // Only signal after the guest log transaction commits. A listener failure
  // must never turn a delivered Telegram message into a retry.
  // Confirmations and reply reservations can replace unverified replies
  // attached to earlier pages. Incoming messages alone update the latest page.
  function changed(user: string, history = true) {
    if (chief || closed || user === ownerUser || user === owner?.user) return
    try { externalChanged?.(history) } catch { log('telegram.conversation_notice_failed') }
  }
  const ownerInbox = owner && telegramInbox(db,bot,{...config,users:[owner.user],invites:[]},
    owner.user+':'+owner.repository,true)
  const scopedInboxes = new Map<string,ReturnType<typeof telegramInbox>>()
  const scopedPending = new Map<string,number>()
  function scopedInbox(user: string, level: 'read'|'work') {
    const key = user+':'+level
    const saved = scopedInboxes.get(key)
    if (saved) return saved
    const created = telegramInbox(db,bot,{...config,users:[user],invites:[]},'guest:'+key+':'+owner!.repository,true)
    scopedInboxes.set(key,created)
    return created
  }
  const abort = new AbortController()
  let closed = false, polling = false, flushing = false, connected = false, nextPoll = 0, backoff = 1000
  const available = () => !closed && allowed()
  let nextReply = 0

  const receipts = new Map<number,Promise<void>>()

  async function api(method: 'getMe' | 'getUpdates' | 'getChat' | 'sendMessage' | 'getFile' | 'setMessageReaction', args: object = {}, signal?:AbortSignal) {
    const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method:'POST', redirect:'error', headers:{ 'content-type':'application/json' },
      body:JSON.stringify(args), signal:AbortSignal.any([abort.signal,AbortSignal.timeout(method==='setMessageReaction' ? 2_000 : method==='getChat' ? 6_000 : 23_000),...(signal ? [signal] : [])]),
    })
    const body = await response.json() as { ok?: boolean; result?: unknown; error_code?: number; parameters?: { retry_after?: number } }
    if (!response.ok || !body.ok) {
      if (body.ok !== false || response.status >= 500) throw Error('Telegram response uncertain')
      const retry = body.parameters?.retry_after
      throw new TelegramRejected(body.error_code===429 && Number.isFinite(retry) ? Math.min(Math.max(1,retry!),3600) : undefined)
    }
    return body.result
  }

  function react(dm: NonNullable<Update['dm']>) {
    const receipt = api('setMessageReaction',{
      chat_id:Number(dm.user),message_id:dm.message_id,reaction:[{type:'emoji',emoji:'👀'}],
    }).then(() => {}).catch(() => {
      if (!closed) log(`${name}.reaction_failed`)
    }).finally(() => receipts.delete(dm.update_id))
    receipts.set(dm.update_id,receipt)
  }

  async function downloadFile(file: string) {
    const {file_path} = z.object({file_path:z.string().regex(/^(?:[A-Za-z0-9_-]+\/){0,4}[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){0,4}$/i)}).parse(
      await api('getFile',{file_id:photoId.parse(file)}),
    )
    const response = await fetch('https://api.telegram.org/file/bot'+token+'/'+file_path,{
      redirect:'error',signal:AbortSignal.any([abort.signal,AbortSignal.timeout(15000)]),
    })
    if (!response.ok || !response.body) throw Error(downloadFailed)
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const {done,value} = await reader.read()
      if (done) break
      size += value.byteLength
      if (size>uploadLimits.each) {
        await reader.cancel()
        throw new TelegramFileTooLarge(tooLarge)
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  }

  async function downloadPhoto(file: string) {
    const bytes = await downloadFile(file)
    const extension = imageExtension(bytes)
    if (extension!=='jpg' && extension!=='png') throw Error('Telegram did not return a readable photo.')
    return {name:`telegram-photo.${extension}`,bytes:bytes.toString('base64')}
  }

  const sentMessage = z.object({
    message_id:z.number().int().positive(),
    chat:z.object({id:z.number().int().safe(),type:z.literal('private')}),
    date:z.number().int().positive().optional(),
  })

  function confirmedMessage(user: string, response: unknown, text: string) {
    const message = sentMessage.safeParse(response).data
    if (!message || String(message.chat.id)!==user) return
    try {
      if (!closed) {
        inbox.delivered(user,message.message_id,text,message.date ? message.date*1000 : Date.now())
        changed(user)
      }
    }
    catch { log('telegram.conversation_record_failed') }
    return message.message_id
  }

  const sendFormatted = async (user: string, messageId: number, reply: ReturnType<typeof telegramReply>, exactReply=false) => {
    const response = await api('sendMessage',{
      chat_id:Number(user), ...reply,
      reply_parameters:{message_id:messageId,allow_sending_without_reply:!exactReply},
      link_preview_options:{is_disabled:true},
    })
    const sent = confirmedMessage(user,response,reply.text)
    if (exactReply && (!sent || !z.object({reply_to_message:z.object({message_id:z.literal(messageId)})}).safeParse(response).success))
      throw Error('Telegram did not confirm the original message reply.')
    return sent
  }

  const sendReply = (user: string, messageId: number, reply: string) => sendFormatted(user,messageId,telegramReply(reply))

  async function poll() {
    if (!available() || polling || nextPoll > Date.now()) return
    polling = true
    try {
      if (!connected) {
        const identity = await api('getMe') as { id?: number; is_bot?: boolean }
        if (!identity?.is_bot || String(identity.id)!==bot) throw Error('Telegram bot identity mismatch')
        connected = true
        log(`${name}.connected`)
        if (owner) log('telegram.owner_enabled')
      }
      if (!available()) return
      const updates = await api('getUpdates',{ offset:inbox.offset(), timeout:17, limit:25, allowed_updates:['message'] })
      if (!available() || !Array.isArray(updates)) return
      for (const update of updates.map(telegramUpdate).filter((value):value is Update=>!!value).sort((a,b)=>a.id-b.id)) {
        const user = update.dm?.user
        const level = owner && user && inbox.guestLevel(user)
        const destination = owner && user===owner.user ? ownerInbox!
          : user && (level==='read' || level==='work') ? scopedInbox(user,level) : inbox
        if (destination.receive(update) && update.dm) {
          changed(update.dm.user,false)
          react(update.dm)
        }
      }
      backoff = 1000
    } catch (error) {
      if (closed) return
      nextPoll = Date.now() + (error instanceof TelegramRejected && error.retryAfter ? error.retryAfter*1000 : backoff)
      backoff = Math.min(backoff*2,60_000)
      log(`${name}.connection_failed`)
    } finally { polling = false }
  }

  const sentContext = (turn: Turn) => !chief && turn.reply_to
    ? connectedReply(db,'telegram',bot,config.pack,turn.user,String(turn.reply_to)) : undefined

  let ownerHistoryOffset = 64
  function ownerBindingCurrent(user:string,repository:string) {
    try {
      const current=configSchema.parse(JSON.parse(privateText(file)))
      return current.pack===config.pack && current.member===config.member && current.owner?.user===user &&
        current.owner.repository===repository &&
        chiefTelegramConfig.parse(JSON.parse(privateText(join(dir,'chief-telegram.json')))).user===user &&
        privateText(join(dir,'telegram-bot-token'))===token
    } catch { return false }
  }
  async function flushWork(user: string, work: typeof inbox, packOwner?: NonNullable<TelegramConfig['owner']>, level?: Exclude<TelegramGuestLevel,'brief'>) {
    const exactOwner=!!packOwner && !level
    const stillAvailable = () => available() && (!level || inbox.guestLevel(user)===level) &&
      (!exactOwner || ownerBindingCurrent(user,packOwner!.repository))
    const source = 'telegram:'+bot+':'+user
    const scope = packOwner ? {pack:config.pack,member:config.member,repository:packOwner.repository,...(level && {level})} : {}
    const turn = work.next()
    if (turn) {
      await receipts.get(turn.update_id)
      if (!stillAvailable() || !work.admit(user)) return
      const digest = hash(source+':'+turn.update_id)
      const key = `${digest.slice(0,8)}-${digest.slice(8,12)}-4${digest.slice(13,16)}-8${digest.slice(17,20)}-${digest.slice(20,32)}`
      const response = !turn.material && turn.photo==null && ownerAnswer.exec(turn.text)
      async function rejectFile(message:string) {
        if (!turn || !stillAvailable() || !work.admit(user) || nextReply>Date.now() || !work.reserve(turn.update_id)) return
        try {
          await sendReply(user,turn.message_id,message)
          if (!closed) work.sent(turn.update_id,user)
        } catch (error) {
          if (!closed && error instanceof TelegramRejected && error.retryAfter) {
            nextReply=Date.now()+error.retryAfter*1000
            work.postpone(turn.update_id,nextReply)
          }
          throw error
        }
      }
      if (turn.answer) return rejectFile(turn.answer)
      if (response) {
        const accepted = await command(packOwner ? 'telegramOwnerAnswer' : 'chiefTelegramAnswer',{...scope,source,key,
          origins:work.chiefOrigins(user).map(item=>item.origin),reference:response[1].toLowerCase(),answer:response[2]})
        if (!stillAvailable() || !work.reserve(turn.update_id)) return
        try {
          await sendReply(user,turn.message_id,accepted ? 'Answer received. I’ll continue the task.' : 'I couldn’t match that answer to an open question.')
          if (!closed) work.sent(turn.update_id,user)
        } catch (error) {
          if (!closed && error instanceof TelegramRejected && error.retryAfter)
            work.postpone(turn.update_id,Date.now()+error.retryAfter*1000)
          throw error
        }
      } else if (turn.photo!=null && (!turn.photo || turn.attempts>=3)) {
        return rejectFile('I received your request. Resend your request with the photo as a JPEG or PNG under 5 MB so I can read it.')
      } else if (turn.material && (level || turn.attempts>=3)) {
        return rejectFile(level ? unsupportedFile : downloadFailed)
      } else {
        let image, telegramUpload
        try {
          if (turn.photo) image=await downloadPhoto(turn.photo)
          if (turn.material) {
            const doc=turn.material.document
            const file=doc ? {name:doc.file_name,bytes:(await downloadFile(doc.file_id)).toString('base64')} : image
            const prepared=prepareTelegramUpload(turn.material,file)
            if (typeof prepared==='string') return rejectFile(prepared)
            telegramUpload=prepared
            image=undefined
          }
        } catch (error) {
          if (!stillAvailable()) return
          if (error instanceof TelegramFileTooLarge) return rejectFile(tooLarge)
          work.beginAnswer(turn.update_id)
          work.postpone(turn.update_id,Date.now()+5000)
          if (turn.material) return
          throw error
        }
        if (!stillAvailable() || !work.admit(user)) return
        const quoted = sentContext(turn)
        const origin = z.uuid().parse(await command(packOwner ? 'telegramOwnerMessage' : 'chiefConnectorMessage',
          {...scope,source,key,text:turn.text,...(quoted && {connectedReply:quoted}),...(image && {image}),...(telegramUpload && {telegramUpload})}))
        if (!stillAvailable()) return
        work.acceptChief(turn,origin)
        changed(user)
      }
    }
    const recent = work.chiefOrigins(user,exactOwner ? 0 : undefined)
    const pages = [recent]
    if (exactOwner && recent.length===64) {
      const historical=work.chiefOrigins(user,ownerHistoryOffset)
      if (historical.length) pages.push(historical)
      ownerHistoryOffset=historical.length===64 ? ownerHistoryOffset+64 : 64
    }
    for (const page of pages) {
      const byOrigin = new Map(page.map(item=>[item.origin,item.message_id]))
      if (!byOrigin.size || nextReply>Date.now() || !stillAvailable()) return
      const replies = await command(packOwner ? 'telegramOwnerReplies' : 'chiefConnectorReplies',{...scope,source,origins:[...byOrigin.keys()]}) as {id:string;origin:string;text:string}[]
      for (const reply of replies) {
        const messageId = byOrigin.get(reply.origin)
        if (!stillAvailable() || !messageId) continue
        for (const [index,part] of telegramReplies(reply.text).entries()) {
          const receipt = index ? reply.id+':'+index : reply.id
          if (!stillAvailable() || !work.reserveChiefReply(receipt)) continue
          changed(user)
          try {
            const sent=await sendFormatted(user,messageId,part,exactOwner)
            if (exactOwner && sent && !closed) work.confirmChiefReply(receipt,user,messageId,sent)
          } catch (error) {
            if (!closed && error instanceof TelegramRejected && error.retryAfter) {
              work.retryChiefReply(receipt)
              changed(user)
              nextReply = Date.now()+error.retryAfter*1000
            }
            throw error
          }
        }
      }
    }
  }

  let flushingOwner = false
  let nextOwnerFlush = 0
  async function flushOwner() {
    if (!owner || !ownerInbox || !available() || !connected || flushingOwner || nextOwnerFlush > Date.now()) return
    flushingOwner = true
    try {
      await flushWork(owner.user,ownerInbox,owner)
    } catch (error) {
      nextOwnerFlush = Date.now() + (error instanceof TelegramRejected ? error.retryAfter ?? 30 : 30)*1000
      if (!closed) log('telegram.owner_delivery_failed')
    } finally { flushingOwner = false }
  }

  function flushScopedGuests() {
    if (!owner || !available() || !connected) return
    const now = Date.now()
    const active = inbox.scopedGuests()
    const keys = new Set(active.map(({user,level})=>user+':'+level))
    for (const [key,work] of scopedInboxes)
      if (!keys.has(key) && scopedPending.get(key)!==Infinity) {
        work.close()
        scopedInboxes.delete(key)
        scopedPending.delete(key)
      }
    for (const {user,level} of active) {
      if (user===owner.user) continue
      const key = user+':'+level
      if ((scopedPending.get(key) ?? 0)>now) continue
      scopedPending.set(key,Infinity)
      void flushWork(user,scopedInbox(user,level),owner,level)
        .then(()=>scopedPending.delete(key))
        .catch(()=>{
          if (!closed) log('telegram.owner_delivery_failed')
          scopedPending.set(key,Date.now()+30_000)
        })
    }
  }

  async function flush() {
    if (!available() || !connected || flushing) return
    flushing = true
    let turn: Turn | undefined, reserved = false
    try {
      if (pinnedUser) return await flushWork(pinnedUser,inbox)
      turn = inbox.next()
      if (!turn) return
      if (owner && ['read','work'].includes(inbox.guestLevel(turn.user) ?? '')) {
        if (inbox.reserve(turn.update_id)) inbox.sent(turn.update_id,turn.user)
        return
      }
      await receipts.get(turn.update_id)
      if (!available() || !inbox.admit(turn.user)) return
      let answer = turn.answer
      if (answer === null) {
        if (turn.attempts >= 3) {
          answer = 'I could not complete that reply. Send the question again to retry.'
        } else {
          inbox.beginAnswer(turn.update_id)
          const quoted = sentContext(turn)
          const result = await command('telegramDMAnswer',{
            pack:config.pack,member:config.member,chat:turn.user,text:turn.text,brief:config.brief,
            history:inbox.history(turn.user,turn.update_id),...(quoted && {connectedReply:quoted}),
          })
          if (!available()) return
          answer = z.string().trim().min(1).max(4000).parse(result)
        }
        inbox.answer(turn.update_id,answer)
      }
      if (!available() || !inbox.admit(turn.user) || !inbox.reserve(turn.update_id)) return
      reserved = true
      await sendReply(turn.user,turn.message_id,answer)
      if (!closed) inbox.sent(turn.update_id,turn.user)
    } catch (error) {
      if (!closed && pinnedUser) log(`${name}.delivery_failed`)
      if (!closed && turn) {
        if (!reserved || error instanceof TelegramRejected && error.retryAfter)
          inbox.postpone(turn.update_id,Date.now()+(error instanceof TelegramRejected ? error.retryAfter ?? 30 : 30)*1000)
        log(`${name}.delivery_failed`)
      }
    } finally { flushing = false }
  }

  function recipientContext(user:string) {
    if (!available() || !inbox.connectedUsers().includes(user)) return
    const history = inbox.recipientHistory(user)
    const file = join(dir,'..','packs',config.pack,'state.sqlite')
    if (owner && existsSync(file)) {
      const pack = new DatabaseSync(file,{readOnly:true,timeout:1000})
      try {
        const source = 'telegram:'+bot+':'+user
        if (pack.prepare("select 1 from sqlite_schema where name='telegram_owner_chats'").get()) {
          const scoped = pack.prepare(`select case when e.author='owner' then 'Recipient' else 'Agent' end speaker,
            substr(json_extract(e.body,'$.text'),1,400) text from telegram_owner_chats c join events e on e.thread=c.thread
            where c.member=? and c.source in (?,?,?) and e.kind='text' and e.author in ('owner',?)
            and not exists(select 1 from hidden_messages m where m.event=e.id) and json_type(e.body,'$.text')='text'
            order by e.rowid desc limit 8`).all(config.member,source,source+':read',source+':work',config.member) as
            {speaker:string;text:string}[]
          history.push(...scoped.reverse())
        }
      } finally {pack.close()}
    }
    const recent = history.slice(-8)
    return recent.length ? JSON.stringify(recent).slice(0,4000) : undefined
  }

  const outbound: OutboundConnection | undefined = chief ? undefined : {
    channel:'telegram',identity:bot,scope:{pack:config.pack,member:config.member},
    async resolve(recipient, signal) {
      if (!available() || !connected) return []
      const known = inbox.connectedUsers()
      if (address(recipient)==='me' && ownerUser) recipient = ownerUser
      const exactId = userId.safeParse(recipient).success
      const candidates = exactId ? known.filter(user=>user===recipient) : known
      if (candidates.length>32) throw Error('Use an exact Telegram account ID.')
      const replies = await Promise.all(candidates.map(async user => {
        const chat = z.object({id:z.number().int().safe(),type:z.literal('private'),
          username:z.string().optional(),first_name:z.string().optional(),last_name:z.string().optional()})
          .parse(await api('getChat',{chat_id:Number(user)},signal))
        if (String(chat.id)!==user) return
        const names = [chat.username,chat.first_name,[chat.first_name,chat.last_name].filter(Boolean).join(' ')]
        if (exactId || names.some(name=>name && address(name)===address(recipient))) return {id:user}
      }))
      return replies.filter((reply):reply is {id:string}=>!!reply)
    },
    context:recipientContext,
    async send(user,text,signal) {
      signal.throwIfAborted()
      if (!available() || !connected || !inbox.connectedUsers().includes(user)) return null
      try {
        const response = await api('sendMessage',{chat_id:Number(user),text,link_preview_options:{is_disabled:true}},signal)
        const message = confirmedMessage(user,response,text)
        if (!message) throw Error('Telegram receipt did not match the recipient.')
        return String(message)
      } catch (error) {
        if (error instanceof TelegramRejected) return null
        throw error
      }
    },
  }
  const timer = setInterval(() => { void poll(); void flush(); void flushOwner(); flushScopedGuests() },1000)
  timer.unref()
  void poll()
  return { outbound, close() { closed = true; clearInterval(timer); abort.abort(); inbox.close(); ownerInbox?.close(); for (const work of scopedInboxes.values()) work.close() } }
}
