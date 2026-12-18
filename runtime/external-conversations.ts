import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { telegramOwnerReplies } from './telegram-owner.ts'
import { telegramReplies, telegramReply } from './telegram-format.ts'

const accountId = z.string().regex(/^[1-9]\d{0,15}$/)
const messageId = z.number().safe().int().positive()
export const externalConversationId = z.string().regex(/^[a-f0-9]{64}$/)
export const externalMessageId = z.string().regex(/^[1-9]\d{0,15}(?:-legacy-(?:brief|\d{1,15}-[0-9a-f-]{36}-\d{1,4}))?$/)
const argumentsSchema = z.object({pack:z.uuid().optional(),conversation:externalConversationId.optional(),before:messageId.optional(),historicalReplies:z.literal(true).optional()})
const telegramRoute = z.object({
  pack:z.uuid(), member:z.uuid(), owner:z.object({user:accountId,repository:z.string()}).optional(),
})
const maxPage = 80

export interface ExternalConversationSummary {
  id: string
  channel: 'telegram'
  participant: string
  pack: string
  agent: string
  at: number | null
}

export interface ExternalConversationMessage {
  id: string
  direction: 'incoming' | 'outgoing'
  text: string
  at: number | null
  sender: string
  delivery: 'confirmed' | 'unverified'
  position: number
}

export interface ExternalConversations {
  pack?: string
  conversations: ExternalConversationSummary[]
  messages: ExternalConversationMessage[]
  before: number | null
}

function privateText(path: string) {
  const stat = statSync(path)
  if (!stat.isFile() || (stat.mode & 0o077)!==0) throw Error('Telegram setup files must be private.')
  return readFileSync(path,'utf8').trim()
}

function has(db: DatabaseSync, table: string) {
  return !!db.prepare("select 1 from sqlite_schema where type='table' and name=?").get(table)
}

type DirectoryRow = {user:string;handle:string|null;at:number|null;latest:number}
type TranscriptRow = {
  message:number; direction:'incoming'|'outgoing'; text:string; at:number|null; origin:string|null;
  scope:string|null; priorAnswer:string|null;
}
type Route = {
  db:DatabaseSync; project:Pack; bot:string; member:string; agent:string; pack:string;
  base:string; owner:string; pinned:string; repository:string; wire:string; hasWire:boolean;
}

function readRoute<T>(profile: string, projects: readonly Pack[], read: (route:Route)=>T): T|undefined {
  const dir=join(profile,'server')
  const file=join(dir,'server.sqlite')
  const route=join(dir,'telegram.json')
  if (!existsSync(file) || !existsSync(route)) return

  const telegram=telegramRoute.parse(JSON.parse(privateText(route)))
  const bot=accountId.parse(privateText(join(dir,'telegram-bot-token')).split(':',1)[0])
  const project=projects.find(pack=>pack.id===telegram.pack)
  const agent=project?.rows('select name from agents where id=?',telegram.member)[0]?.name as string|undefined
  if (!project || !agent) return
  const pack=project.one('select name from pack').name as string
  const ownerPin=join(dir,'chief-telegram.json')
  const pinned=existsSync(ownerPin)
    ? z.object({user:accountId}).parse(JSON.parse(privateText(ownerPin))).user
    : ''
  const owner=telegram.owner?.user??''
  const base=[bot,telegram.pack,telegram.member].join(':')
  const db=new DatabaseSync(file,{readOnly:true,timeout:1000})
  try {
    if (!has(db,'telegram_turns') || !has(db,'telegram_chief_origins') || !has(db,'telegram_guest_handles')) return
    const hasWire=has(db,'telegram_conversation_messages')
    const wire=hasWire
      ? 'select user,message,direction,text,at from telegram_conversation_messages where scope=$base'
      : 'select null user,null message,null direction,null text,null at where 0'
    return read({db,project,bot,member:telegram.member,agent,pack,base,owner,pinned,
      repository:telegram.owner?.repository.toLowerCase()??'',wire,hasWire})
  } finally { db.close() }
}

const originScope=`(t.scope=$base or t.scope=$base||':owner:guest:'||t.user||':read:'||$repository
  or t.scope=$base||':owner:guest:'||t.user||':work:'||$repository)`

function wireArgs(route: Route) { return {base:route.base,repository:route.repository} }

function directory(route: Route) {
  const {db,wire,owner,pinned}=route
  const list=db.prepare(`with wire as (${wire}), entries as (
    select t.user,t.message_id message,o.at
    from telegram_turns t left join telegram_chief_origins o on o.scope=t.scope and o.update_id=t.update_id
    where ${originScope} and (t.text!='' or o.origin is not null)
    union all select user,message,at from wire
  )
  select e.user,h.handle,max(e.at) at,max(e.message) latest
  from entries e left join telegram_guest_handles h on h.scope=$base and h.user=e.user
  where e.user!=$owner and e.user!=$pinned
  group by e.user order by at desc,latest desc,e.user`)
  return (list.all({...wireArgs(route),owner,pinned}) as DirectoryRow[]).map(row=>({
    recipient:row.user,
    summary:{id:createHash('sha256').update(route.base+':'+row.user).digest('hex'),channel:'telegram' as const,
      participant:row.handle ? '@'+row.handle : 'Telegram user '+row.user,pack:route.pack,agent:route.agent,at:row.at},
  }))
}

function readRows(route: Route, recipient: string, before: number|null, selected: number|null) {
  const {db,wire}=route
  const selection=selected===null ? '($before is null or message<$before)' : 'message=$selected'
  const page:Record<string,number|null>=selected===null ? {before} : {selected}
  const query=db.prepare(`with wire as (${wire}), old as (
    select t.message_id message,t.scope,t.text,t.answer,t.delivery,o.origin,o.at
    from telegram_turns t left join telegram_chief_origins o on o.scope=t.scope and o.update_id=t.update_id
    where t.user=$recipient and ${originScope} and (t.text!='' or o.origin is not null)
  ), visible as (
    select w.message,w.direction,w.text,w.at,null origin,o.scope,
      case when o.scope=$base and o.delivery='sent' then o.answer end priorAnswer
      from wire w left join old o on w.direction='incoming' and w.message=o.message where w.user=$recipient
    union all
    select o.message,'incoming',o.text,o.at,o.origin,o.scope,
      case when o.scope=$base and o.delivery='sent' then o.answer end priorAnswer
    from old o where not exists(select 1 from wire w where w.user=$recipient and w.message=o.message)
  ) select * from visible where ${selection} order by message desc limit ${maxPage + 1}`)
  return query.all({...wireArgs(route),recipient,...page}) as TranscriptRow[]
}

function renderRows(route: Route, recipient: string, summary: ExternalConversationSummary, page: TranscriptRow[], includeHistoricalReplies: boolean) {
  const {project,member,bot,repository,db,wire}=route
  const org=page.flatMap(row=>row.origin ? [row.origin] : [])
  const historical=new Map(org.length ? project.rows(`
    select e.id,json_extract(e.body,'$.text') text
    from events e join telegram_owner_chats c on c.thread=e.thread
    where e.id in(select value from json_each(?)) and c.member=? and c.source in (?,?)
      and c.repository=? and e.kind='text' and e.author='owner'
      and not exists(select 1 from hidden_messages h where h.event=e.id)`,
    JSON.stringify(org),member,`telegram:${bot}:${recipient}:read`,`telegram:${bot}:${recipient}:work`,repository)
    .map(row=>[row.id,row.text]) : [])
  const rendered:ExternalConversationMessage[]=[]
  const attempts = includeHistoricalReplies && has(db,'telegram_chief_posts') ? db.prepare('select event,at from telegram_chief_posts where scope=?') : undefined
  const hasArchive = includeHistoricalReplies && page.some(row=>row.origin || row.priorAnswer)
  const sent = hasArchive && route.hasWire ? db.prepare(`with wire as (${wire}) select message,text,at from wire where user=$recipient and direction='outgoing'`) : undefined
  const confirmed=sent?.all({base:route.base,recipient}) as {message:number;text:string;at:number|null}[]|undefined
  const wireText=new Set(confirmed?.map(row=>row.text))
  // The actual Telegram log takes over once provider confirmations are available.
  const firstConfirmation=(confirmed??[]).reduce((first,row)=>Math.min(first,row.at??Infinity),Infinity)
  const firstConfirmationId=(confirmed??[]).reduce((first,row)=>Math.min(first,row.message),Infinity)
  const legacy=new Map<string,ExternalConversationMessage[]>()
  if (attempts && org.length) for (const level of ['read','work'] as const) {
    const scope=`${route.base}:owner:guest:${recipient}:${level}:${repository}`
    const anchors=new Map(page.flatMap(row=>row.scope===scope && row.origin && historical.has(row.origin) ? [[row.origin,row.message] as const] : []))
    if (!anchors.size) continue
    const reservations=new Map((attempts.all(scope) as {event:string;at:number}[]).map(row=>[row.event,row.at]))
    const replies=telegramOwnerReplies(project,{source:`telegram:${bot}:${recipient}`,member,repository,level},[...anchors.keys()])
    for (const reply of replies) {
      const message=anchors.get(reply.origin)
      if (message===undefined) continue
      const parts=telegramReplies(reply.text)
      for (const [part,formatted] of parts.entries()) {
        const at=reservations.get(part ? `${reply.id}:${part}` : reply.id)
        if (at===undefined || at>=firstConfirmation) continue
        // A provider timestamp is rounded to seconds. Suppress a corresponding
        // capture from the first deployment without conflating identical older replies.
        if (confirmed?.some(row=>row.message>message && row.text===formatted.text && row.at!==null &&
          row.at>=at-999 && row.at<=at+30_000)) continue
        const rows=legacy.get(reply.origin)??[]
        rows.push({id:`${message}-legacy-${at}-${reply.id}-${String(part).padStart(4,'0')}`,sender:route.agent,direction:'outgoing',
          delivery:'unverified',text:formatted.text,at,position:message*2+1})
        legacy.set(reply.origin,rows)
      }
    }
  }
  for (const row of page) {
    const text=row.origin ? historical.get(row.origin) : row.text
    if (typeof text!=='string' || !text.trim()) continue
    rendered.push({id:String(row.message),direction:row.direction,text,at:row.at,delivery:'confirmed',
      sender:row.direction==='incoming' ? summary.participant : route.agent,position:row.message*2})
    if (row.origin) rendered.push(...legacy.get(row.origin)??[])
    if (includeHistoricalReplies && row.priorAnswer && row.message < firstConfirmationId) {
      const answer=telegramReply(row.priorAnswer).text
      if (answer.trim() && !wireText.has(answer)) rendered.push({id:`${row.message}-legacy-brief`,sender:route.agent,direction:'outgoing',
        delivery:'unverified',text:answer,at:null,position:row.message*2+1})
    }
  }
  return rendered.sort((a,b)=>a.position-b.position || a.id.localeCompare(b.id,'en',{numeric:true}))
}

export function externalConversations(profile: string, projects: readonly Pack[], args: unknown): ExternalConversations {
  const {pack,conversation,before,historicalReplies}=argumentsSchema.parse(args)
  const empty:ExternalConversations={...(pack && {pack}),conversations:[],messages:[],before:null}
  return readRoute(profile,pack ? projects.filter(project=>project.id===pack) : projects,route=>{
    const entries=directory(route)
    const conversations=entries.map(row=>row.summary)
    const selected=entries.find(row=>row.summary.id===conversation)
    if (!selected) return {...empty,conversations}
    const {recipient,summary}=selected
    const rows=readRows(route,recipient,before??null,null)
    const page=rows.slice(0,maxPage)
    return {...empty,conversations,messages:renderRows(route,recipient,summary,page,historicalReplies===true),
      before:rows.length>maxPage ? page.at(-1)?.message??null : null}
  })??empty
}

export function externalConversationMessage(profile: string, projects: readonly Pack[], conversation:string, id:string) {
  const message=messageId.parse(Number(id.split('-',1)[0]))
  const selected=readRoute(profile,projects,route=>{
    const entry=directory(route).find(row=>row.summary.id===conversation)
    if (!entry) return
    const row=renderRows(route,entry.recipient,entry.summary,readRows(route,entry.recipient,null,message),true).find(row=>row.id===id)
    return row && {project:route.project,summary:entry.summary,message:row}
  })
  if (!selected) throw Error('This external message is no longer available. Reopen its conversation.')
  return selected
}
