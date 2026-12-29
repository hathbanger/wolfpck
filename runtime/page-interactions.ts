import { z } from 'zod'
import type { Pack } from './store.ts'
import { packAlphaContacts } from './command-center-home.ts'
import { wateringHoleFor } from './watering-hole.ts'
import { scrub } from './credential-redaction.ts'
import { pageAccessFor,publishPage,settlePageRules, type PageBody } from './pages.ts'
import { readOwnerReportPage } from './owner-report-page.ts'
import { planProfile,claimedIdentities } from './people.ts'
import { noteActions, pageNotes } from './page-notes.ts'
import { roomSchema,roomActions,manageRoom,resolveSeat,agentOperations } from './page-rooms.ts'
import { planExecution } from './plan-execution.ts'
import { pageRevision,accountRule,digest,profiles,hostedDocument,planWork,queuePlan,startOwnerRoomWork,requirePlanGrant,pageWorkSchema,ownerRoomExperiment,type Participant } from './page-work.ts'
import type { AgentIdentity } from './extensions/api.ts'
import { currentRoomAssignment,roomHasReaders,roomOwnerUpdates,roomExperiments,shareRoomResult } from './watering-work.ts'
import { listRoomChanges,readRoomChange } from './watering-code.ts'
import { awaitReply,postToRoom,roomDraft,roomMessages,type RoomSponsor } from './watering-queue.ts'

export const pageInteractionSchema = pageWorkSchema + roomSchema + `
  create table if not exists page_turns(
    page text not null, reader text not null, request text not null, revision text not null,
    speaker text not null, primary key(page,reader,request)
  );
  create table if not exists page_dialogue (
    page text not null, reader text not null, request text not null, member text not null references agents,
    question text not null, answer text, started integer not null,
    primary key(page,reader,request)
  );
  create index if not exists page_dialogue_recent on page_dialogue(started);
  create table if not exists page_ballots (
    page text not null references pages(token), reader text not null, choice integer not null,
    primary key(page,reader)
  );
  create table if not exists page_actions (
    page text not null references pages(token), reader text not null, request text not null, choice integer,
    primary key(page,reader,request)
  );
  create unique index if not exists page_close on page_actions(page) where choice is null;
  create table if not exists page_leads (
    page text primary key references pages(token), member text not null references agents
  );
`

const revision=z.string().regex(/^[0-9a-f]{64}$/)
const tokenId=z.string().regex(/^[0-9a-f]{48}$/)
const experimentRef={revision,source:z.uuid(),evidence:revision}
const experimentText=z.string().trim().min(1).max(1000)
export const pageOperation = z.discriminatedUnion('action', [
  ...roomActions,
  ...noteActions,
  z.strictObject({action:z.literal('draft')}),
  z.strictObject({action:z.literal('changes')}),
  z.strictObject({action:z.literal('change'),number:z.number().int().positive(),path:z.string().min(1).max(1000).optional()}),
  z.strictObject({action:z.literal('discuss'),key:z.uuid(),text:z.string().trim().min(1).max(2000)}),
  z.strictObject({action:z.literal('work'),revision,key:z.uuid(),post:z.string().regex(/^[0-9a-f]{64}$/),text:z.string().trim().min(1).max(2000)}),
  z.strictObject({action:z.literal('share'),task:z.uuid(),version:z.string().regex(/^[0-9a-f]{64}$/).nullable()}),
  z.strictObject({action:z.literal('saveExperiment'),...experimentRef,bottleneck:experimentText,experiment:experimentText,suggestedOwner:experimentText.max(120),success:experimentText}),
  z.strictObject({action:z.literal('startExperiment'),...experimentRef}),
  z.strictObject({action:z.literal('preview'),confidential:z.boolean()}),
  z.strictObject({action:z.literal('start'),revision,key:z.uuid()}),
  z.strictObject({action:z.literal('code'),revision,key:z.uuid(),due:z.number().int().positive(),text:z.string().trim().min(1).max(2000)}),
  z.strictObject({action:z.literal('deliver'),revision,key:z.uuid()}),
  z.strictObject({action:z.literal('embed'),poll:tokenId}),
  z.strictObject({action:z.literal('detach'),poll:tokenId}),
  z.strictObject({action:z.literal('embeddedVote'),poll:tokenId,key:z.uuid(),choice:z.number().int().min(0).max(9)}),
  z.strictObject({ action: z.literal('read') }),
  z.strictObject({ action: z.literal('ask'), key: z.uuid(), text: z.string().trim().min(1).max(2000) }),
  z.strictObject({ action: z.literal('vote'), key: z.uuid(), choice: z.number().int().min(0).max(9) }),
  z.strictObject({ action: z.literal('close'), key: z.uuid() }),
])

type Identity = { ownerPage: true; scope?: { thread: string } } |
  Participant
export type PageQuestion = {
  member: string; page: string; text: string; reviewReaders?:true; shared?:boolean; code?:boolean; visitor?:{pack:string;facts:boolean}
  roomSpeaker?: 'reader'|'agent'
  history: { question: string; answer: string; speaker?: string }[]
}
type Document = { member: string; text: string; body?: PageBody; revision:string }

// Only the device boundary can vouch for a private report, and only the
// viewer session boundary can vouch for a hosted Page participant.
function resolve(p: Pack, token: string, identity: Identity): Document {
  if (identity.ownerPage) {
    const saved = readOwnerReportPage(p,token,identity.scope)
    if (!saved) throw Error('Page unavailable')
    return { member: p.one('select owner from tasks where id=?',saved.task).owner, text: saved.result, revision:digest(saved.result) }
  }
  const doc=hostedDocument(p,token,identity)
  return {...doc,text:JSON.stringify(doc.body)}
}

export function assignPageLead(p: Pack, token: string, member: string) {
  if (p.rows('select 1 from watering_holes where page=?',token).length) throw Error('The Pack Alpha hosts this room')
  const agent = p.one('select name from roster_agents where id=?',member)
  p.one('select token from pages where token=? and revoked is null',token)
  p.run('insert into page_leads values(?,?) on conflict(page) do update set member=excluded.member',token,member)
  return { lead: agent.name }
}

// Claims can arrive after a ballot. Consolidate every verified provider for
// the same profile and preserve request IDs so a stale retry cannot vote again.
function reconcileVoters(p:Pack,page:string) {
  const ballots=new Set(p.rows('select reader from page_ballots where page=?',page).map(r=>r.reader))
  if (!ballots.size) return
  const byPerson=new Map<string,string[]>()
  for (const {person,provider,subject} of claimedIdentities(profiles(p))) {
    const reader=digest(page,provider,subject)
    if (ballots.has(reader)) byPerson.set(person,[...(byPerson.get(person) ?? []),reader])
  }
  if (!byPerson.size) return
  p.tx(()=>{
    for(const [person,accounts] of byPerson) {
      const canonical=digest(page,'person',person)
      const aliases=JSON.stringify(accounts)
      const latest=p.one(`select choice from page_actions where page=? and choice is not null
        and (reader=? or reader in (select value from json_each(?))) order by rowid desc limit 1`,page,canonical,aliases)
      p.run(`update or ignore page_actions set reader=? where page=? and reader in (select value from json_each(?))`,canonical,page,aliases)
      p.run('delete from page_ballots where page=? and reader in (select value from json_each(?))',page,aliases)
      p.run('insert or replace into page_ballots values(?,?,?)',page,canonical,latest.choice)
    }
  })
}

type Vote={action:'vote';key:string;choice:number}|{action:'close';key:string}|{action:'read'}
function ballot(p:Pack,page:string,reader:string,poll:NonNullable<PageBody['poll']>,canClose:boolean,op:Vote) {
  reconcileVoters(p,page)
  const closed = () => !!p.rows('select 1 from page_actions where page=? and choice is null',page).length
  if (op.action === 'vote' || op.action === 'close') {
    if (!poll || (op.action === 'close' ? !canClose : op.choice >= poll.choices.length)) throw Error('Invalid poll action')
    const choice = op.action === 'close' ? null : op.choice
    p.tx(() => {
      const prior = p.rows('select choice from page_actions where page=? and reader=? and request=?',page,reader,op.key)[0]
      if (prior) {
        if (prior.choice !== choice) throw Error('Request changed')
        return
      }
      if (closed()) throw Error('Poll closed')
      p.run('insert into page_actions values(?,?,?,?)',page,reader,op.key,choice)
      if (choice !== null) p.run(`insert into page_ballots values(?,?,?)
        on conflict(page,reader) do update set choice=excluded.choice`,page,reader,choice)
    })
  }
  const counts = poll.choices.map(()=>0)
  for (const row of p.rows('select choice,count(*) n from page_ballots where page=? group by choice',page)) counts[row.choice]=row.n
  const choice = p.rows('select choice from page_ballots where page=? and reader=?',page,reader)[0]?.choice ?? null
  return { counts,choice,closed:closed(),canClose }
}

type Answer=(request:PageQuestion,live?:(text:string)=>void)=>Promise<string>
type Speaker='reader'|'agent'|'Pack owner'|`Agent · ${string}`|`Person · ${string}`|`Operator · ${string}`
function history(p:Pack,page:string,reader:string,doc:Document) {
  return p.rows(`select d.question,d.answer,a.name author,d.started,d.request,coalesce(t.speaker,'reader') speaker
    from page_dialogue d join agents a on a.id=d.member left join page_turns t using(page,reader,request)
    where d.page=? and d.reader=? and d.member=? and (t.revision=? or t.revision is null)
    and d.answer is not null order by d.rowid desc limit 50`,page,reader,doc.member,doc.revision).reverse()
}

// Only an active sponsor can watch a room turn before the author has answered.
// Unfinished turns never enter the model's history or the visiting agent's read.
function roomInProgress(p:Pack,page:string,reader:string,doc:Document) {
  return p.rows(`select d.request,d.question,d.started,t.speaker from page_dialogue d
    join page_turns t using(page,reader,request)
    where d.page=? and d.reader=? and d.member=? and t.revision=?
      and d.answer is null and d.started>? order by d.started desc limit 1`,
    page,reader,doc.member,doc.revision,Date.now()-60000)[0]
}

async function ask(p:Pack,page:string,reader:string,doc:Document,op:{text:string;key:string},
  speaker:'reader'|'agent',answer:Answer,check:()=>Document) {
    if (scrub(op.text) !== op.text || doc.text.length > 96000) throw Error('Question or Page unavailable')
    const started = Date.now()
    const prior=p.rows(`select d.*,t.speaker,t.revision from page_dialogue d left join page_turns t using(page,reader,request)
      where d.page=? and d.reader=? and d.request=?`,page,reader,op.key)[0]
    if (prior && (prior.question!==op.text || prior.member!==doc.member || prior.revision!==doc.revision || prior.speaker!==speaker)) throw Error('Request changed')
    if (!prior?.answer) {
      p.one('select id from roster_agents where id=?',doc.member)
      const busy = p.rows(`select 1 from page_dialogue where page=? and reader=? and answer is null and started>?`,
        page,reader,started-60000).length
      const usage = p.one(`select count(*) total,count(case when page=? and reader=? then 1 end) personal
        from page_dialogue where started>?`,page,reader,started-3600000)
      if (busy || usage.total >= 120 || usage.personal >= 20) throw Error('Please wait before asking again')
      p.run('insert or ignore into page_turns values(?,?,?,?,?)',page,reader,op.key,doc.revision,speaker)
      p.run(`insert into page_dialogue values(?,?,?,?,?,null,?)
        on conflict(page,reader,request) do update set started=excluded.started,member=excluded.member`,
        page,reader,op.key,doc.member,op.text,started)
      try {
        const room=reader.startsWith('room/')
        const reply = await answer({ member:doc.member, page:doc.text, text:op.text,
          ...(room && {roomSpeaker:speaker}),
          history:history(p,page,reader,doc).slice(-8).map(({question,answer,speaker}) =>
            ({question,answer,...(room && {speaker})})) })
        const current = check()
        if (current.member !== doc.member || current.text !== doc.text || !reply.trim() || scrub(reply)!==reply)
          throw Error('Page response unavailable')
        if (!p.run(`update page_dialogue set answer=? where page=? and reader=? and request=? and started=?`,
          reply,page,reader,op.key,started).changes) throw Error('Question expired')
      } catch (error) {
        p.run('update page_dialogue set started=0 where page=? and reader=? and request=? and started=? and answer is null',page,reader,op.key,started)
        throw error
      }
    }
}

export function embedPoll(p:Pack,host:string,poll:string,remove=false) {
  if (remove) {
    p.run('delete from page_embeds where host=? and poll=?',host,poll)
    return
  }
  p.one("select 1 from pages where token=? and revoked is null and json_type(body,'$.poll') is null",host)
  p.one("select 1 from pages where token=? and revoked is null and json_type(body,'$.poll')='object'",poll)
  if (p.rows('select 1 from page_embeds where host=? and poll<>? limit 1 offset 5',host,poll).length)
    throw Error('At most six polls per Page')
  p.run('insert or ignore into page_embeds values(?,?)',host,poll)
}

function deliver(p:Pack,page:string,reader:string,identity:Participant,revision:string,key:string) {
  const {member,body}=requirePlanGrant(p,identity,page,revision,'publish')
  p.tx(()=>{
    const prior=p.rows('select delivered from page_inbox where page=? and reader=? and request=?',page,reader,key)
    if (prior.length) return
    const reply=p.one(`select d.answer from page_dialogue d join page_turns t using(page,reader,request)
      where d.page=? and d.reader=? and t.revision=? and d.member=? and d.request=? and d.answer is not null`,
      page,reader,revision,member,key)
    const result=publishPage(p,member,null,{
      confidential:true,
      title:('Follow-up · '+body.title).slice(0,140),
      summary:('A private follow-up to '+body.title).slice(0,800),
      sections:[{heading:'From the plan discussion',body:reply.answer}],
    },{mode:'signed-in',allow:[accountRule(identity.viewer)]})
    p.run('insert into page_inbox values(?,?,?,?)',page,reader,key,result.token)
  })
}

export async function pageInteract(p:Pack,token:string,identity:Identity,raw:unknown,answer:Answer) {
  const op=pageOperation.parse(raw)
  const check=()=>resolve(p,token,identity)
  const doc=check()
  const page=identity.ownerPage ? 'private/'+token : token
  const reader=identity.ownerPage ? 'device-owner' : digest(page,identity.viewer.provider,identity.viewer.subject)
  if (op.action==='ask') {
    const reviewReaders=!identity.ownerPage && identity.owner && pageAccessFor(p,page).mode==='signed-in'
    await ask(p,page,reader,doc,op,'reader',request=>{
      if (!reviewReaders) return answer(request)
      if (/\b(approv(?:e|al)|admit|allow|grant)\b/i.test(op.text) && /\b(readers?|access|requests?)\b/i.test(op.text) ||
          /^(?:please\s+)?let\s+(?!me\b).{1,80}\s+in[.!]?$/i.test(op.text))
        return Promise.resolve('Open Review reader requests on this page. Check the account, then approve its pending request. This chat has not changed access.')
      return answer({...request,reviewReaders:true})
    },check)
  }
  const lead=p.rows('select name from roster_agents where id=?',doc.member)[0]?.name ?? null
  const messages=history(p,page,reader,doc)
  const pending=!!p.rows(`select 1 from page_dialogue where page=? and reader=? and member=? and answer is null and started>?`,
    page,reader,doc.member,Date.now()-60000).length
  const state={lead,messages,pending}
  if (identity.ownerPage) {
    if (op.action!=='ask' && op.action!=='read') throw Error('Private report')
    return state
  }
  const profile=planProfile(profiles(p),p.id,identity.viewer,identity.owner)
  const voter=(id:string)=>identity.owner ? digest(id,'owner') :
    profile.person ? digest(id,'person',profile.person) : digest(id,identity.viewer.provider,identity.viewer.subject)
  const {body,revision}=doc
  if (op.action==='preview') {
    if (!identity.owner || !body) throw Error('Owner only')
    body.confidential=op.confidential
    p.run('update pages set body=? where token=? and revoked is null',JSON.stringify(body),page)
    settlePageRules(p)
  }
  if (!body) throw Error('Page unavailable')
  if (op.action==='start' || op.action==='code') queuePlan(p,page,reader,identity,op)
  if (op.action==='deliver') deliver(p,page,reader,identity,op.revision,op.key)
  if (op.action==='embed' || op.action==='detach') {
    if (!identity.owner) throw Error('Only the owner can embed a poll')
    embedPoll(p,page,op.poll,op.action==='detach')
  }
  if ((op.action==='vote' || op.action==='close') && !body.poll) throw Error('Not a poll')
  const embeds=[]
  for (const {poll:id} of p.rows('select poll from page_embeds where host=? order by rowid',page)) {
    let poll
    try { poll=hostedDocument(p,id,identity).body.poll } catch { continue }
    if (!poll) continue
    const selected=op.action==='embeddedVote' && op.poll===id
    const votes=ballot(p,id,voter(id),poll,false,selected ? {...op,action:'vote'} : {action:'read'})
    embeds.push({id,...poll,...votes})
  }
  if (op.action==='embeddedVote' && !embeds.some(v=>v.id===op.poll)) throw Error('Poll unavailable')
  const shared=wateringHoleFor(p,page,doc.member)
  const noteChange=op.action==='saveNote' || op.action==='deleteNote' ? op : undefined
  if (noteChange && shared) throw Error('No document notes in the Watering Hole')
  const notes=!shared && (op.action==='read' || noteChange) ? pageNotes(p,page,reader,body,noteChange) : undefined
  const canInvite=!!(profile.grants.includes('agents') && (identity.owner || profile.person && (body.plan || body.poll || shared)))
  if (op.action==='draft') {
    if (!shared || !canInvite) throw Error('No Watering Hole')
    return {lead,messages:[],pending,draft:roomDraft(p,page)}
  }
  if (op.action==='changes' || op.action==='change') {
    if (!shared || !identity.owner) throw Error('Only the owner can read code here')
    const code=op.action==='changes' ? {changes:await listRoomChanges(p,page)} : {change:await readRoomChange(p,page,op.number,op.path)}
    check()
    return {lead,messages:[],pending,...code}
  }
  if (op.action==='work' || op.action==='share' || op.action==='saveExperiment' || op.action==='startExperiment') {
    if (!shared || !identity.owner) throw Error('Only the owner can do this')
    if (op.action==='work') startOwnerRoomWork(p,page,reader,identity,op)
    else if (op.action==='share') shareRoomResult(p,page,op.task,op.version)
    else ownerRoomExperiment(p,page,reader,identity,op)
  }
  if (op.action==='discuss') {
    if (!shared) throw Error('No Watering Hole')
    const verify=()=>requirePlanGrant(p,identity,page,revision,'agents')
    verify()
    if (!identity.session) throw Error('Sign in again')
    const key=digest(reader,op.key)
    const display=roomName(profile.display,'Member')
    // Keep the owner role distinct from every participant-controlled label.
    // A retry of an already accepted owner turn keeps its original metadata.
    const legacy=identity.owner && p.rows(`select 1 from page_turns where page=? and reader='watering-hole'
      and request=? and speaker='Person · Pack owner'`,page,key).length
    const speaker:Speaker=identity.owner ? (legacy ? 'Person · Pack owner' : 'Pack owner') :
      `Person · ${display.toLowerCase()==='pack owner' ? 'Member' : display}`
    postToRoom(p,{page,member:doc.member,revision,request:key,text:op.text,speaker,sponsor:{kind:'person',session:identity.session}})
    await awaitReply(p,page,key,answer)
    verify()
  }
  const roomOp=op.action==='invite'||op.action==='admit'||op.action==='end'||op.action==='say' ? op : undefined
  if (roomOp && !canInvite && roomOp.action!=='end') throw Error('Invite unavailable')
  if (op.action==='say' && (body.poll || shared)) throw Error('No discussion here')
  let room
  try { room=canInvite || roomOp ? manageRoom(p,page,identity,reader,roomOp) : undefined }
  catch (error) { if (roomOp) throw error }
  if (op.action==='say' && room?.active) {
    await ask(p,page,'room/'+room.id,doc,op,'reader',answer,()=>{
      if (!manageRoom(p,page,identity,reader,op)?.active) throw Error('Room closed')
      return check()
    })
  }
  const deliveries=body.plan ? p.rows(`select i.request,i.delivered from page_inbox i join pages g on g.token=i.delivered
    where i.page=? and i.reader=? and g.revoked is null order by i.rowid desc limit 50`,page,reader) : []
  const wateringHole=shared && canInvite ? roomMessages(p,page,doc.member,revision,identity.owner) : undefined
  const result={...state,...(notes && {notes}),revision,embeds,canPreview:identity.owner,
    ...(wateringHole && {wateringHole,
      ...(identity.owner && {canStart:true,hasReaders:roomHasReaders(p,page),assignmentStatus:currentRoomAssignment(p,page),wateringUpdates:roomOwnerUpdates(p,page),
        experiments:roomExperiments(p,page,wateringHole.flatMap(row=>typeof row.work?.task==='string' ? [row.work.task] : []))})}),
    confidential:body.confidential ?? (body.plan!==undefined || body.release!==undefined || pageAccessFor(p,page).mode==='signed-in'),canEmbed:identity.owner && !body.poll,canInvite,
    room:room && {...room,...(shared && 'name' in room && room.name && {speaker:agentSpeaker(room.name,identity.owner,profile.display)}),
      messages:room.active ? history(p,page,'room/'+room.id,doc) : [],
      ...(room.active && !body.poll && !shared && {writing:roomInProgress(p,page,'room/'+room.id,doc)})},
    ...(identity.owner && body.plan && {execution:planExecution(p,page,revision,body.plan.steps,reader)}),
    ...(body.plan && {grants:profile.grants,work:planWork(p,page,reader,revision,profile.grants.includes('start')),deliveries})}
  if (!body.poll) return result
  const vote=op.action==='vote'||op.action==='close' ? op : {action:'read' as const}
  return {...result,poll:ballot(p,page,voter(page),body.poll,identity.owner,vote)}
}

const agentSpeaker=(name:string|undefined,owner:boolean,display?:string)=>
  `Agent · ${roomName(name,'Visitor')} for ${owner ? 'Pack owner' : roomName(display,'Member')}` as const

function roomName(name:string|undefined,fallback:string) {
  return name && !name.includes('@') && scrub(name)===name ? name.replace(/[\p{C}\s]+/gu,' ').trim().slice(0,50) || fallback : fallback
}

// Shared CLI posts use the same transcript and tool-free Alpha as website
// participants. Assignment requests are never read from this history.
export async function operatorRoom(p:Pack,page:string,member:string,device:string,raw:unknown,answer:Answer,guest?:Pack,wait=true) {
  const operation=z.discriminatedUnion('action',[
    z.strictObject({action:z.literal('read')}),
    z.strictObject({action:z.literal('consult'),pack:z.uuid(),as:z.string().trim().min(1).max(40),key:z.uuid(),text:z.string().trim().min(1).max(2000)}),
    z.strictObject({action:z.literal('say'),as:z.string().trim().min(1).max(40),key:z.uuid(),text:z.string().trim().min(1).max(2000)}),
  ]).parse(raw)
  const visitor=guest && packAlphaContacts(guest).alpha
  const check=()=>{
    if (operation.action==='consult' && (!guest || guest===p || guest.id!==operation.pack || !visitor ||
        packAlphaContacts(guest).alpha?.member!==visitor.member || guest.one('select paused from pack').paused))
      throw Error('Choose a different active Pack with an Alpha')
    if (!device || !wateringHoleFor(p,page,member)) throw Error('Room unavailable')
    const body=JSON.parse(p.one('select body from pages where token=? and revoked is null',page).body)
    return {text:JSON.stringify(body),member,revision:pageRevision(body,member)}
  }
  const doc=check()
  if (operation.action!=='read') {
    const key=digest('operator',device,operation.key)
    const speaker=roomName(operation.as,'Admin')
    postToRoom(p,{page,member,revision:doc.revision,request:key,text:operation.text,speaker:`Operator · ${speaker}`,sponsor:{kind:'operator'},
      ...(operation.action==='consult' && guest && visitor && {visitor:{pack:guest.id,member:visitor.member,
        author:'Alpha · '+roomName(visitor.name,'Visitor')+' · '+roomName(guest.one('select name from pack').name,'Visiting Pack')}})})
    if (wait) await awaitReply(p,page,key,answer)
    check()
    return {shared:true,request:key,messages:roomMessages(p,page,member,doc.revision,true)}
  }
  return {shared:true,messages:roomMessages(p,page,member,doc.revision,true)}
}

// Only the registered TAP route can supply this identity. The agent never
// receives the sponsor's transcript, account details, receipts or capabilities.
export async function agentInteract(p:Pack,page:string,id:string,agent:AgentIdentity,raw:unknown,answer:Answer) {
  const op=agentOperations.parse(raw)
  const seat=resolveSeat(p,page,id,agent,op.action==='join')
  if (!seat) return {state:'awaiting approval'}
  const {body,actor,fingerprint}=seat
  if (body.poll) {
    if (op.action==='say') throw Error('Poll only')
    const result=ballot(p,page,digest(page,'agent',fingerprint),body.poll,false,op.action==='vote'?op:{action:'read'})
    return {poll:{...body.poll,...result}}
  }
  if (op.action==='vote') throw Error('Discussion only')
  const doc=resolve(p,page,actor)
  if (wateringHoleFor(p,page,doc.member)) {
    if (op.action==='say') {
      const request=digest(fingerprint,op.key), sponsor:RoomSponsor={kind:'agent',room:id,agent}
      postToRoom(p,{page,member:doc.member,revision:doc.revision,request,text:op.text,speaker:agentSpeaker(agent.name,actor.owner,seat.display),sponsor})
      await awaitReply(p,page,request,answer)
      resolveSeat(p,page,id,agent,false)
    }
    return {shared:true,messages:roomMessages(p,page,doc.member,doc.revision)}
  }
  if (op.action==='say') await ask(p,page,'room/'+id,doc,op,'agent',answer,()=>{
    resolveSeat(p,page,id,agent,false)
    return resolve(p,page,actor)
  })
  return {page:body,messages:history(p,page,'room/'+id,doc)}
}
