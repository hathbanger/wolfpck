import { answerable } from './answerable.ts'
import type { TelegramGuestLevel } from './telegram-guest-access.ts'
import { attachConnectorImage, attachTelegramUpload, type TelegramUpload, type ConnectorImage } from './chat-uploads.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { trackConversationWork } from './conversation-work.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'
import { ownerIntent, startOwnerIntent } from './extensions/registry.ts'

export const telegramRepository = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/).refine(
  value => !/\/(?:\.{1,2}|.*\.git)$/.test(value),
).transform(value => value.toLowerCase())

export const telegramOwnerSource = z.string().regex(/^telegram:[1-9]\d{0,15}:[1-9]\d{0,15}$/)

export const telegramOwnerMigration = `
  create table if not exists telegram_owner_chats (
    source text not null, member text not null references agents(id), repository text not null,
    thread text not null unique references threads(id), primary key(source,member,repository)
  );
  drop view app_threads;
  create view app_threads as
    select h.* from active_threads h
    where not exists(select 1 from slack_conversations s where s.thread=h.id)
      and not exists(select 1 from telegram_owner_chats t where t.thread=h.id);
  pragma user_version=82
`

type Scope = {source: string; member: string; repository: string; level?: Exclude<TelegramGuestLevel,'brief'>}
const scopeSource = (scope: Scope) => scope.level ? scope.source+':'+scope.level : scope.source

function chat(p: Pack, scope: Scope) {
  return p.rows(`select t.thread from telegram_owner_chats t join active_threads h on h.id=t.thread
    where t.source=? and t.member=? and t.repository=?`,scopeSource(scope),scope.member,scope.repository)[0]?.thread as string | undefined
}

export function telegramTaskScope(p: Pack, root: string) {
  const row = p.rows(`select c.repository,c.source,c.member from tasks t join telegram_owner_chats c on c.thread=t.thread
    where t.root=? and t.parent is null order by t.rowid limit 1`,root)[0]
  if (!row) return
  const [protocol,bot,user,level] = row.source.split(':')
  return {repository:row.repository as string,source:[protocol,bot,user].join(':'),
    member:row.member as string,level:level as TelegramGuestLevel | undefined}
}

export function telegramOwnerRepository(p: Pack, root: string): string | undefined {
  return telegramTaskScope(p,root)?.repository
}

export function telegramOwnerMessage(p: Pack, scope: Scope, key: string, text: string, image?: ConnectorImage, connectedReply?:string, upload?: TelegramUpload) {
  if (upload && (scope.level || image)) throw Error('Send one attachment from the private owner chat.')
  return p.tx(()=>{
    const {member,repository} = scope
    const home = p.one(`select h.binding from threads h join app_threads a on a.id=h.id where h.owner=? and h.peer is null
      and not exists(select 1 from groups where id=h.id) order by h.rowid limit 1`,member)
    let thread = chat(p,scope)
    if (!thread) {
      thread = randomUUID()
      p.run('insert into threads(id,owner,binding) values(?,?,?)',thread,member,home.binding)
      p.run('insert into telegram_owner_chats values(?,?,?,?)',scopeSource(scope),member,repository,thread)
    } else {
      p.run('update threads set binding=? where id=? and binding!=?',home.binding,thread,home.binding)
    }
    const previous = p.rows(`select e.id,e.thread from commands c join conversation_work w on w.task=c.result
      join events e on e.id=w.origin where c.id=?`,key)[0]
    if (previous) {
      if (previous.thread!==thread) throw Error('This request belongs to a different conversation.')
      return String(previous.id)
    }
    if (!scope.level && !upload && ownerIntent(p,text)) {
      const started = startOwnerIntent(p,{thread,key,text,surface:'connector'})!
      p.run('insert into commands values(?,?)',key,started.task)
      return started.origin
    }
    p.run(`insert into roots(id,objective,context_root) values(?,?,(
      select coalesce(r.context_root,r.id) from threads h join roots r on r.id=h.root where h.id=?))`,key,text,thread)
    p.run('update threads set root=? where id=?',key,thread)
    const task = p.task(key,member,thread,text)
    const origin = p.event(thread,task,'owner','text',{text,requestKey:key,...(connectedReply && {connectedReply})})
    p.run('insert into commands values(?,?)',key,task)
    if (image) attachConnectorImage(p,thread,task,origin,image)
    if (upload) attachTelegramUpload(p,thread,task,origin,upload)
    trackConversationWork(p,thread,task,text,origin)
    return origin
  })
}

export function telegramOwnerReplies(p: Pack, scope: Scope, origins: string[]) {
  const thread = chat(p,scope)
  if (!thread || !origins.length) return []
  return p.rows(`select distinct e.id,w.origin,case
    when e.kind='card' then '**Needs your input**'||char(10)||char(10)||json_extract(c.scope,'$.question')||
      coalesce(char(10)||char(10)||json_extract(c.scope,'$.context'),'')||
      coalesce(char(10)||char(10)||(select group_concat('- '||value,char(10)) from json_each(c.scope,'$.answers')),'')||
      char(10)||char(10)||'Reply here with \`answer '||substr(c.id,1,8)||'-'||c.version||': your answer\`.'
    when e.kind='approval' then 'This task needs your approval in Wolfpack.'
    when e.kind='error' then 'The task stopped before it could return a result. Check the task in Wolfpack.'
    else json_extract(e.body,'$.text') end text
    from conversation_work w join tasks lead on lead.id=w.task
    join tasks t on t.root=lead.root join events e on e.task=t.id and e.thread=w.thread
    left join cards c on e.kind='card' and c.id=json_extract(e.body,'$.id')
    left join operations o on e.kind='approval' and o.id=json_extract(e.body,'$.id')
    where w.thread=? and w.origin in(select value from json_each(?))
      and not exists(select 1 from hidden_messages h where h.event=e.id)
      and (e.kind='text' and e.author=? or e.kind='error' and e.author='system' and t.state in ('blocked','interrupted')
        or c.state='pending' and c.kind='input' and json_extract(c.scope,'$.assignmentQuestion')=1
        or o.state='pending')
    order by e.rowid`,thread,JSON.stringify(origins),scope.member)
    .filter(row=>typeof row.text==='string' && row.text.trim())
    .map(row=>({id:String(row.id),origin:String(row.origin),text:scrub(row.text)}))
}

export function telegramOwnerAnswer(p: Pack, scope: Scope, origins: string[], key: string, reference: string, answer: string) {
  const thread = chat(p,scope)
  if (!thread || !origins.length) return false
  return p.tx(()=>{
    if (p.rows('select 1 from commands where id=? and result=?',key,thread).length) return true
    const matches = p.rows(`select c.*,t.thread from conversation_work w join tasks lead on lead.id=w.task
      join tasks t on t.root=lead.root join roots r on r.id=t.root join cards c on c.task=t.id
      where w.thread=? and w.origin in(select value from json_each(?)) and r.cancelled=0
        and c.kind='input' and c.state='pending' and ${answerable}
        and json_extract(c.scope,'$.assignmentQuestion')=1
        and json_extract(c.scope,'$.originThread')=w.thread
        and substr(c.id,1,8)||'-'||c.version=?`,thread,JSON.stringify(origins),reference)
    if (matches.length!==1) return false
    p.answerAssignmentQuestion(matches[0],answer,true)
    p.run('insert into commands values(?,?)',key,thread)
    return true
  })
}
