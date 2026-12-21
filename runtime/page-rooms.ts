import {randomBytes} from 'node:crypto'
import {z} from 'zod'
import type {AgentIdentity} from './extensions/api.ts'
import type {Pack} from './store.ts'
import {ensurePlanOwner,linkPlanAgent,linkedPlanAgent} from './people.ts'
import {activeParticipant,digest,profiles,requirePlanGrant,type Participant} from './page-work.ts'

export const roomSchema=`
  create table if not exists page_rooms(
    id text primary key, page text not null references pages(token), revision text not null, reader text not null,
    person text not null, session text not null, expires integer not null, fingerprint text, identity text,
    approved integer, ended integer
  );
  create unique index if not exists active_page_room on page_rooms(page,reader) where ended is null;
`
const hex=z.string().regex(/^[0-9a-f]{48}$/)
export const roomActions=[
  z.strictObject({action:z.literal('invite'),revision:z.string().length(64)}),
  z.strictObject({action:z.literal('admit'),room:hex,fingerprint:z.string().length(64)}),
  z.strictObject({action:z.literal('end'),room:hex}),
  z.strictObject({action:z.literal('say'),room:hex,key:z.uuid(),text:z.string().trim().min(1).max(2000)}),
] as const
const operations=z.discriminatedUnion('action',roomActions)
export function manageRoom(p:Pack,page:string,actor:Participant,reader:string,op?:z.infer<typeof operations>) {
  const now=Date.now()
  if (op?.action==='end') {
    p.run('update page_rooms set ended=? where id=? and page=? and reader=? and ended is null',now,op.room,page,reader)
    return
  }
  if (op?.action==='invite') {
    const {profile}=requirePlanGrant(p,actor,page,op.revision,'agents')
    const person=profile.person ?? (actor.owner ? ensurePlanOwner(profiles(p),actor.viewer) : undefined)
    if (!person) throw Error('Link a profile first')
    p.tx(()=>{
      p.run('update page_rooms set ended=? where page=? and reader=? and ended is null and expires<=?',now,page,reader,now)
      p.run(`insert or ignore into page_rooms(id,page,revision,reader,person,session,expires)
        values(?,?,?,?,?,?,?)`,randomBytes(24).toString('hex'),page,op.revision,reader,person,actor.session!,now+10*60000)
    })
  }
  const room=p.rows('select * from page_rooms where page=? and reader=? and ended is null and expires>?',page,reader,now)[0]
  if (!room) {
    if (op) throw Error('Room expired')
    return
  }
  if (actor.session!==room.session) {
    if (op) throw Error('Open the session that invited the agent')
    return {id:room.id,otherSession:true,active:false,expires:room.expires}
  }
  const {profile}=requirePlanGrant(p,actor,page,room.revision,'agents')
  if (profile.person!==room.person) throw Error('Profile changed')
  const agent:AgentIdentity|undefined=room.identity ? JSON.parse(room.identity) : undefined
  if (op?.action==='admit') {
    if (room.id!==op.room || !agent || room.fingerprint!==op.fingerprint) throw Error('Check agent identity')
    if (!room.approved) {
      linkPlanAgent(profiles(p),room.person,room.fingerprint,agent)
      room.expires=now+3600000
      p.run('update page_rooms set approved=?,expires=? where id=?',now,room.expires,room.id)
      room.approved=now
    }
  }
  if (op?.action==='say' && (op.room!==room.id || !room.approved)) throw Error('Room unavailable')
  return {id:room.id,expires:room.expires,active:!!room.approved,
    ...(agent && {name:agent.name,keyId:agent.keyId,fingerprint:room.fingerprint})}
}

export const agentOperations=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('join')}),
  z.strictObject({action:z.literal('read')}),
  z.strictObject({action:z.literal('vote'),choice:z.number().int().min(0).max(9),key:z.uuid()}),
  z.strictObject({action:z.literal('say'),key:z.uuid(),text:z.string().trim().min(1).max(2000)}),
])
export function resolveSeat(p:Pack,page:string,id:string,agent:AgentIdentity,join:boolean) {
  const room=p.one('select * from page_rooms where id=? and page=? and ended is null and expires>?',id,page,Date.now())
  const actor=activeParticipant(p,room.session)
  const {body,profile}=requirePlanGrant(p,actor,page,room.revision,'agents')
  if (room.person!==profile.person || !agent.keyId || !agent.source || !agent.agent) throw Error('Room unavailable')
  const fingerprint=digest(agent.source,agent.agent,agent.keyId)
  if (join && !room.fingerprint) {
    p.run('update page_rooms set identity=?,fingerprint=? where id=? and fingerprint is null',JSON.stringify(agent),fingerprint,id)
    return
  }
  if (room.fingerprint!==fingerprint) throw Error('This room belongs to a different agent')
  if (join && !room.approved) return
  if (!room.approved) throw Error('Waiting for admission')
  if (!linkedPlanAgent(profiles(p),room.person,fingerprint)) throw Error('Agent no longer linked')
  return {actor,fingerprint,body,display:profile.display}
}
