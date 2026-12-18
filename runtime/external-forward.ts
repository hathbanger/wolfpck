import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { chiefChat } from './command-center.ts'
import { trackConversationWork } from './conversation-work.ts'
import { externalConversationId, externalConversationMessage, externalMessageId } from './external-conversations.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'

const sourceRef = z.strictObject({conversation:externalConversationId,message:externalMessageId})
const sendRef = sourceRef.extend({
  key:z.uuid(), revision:z.string().regex(/^[a-f0-9]{64}$/), destination:z.uuid(),
  instruction:z.string().max(16000).transform(value=>value.trim()),
})
const digest = (value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

type Destination = {id:string;pack:string;thread:string;member:string;name:string;packName:string;kind:'chief'|'agent'}

function destinations(center: Pack|undefined, project: Pack): Destination[] {
  const chief=chiefChat(center)
  const packName=project.one('select name from pack').name as string
  const personal=project.rows(`select h.id thread,a.id member,a.name from app_threads h
    join roster_agents a on a.id=h.owner where h.peer is null
      and not exists(select 1 from groups where id=h.id) order by a.name collate nocase,a.id,h.id`) as
      {thread:string;member:string;name:string}[]
  return [
    ...(center && chief ? [{id:String(chief.thread),pack:center.id,thread:String(chief.thread),member:String(chief.member),
      name:'Chief',packName:'Command Center',kind:'chief' as const}] : []),
    ...personal.map(row=>({...row,id:row.thread,pack:project.id,packName,kind:'agent' as const})),
  ]
}

function source(profile: string, projects: readonly Pack[], ref:z.infer<typeof sourceRef>) {
  const {project,summary,message}=externalConversationMessage(profile,projects,ref.conversation,ref.message)
  if (scrub(message.text)!==message.text) throw Error('This message may contain credentials and cannot be forwarded.')
  const quote={sender:message.sender,text:message.text,channel:summary.channel,direction:message.direction,delivery:message.delivery}
  return {project,quote,revision:digest([project.id,ref.conversation,ref.message,quote])}
}

export function externalForwardOptions(profile: string, center: Pack|undefined, projects: readonly Pack[], args: unknown) {
  const selected=source(profile,projects,sourceRef.parse(args))
  return {quote:selected.quote,revision:selected.revision,destinations:destinations(center,selected.project)}
}

function received(pack: Pack, key: string, binding: string) {
  const event=pack.rows(`select e.thread,e.task,t.root,json_extract(e.body,'$.externalForward') binding
    from events e left join tasks t on t.id=e.task where e.id=? and e.author='owner' and e.kind='text'`,key)[0]
  if (!event) return
  if (event.binding!==binding || event.root!==key || !event.task)
    throw Error('This forward attempt conflicts with an existing destination message.')
  return {pack:pack.id,thread:String(event.thread),event:key,task:String(event.task)}
}

export function externalForwardSend(profile: string, center: Pack|undefined, projects: readonly Pack[], args: unknown) {
  const ref=sendRef.parse(args)
  if (scrub(ref.instruction)!==ref.instruction) throw Error('Remove credentials from the instruction before forwarding.')
  const binding=digest(ref)
  const packs=center ? [center,...projects] : projects
  const db=new DatabaseSync(join(profile,'server','server.sqlite'),{timeout:1000})
  let chosen: Destination
  let quote: ReturnType<typeof source>['quote']
  try {
    db.exec('create table if not exists external_forwards(id text primary key,binding text not null,pack text not null)')
    const reservation=db.prepare('select binding,pack from external_forwards where id=?')
    const prior=reservation.get(ref.key)
    if (prior) {
      if (prior.binding!==binding) throw Error('This forward attempt is bound to the original message, destination and instruction.')
      const target=packs.find(pack=>pack.id===prior.pack)
      const receipt=target && received(target,ref.key,binding)
      if (receipt) return receipt
    }
    const selected=source(profile,projects,ref)
    quote=selected.quote
    if (selected.revision!==ref.revision) throw Error('This external message changed. Select it again before forwarding.')
    const available=destinations(center,selected.project)
    const destination=available.find(row=>row.id===ref.destination)
    if (!destination) {
      if (prior) throw Error('The previous forward still belongs to the original destination. Check that chat before retrying.')
      return {status:'target-unavailable-unreserved' as const,destinations:available}
    }
    chosen=destination
    db.prepare('insert or ignore into external_forwards values(?,?,?)').run(ref.key,binding,chosen.pack)
    const saved=reservation.get(ref.key)
    if (saved?.binding!==binding || saved.pack!==chosen.pack)
      throw Error('This forward attempt is bound to the original message, destination and instruction.')
  } finally { db.close() }

  const destination=packs.find(pack=>pack.id===chosen.pack)
  if (!destination) throw Error('The selected personal chat is no longer available.')
  return destination.tx(()=>{
    const receipt=received(destination,ref.key,binding)
    if (receipt) return receipt
    const valid=chosen.kind==='chief' ? chiefChat(destination)?.thread===chosen.thread
      : destinations(undefined,destination).some(row=>row.thread===chosen.thread && row.member===chosen.member)
    if (!valid) throw Error('The selected personal chat is no longer available.')
    const text=ref.instruction || 'Review this external message and tell me what follow-up it needs.'
    destination.run('insert into roots(id,objective) values(?,?)',ref.key,text)
    const task=destination.task(ref.key,chosen.member,chosen.thread,text)
    if (chosen.kind==='chief') destination.run('insert into chief_requests values(?)',task)
    const event=destination.event(chosen.thread,task,'owner','text',{
      text,quote:{...quote,external:{conversation:ref.conversation,message:ref.message}},externalForward:binding,
    },ref.key)
    trackConversationWork(destination,chosen.thread,task,text,event)
    return {pack:destination.id,thread:chosen.thread,event,task}
  })
}
