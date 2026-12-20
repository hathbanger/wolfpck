import { readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { Pack } from './store.ts'
import type { Principal } from './toolkit/contracts.ts'
import { lookupPeopleBindings } from './people.ts'

const userId = z.string().regex(/^[1-9]\d{0,15}$/)
export const telegramGuestHandle = z.string().regex(/^@?[A-Za-z0-9_]{3,32}$/)
export function normalizeTelegramGuestHandle(handle: string) {
  return handle.replace(/^@/,'').toLowerCase()
}
export const telegramGuestLevel = z.enum(['brief','read','work'])
export type TelegramGuestLevel = z.infer<typeof telegramGuestLevel>
export const telegramGuestInput = {user:userId.optional(), handle:telegramGuestHandle.optional(), level:telegramGuestLevel.optional(), action:z.enum(['enable','allow','revoke','status'])}
export const telegramGuestOutput = z.object({
  user:userId.optional(),agent:z.string(),pack:z.string(),allowed:z.boolean().optional(),level:telegramGuestLevel.optional(),enabled:z.boolean(),
  handleKnown:z.boolean().optional(),
  activity:z.object({accepted:z.number(),sent:z.number(),queued:z.number(),uncertain:z.number()}).optional(),
})
export const telegramGuestSchema = `
  create table if not exists telegram_guest_admin(scope text primary key);
  create table if not exists telegram_guest_handles(
    scope text not null, user text not null, handle text not null, seen_at integer not null,
    primary key(scope,user)
  );
  create table if not exists telegram_guest_denials(
    scope text not null, user text not null, handle text, seen_at integer not null,
    primary key(scope,user)
  );
  create table if not exists telegram_guest_access(
    scope text not null, user text not null, allowed integer not null check(allowed in (0,1)),
    level text not null default 'brief' check(level in ('brief','read','work')),
    primary key(scope,user)
  );
`

export function guestAccessDecision(db: DatabaseSync, scope: string, user: string) {
  return db.prepare('select allowed from telegram_guest_access where scope=? and user=?').get(scope,user)?.allowed
}

/** Both the live inbox and permission inspection use the same admission policy. */
export function telegramAdmission(db:DatabaseSync,scope:string,user:string,users:string[],invites:{hash:string}[],allowOverrides=true) {
  const explicit=allowOverrides?guestAccessDecision(db,scope,user):undefined
  if (explicit!==undefined) return explicit===1
  return users.includes(user) || !!db.prepare(`select 1 from telegram_links where scope=? and user=?
    and invite in(select value from json_each(?)) limit 1`).get(scope,user,JSON.stringify(invites.map(invite=>invite.hash)))
}

export function guestLevelDecision(db: DatabaseSync, scope: string, user: string) {
  const grant = db.prepare('select level from telegram_guest_access where scope=? and user=? and allowed=1').get(scope,user)
  return telegramGuestLevel.optional().parse(grant?.level)
}

export function currentTelegramGuestLevel(p: Pack, source: string, member: string) {
  const [,bot,user] = source.split(':')
  if (!bot || !user) return
  const path = resolve(p.dir,'../../server/server.sqlite')
  const db = new DatabaseSync(path,{readOnly:true,timeout:1500})
  try { return guestLevelDecision(db,[bot,p.id,member].join(':'),user) }
  finally { db.close() }
}

function privateFile(dir: string, name: string) {
  const path = join(dir,name)
  const stat = statSync(path)
  if (!stat.isFile() || (stat.mode & 0o077)!==0) throw Error('The Telegram settings files must be private.')
  return readFileSync(path,'utf8').trim()
}

export function currentTelegramOwner(p:Pack, scope:{source:string;member:string;repository:string;level?:TelegramGuestLevel}) {
  if (scope.level) return false
  try {
    const dir=resolve(p.dir,'../../server')
    const config=z.object({pack:z.uuid(),member:z.uuid(),owner:z.object({user:userId,repository:z.string()})})
      .parse(JSON.parse(privateFile(dir,'telegram.json')))
    const pin=z.object({user:userId}).parse(JSON.parse(privateFile(dir,'chief-telegram.json'))).user
    const bot=userId.parse(privateFile(dir,'telegram-bot-token').split(':',1)[0])
    return config.pack===p.id && config.member===scope.member && config.owner.user===pin &&
      config.owner.repository.toLowerCase()===scope.repository && scope.source==='telegram:'+bot+':'+pin
  } catch { return false }
}

function guestRoute(p: Pack) {
  const profile = resolve(p.dir,'../..')
  const dir = join(profile,'server')
  const config = z.object({
    pack:z.uuid(),member:z.uuid(),users:z.array(userId).default([]),
    invites:z.array(z.object({hash:z.string()})).default([]),
    owner:z.object({user:userId,repository:z.string().transform(value => value.toLowerCase())}),
  }).parse(JSON.parse(privateFile(dir,'telegram.json')))
  const pin = z.object({user:userId}).parse(JSON.parse(privateFile(dir,'chief-telegram.json'))).user
  const bot = userId.parse(privateFile(dir,'telegram-bot-token').split(':',1)[0])
  if (config.owner.user!==pin) throw Error('The Telegram owner connection must be reverified.')
  return {profile,dir,config,pin,bot,scope:[bot,config.pack,config.member].join(':')}
}

type GuestRoute = ReturnType<typeof guestRoute>

function guestGrant(db: DatabaseSync, route: GuestRoute, user: string) {
  const {config,scope}=route
  const allowed=telegramAdmission(db,scope,user,config.users,config.invites)
  return {allowed,level:allowed ? guestLevelDecision(db,scope,user) ?? 'brief' as const : undefined}
}

function writeGuestGrant(db: DatabaseSync,scope:string,user:string,allowed:boolean,level:TelegramGuestLevel = 'brief') {
  db.prepare(`insert into telegram_guest_access values(?,?,?,?)
    on conflict(scope,user) do update set allowed=excluded.allowed,level=excluded.level`)
    .run(scope,user,Number(allowed),level)
}

// Case authority is checked by the Workshop permission host before this helper
// is called. The same pinned route and admission rows serve the live inbox.
export function inspectPermissionGuest(p:Pack,query:string,change?:{enabled:boolean;level?:TelegramGuestLevel},guard:()=>void=()=>{}) {
  const route=guestRoute(p), {config,scope,pin,profile,dir}=route
  if (config.pack!==p.id || !p.rows('select 1 from active_agents where id=?',config.member).length)
    throw Error('The selected Pack does not own the active Telegram guest connection.')
  const matches=lookupPeopleBindings(profile,p.id,query)
  if (matches.length>1) throw Error('Several approved contacts match this name. Choose the exact Telegram account.')
  const recipient=matches[0]?.telegram || query
  const db=new DatabaseSync(join(dir,'server.sqlite'),{timeout:5000})
  try {
    db.exec(telegramGuestSchema)
    const id=userId.safeParse(recipient)
    const handle=telegramGuestHandle.safeParse(recipient)
    if (!id.success && !handle.success) throw Error('No approved contact or valid Telegram handle matches this person.')
    const observed = db.prepare(`select user from telegram_guest_handles where scope=? and (${id.success ? 'user' : 'handle'}=?)
      union select user from telegram_guest_denials where scope=? and (${id.success ? 'user' : 'handle'}=?)`).all(scope,id.success ? recipient : normalizeTelegramGuestHandle(recipient),scope,id.success ? recipient : normalizeTelegramGuestHandle(recipient))
    if (observed.length!==1) throw Error(observed.length ? 'Several observed Telegram accounts match. Choose the exact user ID.' : 'No verified private Telegram conversation matches this person. Have them open the Pack bot chat, or provide their observed exact ID.')
    const user=userId.parse(observed[0].user)
    if (user===pin) throw Error('Choose a guest account rather than the pinned instance owner.')
    const enabled=()=>!!db.prepare('select 1 from telegram_guest_admin where scope=?').get(scope)
    const state=()=>({enabled:enabled(),...guestGrant(db,route,user)})
    const before=state()
    if (change) {
      if (change.enabled && !change.level) throw Error('Specify brief, read or work access for the verified guest.')
      guard()
      db.exec('begin immediate')
      try {
        if (change.enabled) db.prepare('insert or ignore into telegram_guest_admin values(?)').run(scope)
        writeGuestGrant(db,scope,user,change.enabled,change.level)
        db.exec('commit')
      } catch(error) {db.exec('rollback');throw error}
    }
    const after=state()
    const agent=p.one('select name from active_agents where id=?',config.member).name
    const previousLevel=telegramGuestLevel.optional().parse(db.prepare('select level from telegram_guest_access where scope=? and user=?').get(scope,user)?.level)
    return {user,recipient:matches[0]?.name ?? query,member:config.member,agent,scope,before,after,previousLevel,contactVersion:matches[0]?.version,contactId:matches[0]?.id}
  } finally {db.close()}
}

export function manageTelegramGuest(p: Pack, c: Principal, input: z.infer<z.ZodObject<typeof telegramGuestInput>>): z.infer<typeof telegramGuestOutput> {
  c.guard()
  const route=guestRoute(p), {dir,config,pin,bot,scope}=route
  const agent = String(p.rows('select name from agents where id=?',config.member)[0]?.name ?? 'the Telegram agent')
  if (config.owner.user!==pin || input.user===pin) throw Error('Choose a guest account for '+agent+'.')
  if (input.action==='allow' && !input.level) throw Error('Choose a Telegram access level: brief, read, or work.')
  if (input.handle && (input.action!=='status' || input.user)) throw Error('Use a handle by itself to read status. Access changes require a numeric Telegram user ID.')
  if (input.action!=='enable' && !input.user && !input.handle) throw Error('Supply the exact Telegram user ID or use a Telegram handle to look up status for '+agent+'.')
  if (!(c.chiefStaff || c.privateAccess && !c.readOnlyTask && p.id===config.pack && c.member===config.member &&
      c.telegramOwnerRepository===config.owner.repository && !c.telegramGuestLevel))
    throw Error('Use the owner’s private Chief or '+agent+' chat.')
  const origin = p.rows(`select t.input, json_extract(e.body,'$.text') text from segments s
    join tasks t on t.id=s.task join events e on e.task=t.id and e.thread=t.thread
    where s.id=? and t.parent is null and e.kind='text' and e.author='owner'
      and json_extract(e.body,'$.requestKey') is not null order by e.rowid limit 1`,c.run)[0]
  if (!origin || origin.input!==origin.text)
    throw Error('Use a direct owner request to manage Telegram guests.')
  if (input.action==='enable' && (!c.chiefStaff ||
      !/\b(?:enable|install|add|provision)\b[^\n.!?]{0,80}\b(?:telegram|guest)\b/i.test(origin.text) ||
      /\b(?:do not|don['’]t|never)\s+(?:enable|install|add|provision)\b/i.test(origin.text)))
    throw Error('Ask Chief directly to enable the Telegram guest tool for '+agent+'.')
  if (input.action==='allow' || input.action==='revoke') {
    const verb = input.action==='allow' ? '(?:add|allow|approve|grant|enable)' : '(?:remove|revoke|block|disable)'
    const authorized = new RegExp('\\b'+verb+'\\b[^\\n.!?]{0,80}(?<!\\d)'+input.user+'(?!\\d)','i').test(origin.text)
    const reversed = new RegExp('\\b(?:do not|don[’\']t|never)\\s+'+verb+'\\b','i').test(origin.text)
    const levelPattern = input.level==='read' ? /\b(?:read|research)\b/i :
      input.level==='work' ? /\b(?:work|operator)\b/i : /\b(?:brief|answer.only)\b/i
    if (input.action==='allow' && !levelPattern.test(origin.text))
      throw Error('The owner’s request must specify this Telegram access level.')
    if (!authorized || reversed)
      throw Error('The owner’s message must request this change for the exact Telegram user ID.')
  }
  const db = new DatabaseSync(join(dir,'server.sqlite'),{timeout:5000})
  try {
    db.exec(telegramGuestSchema)
    const base = {agent,pack:String(p.one('select name from pack').name)}
    if (input.action==='enable') {
      c.guard()
      db.prepare('insert or ignore into telegram_guest_admin values(?)').run(scope)
      return {...base,enabled:true}
    }
    const enabled = !!db.prepare('select 1 from telegram_guest_admin where scope=?').get(scope)
    if (!enabled) throw Error('Have Chief enable the Telegram guest tool before applying access changes.')
    const matches = input.handle ? db.prepare('select user from telegram_guest_handles where scope=? and handle=?').all(scope,normalizeTelegramGuestHandle(input.handle)) : []
    if (input.handle && matches.length!==1) return {...base,enabled,handleKnown:false}
    const user = userId.parse(input.user ?? matches[0]?.user)
    if (user===pin) throw Error('Choose a guest account for '+agent+'.')
    if (input.action!=='status') {
      c.guard()
      writeGuestGrant(db,scope,user,input.action==='allow',input.level)
    }
    const {allowed,level}=guestGrant(db,route,user)
    const activity = input.action==='status' && allowed && db.prepare("select 1 from sqlite_master where name='telegram_turns'").get()
      ? db.prepare(`select count(*) filter(where delivery='accepted') accepted,
        count(*) filter(where delivery='sent') sent, count(*) filter(where delivery='queued') queued,
        count(*) filter(where delivery='uncertain') uncertain from telegram_turns where user=? and scope in(?,?,?)`)
        .get(user,scope,scope+':owner:guest:'+user+':read:'+config.owner.repository,scope+':owner:guest:'+user+':work:'+config.owner.repository)
      : undefined
    return {...base,user,enabled,allowed,level,...(input.handle && {handleKnown:true}),...(activity && {activity:telegramGuestOutput.shape.activity.parse(activity)})}
  } finally { db.close() }
}
