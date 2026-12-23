import {createHash,randomUUID} from 'node:crypto'
import {z} from 'zod'
import type {Pack} from './store.ts'
import {packAlphaContacts} from './command-center-home.ts'
import {trackConversationWork} from './conversation-work.ts'
import {scrub} from './credential-redaction.ts'
import {pageRevision} from './page-work.ts'
import {deliverFollowUp,holdFollowUp,openWork,waitingFollowUps,type FollowUp} from './watering-followups.ts'
import {recordRoomJob,startablePost} from './watering-work.ts'
import {pageAccessFor,pageLinks,publishPage,revokePage} from './pages.ts'

export const wateringSchema=`
  create table if not exists watering_holes(
    page text primary key references pages(token), member text not null references agents,
    thread text not null references threads, opened integer not null
  );
  create table if not exists watering_visits(
    page text not null references watering_holes, request text not null, pack text not null,
    member text not null, author text not null, primary key(page,request)
  );
  create table if not exists watering_deliveries(
    request text primary key, page text not null references watering_holes, sender text not null,
    payload text not null, task text not null references tasks, event text not null references events,
    revision integer not null, created integer not null
  );
`

// Opening a Page or naming it "Watering Hole" never registers a room.
export function wateringHoleFor(p:Pack,page:string,member:string) {
  const room=p.rows('select * from watering_holes where page=?',page)[0]
  if (!room) return false
  const alpha=packAlphaContacts(p).alpha
  if (alpha?.member!==member || room.member!==member || room.thread!==alpha.thread ||
      pageAccessFor(p,page).mode!=='signed-in') throw Error('Watering Hole unavailable')
  return true
}

const operation=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('open')}),
  z.strictObject({action:z.literal('status')}),
  z.strictObject({action:z.literal('close'),page:z.string().regex(/^[0-9a-f]{48}$/)}),
  z.strictObject({action:z.literal('read'),task:z.uuid()}),
  z.strictObject({action:z.literal('send'),key:z.uuid(),task:z.uuid().optional(),now:z.boolean().optional(),
    as:z.string().trim().min(1).max(40).regex(/^[^\x00-\x1f]+$/),text:z.string().trim().min(1).max(8000)}),
  z.strictObject({action:z.literal('start'),key:z.uuid(),post:z.string().regex(/^[0-9a-f]{64}$/),
    as:z.string().trim().min(1).max(40).regex(/^[^\x00-\x1f]+$/),text:z.string().trim().min(1).max(2000)}),
])

// This is the private assignment channel. Only the authenticated device command
// can reach it. No participant, TAP payload or transcript becomes an instruction:
// work started from a post carries only the text this device sent.
export function wateringHoleCommand(p:Pack,input:unknown,device:string,base?:string,expected?:string) {
  const op=operation.parse(input)
  if (typeof device!=='string' || !device) throw Error('Use an authenticated admin device')
  const sender=createHash('sha256').update(device).digest('hex')
  return p.tx(()=>{
    const current=p.rows(`select h.* from watering_holes h join pages g on g.token=h.page
      where g.revoked is null order by h.opened desc limit 1`)[0]
    if (op.action==='close') {
      if (current?.page!==op.page) throw Error('Check the current Watering Hole link')
      p.run('update page_rooms set ended=? where page=? and ended is null',Date.now(),op.page)
      revokePage(p,op.page)
      return {open:false}
    }
    if (!current && op.action==='status') return {open:false}
    if (!current && op.action!=='open') throw Error('This Pack’s Watering Hole is closed')
    const alpha=packAlphaContacts(p).alpha
    if (!alpha || expected && expected.toLowerCase()!==alpha.name.toLowerCase())
      throw Error('Check the current Pack Alpha')
    const {member,thread,name}=alpha
    let page=current?.page as string | undefined
    if (!page) {
      page=publishPage(p,member,null,{
        title:'Watering Hole',confidential:true,
        summary:'A shared conversation with '+name+' and invited agents.',
        sections:[{heading:'Who can see this room?',body:'Everyone admitted to this Watering Hole can read its shared history. Share only material meant for the whole room. Personal questions and private assignments stay separate.'}],
      },{mode:'signed-in',allow:[]}).token
      p.run('insert into watering_holes values(?,?,?,?)',page,member,thread,Date.now())
    }
    if (op.action==='status' || op.action==='open') {
      const currentAlpha=(!current || current.member===member && current.thread===thread)
      if (!currentAlpha && op.action==='open') throw Error('Close the previous Watering Hole before changing the host')
      return {open:true,page,url:pageLinks(page,base).url,alpha:name,member,thread,currentAlpha}
    }
    wateringHoleFor(p,page,member)
    if (op.action==='read') {
      const delivered=p.rows(`select d.task,d.event,d.revision,t.state,w.applied,w.revision currentRevision,
          (select json_extract(e.body,'$.text') from events e where e.task=d.task and e.thread=? and e.author=?
            and e.kind='text' and e.rowid>(select rowid from events where id=d.event)
            and not exists(select 1 from hidden_messages m where m.event=e.id) order by rowid desc limit 1) reply
        from watering_deliveries d join tasks t on t.id=d.task join conversation_work w on w.task=d.task
        where d.page=? and d.sender=? and d.task=? order by d.rowid desc limit 1`,thread,member,page,sender,op.task)[0]
      const held=p.rows(`select request,case when failed is null then 'waiting' else 'failed' end state,failed error
        from watering_followups where task=? and page=? and sender=? order by rowid`,op.task,page,sender)
        .map(({error,...item})=>({...item,...(error && {error})}))
      if (!delivered && !held.length) throw Error('Assignment unavailable')
      const row=delivered ?? {...p.one('select id task,state from tasks where id=?',op.task),reply:null}
      return {alpha:name,thread,...row,openWork:openWork(p,op.task),...(held.length && {followUps:held})}
    }
    if (scrub(op.text)!==op.text) throw Error('Remove sensitive material before sending')
    const payload=createHash('sha256').update(JSON.stringify([op.as,op.text,op.action==='send' ? op.task : 'start:'+op.post])).digest('hex')
    const prior=p.rows('select * from watering_deliveries where request=?',op.key)[0]
    const receipt=(task:string,event:string,revision:number)=>({page,thread,alpha:name,request:op.key,task,event,revision})
    if (prior) {
      if (prior.sender!==sender || prior.page!==page || prior.payload!==payload) throw Error('Request changed')
      return receipt(prior.task,prior.event,prior.revision)
    }
    const held=p.rows('select * from watering_followups where request=?',op.key)[0] as (FollowUp & {failed:string|null}) | undefined
    const waitingReceipt=(task:string)=>({page,thread,alpha:name,request:op.key,task,waiting:true})
    const deliverNow=(task:string)=>{
      for (const row of waitingFollowUps(p,task)) deliverFollowUp(p,row)
      const row=p.one('select event,revision from watering_deliveries where request=?',op.key)
      return receipt(task,row.event,row.revision)
    }
    if (held) {
      if (held.sender!==sender || held.page!==page || held.payload!==payload) throw Error('Request changed')
      if (held.failed) throw Error('This follow-up was not delivered: '+held.failed)
      return op.action==='send' && op.now ? deliverNow(held.task) : waitingReceipt(held.task)
    }
    const operator='Watering Hole · '+op.as
    const task=op.action==='send' ? op.task : undefined
    if (op.action==='start') {
      const body=JSON.parse(p.one('select body from pages where token=?',page).body)
      startablePost(p,page,member,pageRevision(body,member),op.post)
    }
    if (task) {
      // Only resume this operator’s own submissions or a pre-existing, explicitly
      // named operator assignment in the same Alpha's personal chat.
      const work=p.one(`select t.state,w.revision,json_extract(e.body,'$.operator') label
        from conversation_work w join tasks t on t.id=w.task join events e on e.id=w.origin
        where t.id=? and t.thread=? and t.owner=? and t.parent is null and e.author='owner'
          and json_extract(e.body,'$.lane')='operator' and not exists(select 1 from hidden_messages where event=e.id)`,
        task,thread,member)
      const first=p.rows('select sender,page from watering_deliveries where task=? order by rowid limit 1',task)[0] ??
        p.rows('select sender,page from watering_followups where task=? order by rowid limit 1',task)[0]
      if (first ? first.sender!==sender || first.page!==page : work.label!==op.as)
        throw Error('Use the original assignment and operator')
      holdFollowUp(p,{request:op.key,page,sender,payload,task,thread,member,operator,text:op.text})
      return op.action==='send' && op.now || !openWork(p,task) ? deliverNow(task) : waitingReceipt(task)
    } else {
      const root=randomUUID()
      p.run('insert into roots(id,objective) values(?,?)',root,op.text)
      const task=p.task(root,member,thread,op.text)
      const event=p.event(thread,task,'owner','text',{text:op.text,lane:'operator',operator,wateringHole:true})
      trackConversationWork(p,thread,task,op.text,event)
      const {revision}=p.one('select revision from conversation_work where task=?',task)
      if (op.action==='start') recordRoomJob(p,{page,post:op.post,task,starter:'Operator · '+op.as,instruction:op.text})
      p.run('insert into watering_deliveries values(?,?,?,?,?,?,?,?)',op.key,page,sender,payload,task,event,revision,Date.now())
      return receipt(task,event,revision)
    }
  })
}
