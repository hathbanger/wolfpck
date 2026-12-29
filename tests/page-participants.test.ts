import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { randomUUID as uuid } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { agentInteract, pageInteract, assignPageLead } from '../runtime/page-interactions.ts'
import { dispatchPlan, verifyPlanWork, type Participant } from '../runtime/page-work.ts'
import { createPersonInvite,claimPersonInvite,reviewPerson,peopleDirectory,selfDossier,planGrants,type PlanGrant } from '../runtime/people.ts'
import { pageAccessFor,publishPage,setPageAccess } from '../runtime/pages.ts'
import { allows,type Viewer } from '../runtime/page-access.ts'
import { viewerAuthStore } from '../server/viewer-auth/store.ts'
import { mobileReports } from '../runtime/mobile-reports.ts'
import { agentPrincipal,invoke } from '../runtime/toolkit/host.ts'
import { sessionAllows } from '../runtime/toolkit/contracts.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { operatorRoom } from '../runtime/page-interactions.ts'
import { roleFor } from '../server/roles.ts'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { setImmediate } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { router } from '../server/http.ts'
import { pageRoutes, pageStore } from '../server/pages/routes.ts'
import { viewerAuth } from '../server/viewer-auth/routes.ts'

const body={title:'Daily UX',summary:'Test the first project journey with a fresh project.',sections:[{heading:'Scope',body:'Inspect the browser flow.'}]}
const access={mode:'signed-in' as const,allow:['github:guest','guest@example.org']}
const binding={provider:'ollama',model:'fixture'} as const
function fixture(t:TestContext) {
  const root=mkdtempSync(join(tmpdir(),'page-test-'))
  const p=new Pack(join(root,'packs'),uuid(),'Example')
  const thread=p.agent('Briar','Guide testing','B',binding)
  const member=p.one('select owner from threads where id=?',thread).owner
  const plan=publishPage(p,member,null,{...body,plan:{steps:['Inspect onboarding'],decisions:[]}},access).token
  const poll=publishPage(p,member,null,{...body,poll:{question:'Next?',choices:['Mobile','CLI']}},access).token
  const auth=viewerAuthStore(join(root,'server'),()=>Buffer.alloc(32,7))
  auth.saveConfig({owner:['github:owner']})
  const actor=(viewer:Viewer,owner=false)=>{
    const {secret}=auth.createSession(viewer)
    const saved=auth.session(secret)!
    return {viewer:saved.viewer,owner,ownerPage:false as const,session:saved.id,logout:()=>auth.endSession(secret)}
  }
  const guest=actor({provider:'github',subject:'1',login:'guest'})
  const other=actor({provider:'google',subject:'2',email:'guest@example.org'})
  const owner=actor({provider:'github',subject:'3',login:'owner'},true)
  const packs=[{id:p.id,name:'Example'}]
  const grant=(plans:readonly PlanGrant[])=>{
    const current=peopleDirectory(root,packs).people[0]
    return reviewPerson(root,{action:'save',id:current?.id,version:current?.version,fields:{name:'Pat',aliases:[],accounts:[],
      memberships:[{pack:p.id,plans,context:'',email:'',telegram:'',github:''}]}},packs).id
  }
  const person=grant(planGrants)
  const link=(actor:Participant)=>claimPersonInvite(root,createPersonInvite(root,person).token,actor.viewer)
  const call=(actor:Participant,operation:object,page=plan):Promise<any>=>
    pageInteract(p,page,actor,operation,async r=>'Reply for '+r.text)
  t.after(()=>{auth.close();p.db.close();rmSync(root,{recursive:true,force:true})})
  return {p,root,member,plan,poll,guest,other,owner,call,link,grant,person}
}
// The signed-in Page's real script runs with a minimal DOM and the real HTTP
// handlers. No listener, identity provider, model call, or live plan is needed.
class PageElement {
  hidden=true
  disabled=false
  textContent=''
  children:PageElement[]=[]
  onclick?:()=>void
  querySelector() { return new PageElement() }
  addEventListener() {}
  setAttribute() {}
  append(...children:PageElement[]) { this.children.push(...children) }
  replaceChildren(...children:PageElement[]) { this.children=children }
}

test('Wolfplan reconciles a lost start across reload and storage reopen without a second task',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfplan-reload-'))
  const packs=join(dir,'packs'), id=uuid(), base='https://wolfplan.example'
  let pack=new Pack(packs,id,'Fixture'), store=pageStore(packs)
  const auth=viewerAuthStore(join(dir,'server'),()=>Buffer.alloc(32,7))
  t.after(()=>{
    store.close()
    pack.db.close()
    auth.close()
    rmSync(dir,{recursive:true,force:true})
  })
  auth.saveConfig({owner:['github:owner']})
  const ticketFor=(login:string)=>auth.createSession({provider:'github',subject:login,login}).secret
  const owner=ticketFor('owner'), guest=ticketFor('guest'), stranger=ticketFor('stranger')
  const thread=pack.agent('Briar','Guide testing','B',binding)
  const member=pack.one('select owner from threads where id=?',thread).owner
  const planBody={...body,plan:{steps:['Read onboarding notes'],decisions:[]}}
  const page=publishPage(pack,member,null,planBody,access).token
  const sibling=publishPage(pack,member,null,planBody,access).token
  const routes=()=>router(pageRoutes(store,()=>base,undefined,viewerAuth(auth,{publicUrl:()=>base}),async(action,args)=>{
    assert.equal(action,'hostedPageInteract')
    assert.equal(args.pack,id)
    return pageInteract(pack,String(args.id),{ownerPage:false,viewer:args.viewer as Viewer,owner:args.owner===true,session:String(args.session)},
      args.operation,async()=>assert.fail('Unexpected agent request'))
  }))
  let serve=routes()
  const request=async(path:string,ticket:string,body?:string)=>{
    const req=new IncomingMessage(new Socket())
    req.url=path
    req.method=body===undefined?'GET':'POST'
    req.headers.host=new URL(base).host
    req.headers.cookie=['__Host-wolfpack_viewer',ticket].join('=')
    if(body!==undefined){
      req.headers.origin=base
      req.headers['content-type']='application/json'
      req.push(Buffer.from(body))
    }
    req.push(null)
    const res=new ServerResponse(req)
    let text=''
    res.end=((chunk?:string)=>{text=chunk??'';return res}) as typeof res.end
    await serve(req,res)
    return {status:res.statusCode,body:text}
  }
  const path=`/p/${page}`, actions:string[]=[]
  let replay:string|undefined
  async function open({dropStart=false,failFirstRead=false}={}){
    const html=await request(path,owner)
    assert.equal(html.status,200)
    const elements=new Map(Array.from(html.body.matchAll(/\bid="(wp-[a-z-]+)"/g),([,key])=>[key,new PageElement()]))
    const script=Array.from(html.body.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g),m=>m[1])
      .find(s=>s.includes("getElementById('wp-'+id)"))
    assert.ok(script)
    let tick:(()=>void)|undefined
    let show:((event:{persisted:boolean})=>void)|undefined
    runInNewContext(script,{
      document:{hidden:false,getElementById:(key:string)=>elements.get(key),querySelectorAll:()=>[],createElement:()=>new PageElement()},
      window:{addEventListener:(event:string,fn:typeof show)=>{if(event==='pageshow')show=fn}},
      setInterval:(fn:()=>void)=>{tick=fn;return 1},
      clearInterval:()=>{tick=undefined},
      location:{pathname:path,origin:base},
      confirm:()=>true,
      crypto:{randomUUID:uuid},
      fetch:async(target:string,init:{body:string})=>{
        const {action}=JSON.parse(init.body)
        actions.push(action)
        if(action==='read' && failFirstRead){
          failFirstRead=false
          return new Response(null,{status:409})
        }
        const result=await request(target,owner,init.body)
        if(action==='start' && dropStart){
          assert.equal(result.status,200)
          replay=init.body
          throw Error('Accepted response lost before reaching the browser')
        }
        return new Response(result.body,{status:result.status})
      },
    })
    await setImmediate()
    const element=(name:string)=>{
      const el=elements.get('wp-'+name)
      assert.ok(el,`Rendered control: ${name}`)
      return el
    }
    return {start:element('start'),work:element('work'),execution:element('execution-summary'),status:element('start-status'),poll:()=>tick?.(),resume:()=>show?.({persisted:true})}
  }

  const initial=await open({dropStart:true})
  assert.equal(initial.start.hidden,false)
  assert.match(initial.execution.textContent,/No run recorded/)
  initial.start.onclick?.()
  await setImmediate()
  assert.ok(replay)
  assert.equal(initial.start.disabled,true)
  assert.match(initial.status.textContent,/Checking for the existing assignment/)
  initial.start.onclick?.()
  assert.deepEqual(actions,['read','start'])
  const receipt=pack.one("select * from page_work where page=? and kind='start'",page)
  const task=dispatchPlan(pack)
  assert.ok(task)
  assert.match(pack.one('select input from tasks where id=?',task).input,/read-only steps/)
  assert.equal(dispatchPlan(pack),undefined)
  const taskState=pack.one('select state from tasks where id=?',task).state
  store.close()
  pack.db.close()
  pack=new Pack(packs,id,'Fixture')
  store=pageStore(packs)
  serve=routes()

  const beforeReload=actions.length
  const restored=await open()
  assert.deepEqual(actions.slice(beforeReload),['read'])
  assert.match(restored.work.children[0].textContent,new RegExp(` · ${taskState} · .* Assignment ${task}$`))
  assert.equal(restored.start.hidden,true)
  assert.match(restored.execution.textContent,/No step results yet/)
  const retry=await request(`${path}/interact`,owner,replay)
  assert.equal(retry.status,200)
  assert.equal(JSON.parse(retry.body).work[0].task,task)
  assert.equal(dispatchPlan(pack),undefined)

  const started=pack.one('select thread,owner from tasks where id=?',task)
  pack.event(started.thread,task,started.owner,'text',{text:
    '**Found** in `store.ts`\n\n- One\n\n| Message | Result |\n|---|---|\n| Lead | Save |\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) [good](https://example.test/x)'})
  pack.run("update tasks set state='completed' where id=?",task)
  const {execution}=JSON.parse((await request(`${path}/interact`,owner,JSON.stringify({action:'read'}))).body)
  const html=execution.runs.find((run:{lastUpdate?:string})=>run.lastUpdate).lastUpdateHtml
  assert.match(html,/<strong>Found<\/strong> in <code>store\.ts<\/code>/)
  assert.match(html,/<li>One<\/li>/)
  assert.match(html,/<td>Lead<\/td><td>Save<\/td>/)
  assert.match(html,/href="https:\/\/example\.test\/x"/)
  assert.doesNotMatch(html,/<script|href="javascript/)

  // Newer code requests must not crowd the accepted start out of the history window.
  for(let i=0;i<26;i++){
    pack.run(`insert into page_work(id,page,revision,member,reader,session,request,kind,due,brief)
      values(?,?,?,?,?,?,?,'code',?,?)`,uuid(),page,receipt.revision,member,receipt.reader,receipt.session,uuid(),receipt.due+i+1,'Separate code request')
  }
  restored.resume()
  await setImmediate()
  assert.match(restored.work.children[0].textContent,new RegExp(` · completed · .* Assignment ${task}$`))
  const beforeRetry=actions.length
  const transient=await open({failFirstRead:true})
  transient.poll()
  await setImmediate()
  assert.deepEqual(actions.slice(beforeRetry),['read','read'])
  assert.equal(transient.start.hidden,true)
  assert.match(transient.work.children[0].textContent,new RegExp(` · completed · .* Assignment ${task}$`))

  const read=JSON.stringify({action:'read'})
  const otherPage=await request(`/p/${sibling}/interact`,owner,read)
  assert.equal(otherPage.status,200)
  assert.deepEqual(JSON.parse(otherPage.body).work,[])
  const otherViewer=await request(`${path}/interact`,guest,read)
  assert.equal(otherViewer.status,200)
  assert.deepEqual(JSON.parse(otherViewer.body).work,[])
  assert.equal((await request(`${path}/interact`,stranger,read)).status,403)
  setPageAccess(pack,page,{mode:'signed-in',allow:['github:someone-else']})
  assert.equal((await request(`${path}/interact`,guest,read)).status,403)
  auth.endSession(owner)
  restored.resume()
  await setImmediate()
  assert.deepEqual(restored.work.children,[])
  assert.equal((await request(`${path}/interact`,owner,read)).status,403)
  assert.equal((await request(`${path}/interact`,owner,replay)).status,403)
  assert.equal(pack.one("select count(*) n from page_work where kind='start'").n,1)
  assert.equal(pack.one('select count(*) n from tasks').n,1)
})

test('Wolfplan tracks explicit step evidence on the owner page and Work card only',async t=>{
  const {p,owner,guest,plan,call,link}=fixture(t)
  const before=await call(owner,{action:'read'})
  assert.equal(before.execution.summary,'No run recorded')
  await call(owner,{action:'start',key:uuid(),revision:before.revision})
  const id=dispatchPlan(p)
  assert.ok(id)
  const task=p.claim()!
  assert.equal(task.id,id)
  const segment=uuid()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',segment,task.thread,task.id,'{}')
  const principal=agentPrincipal(p,task,segment)
  assert.ok(sessionAllows(principal,'wolfplan.report'))
  const card=()=>mobileReports([p],true).find(row=>row.id===plan)!.execution!
  assert.equal(card().steps[0].status,'unreported')
  for(const status of ['blocked','done','done']){
    const result=await invoke(p,principal,'wolfplan.report',{step:1,status,detail:'Checked the onboarding document.'})
    assert.equal(result.outcome,'ok',JSON.stringify(result))
  }
  p.finish(task,'completed')
  const update=p.event(task.thread,id,task.owner,'text',{text:'Verified the signed build on the test phone.'})
  const execution=card()
  assert.equal(execution.summary,'1 of 1 steps done')
  assert.equal(execution.runs[0].state,'completed')
  assert.equal(execution.steps[0].detail,'Checked the onboarding document.')
  assert.equal(p.rows('select * from plan_step_reports').length,1)
  assert.deepEqual((await call(owner,{action:'read'})).execution,execution)
  link(guest)
  assert.equal((await call(guest,{action:'read'})).execution,undefined)
  p.run('delete from plan_step_reports')
  assert.equal(card().summary,'View completed run')
  assert.equal(card().runs[0].lastUpdate,'Verified the signed build on the test phone.')
  const say=(text:string)=>p.run("update events set body=json_set(body,'$.text',?) where id=?",text,update)
  const report='**Draft test set**\n\n| Message | Result |\n|---|---|\n'+'| Lead with the blocker. | Save one rule |\n'.repeat(60)
  assert.ok(report.length>2400)
  say(report)
  assert.equal(card().runs[0].lastUpdate,report.trim())
  say(report+'| Lead with the blocker. | Save one rule |\n'.repeat(400))
  const long=card().runs[0].lastUpdate!
  assert.ok(long.length<=12010)
  assert.match(long,/Save one rule \|\n\n…$/)
  p.run('insert into hidden_messages(event) values(?)',update)
  assert.equal(card().summary,'No step results yet')
  assert.equal(card().runs[0].lastUpdate,undefined)
  assert.equal(card().runs[0].state,'completed')
  await call(guest,{action:'code',due:Date.now()+10000,revision:before.revision,text:'A private scheduled request',key:uuid()})
  assert.equal(card().runs.length,1)
  assert.equal((await call(owner,{action:'read'})).execution.runs.length,1)

})

test('Start plan binds the reviewed lead, schedules one actual task, and restricts every tool session',async t=>{
  const {p,member,guest,owner,plan,call,link,grant}=fixture(t)
  const {revision}=await call(guest,{action:'read'})
  const start={action:'start',key:uuid(),revision}
  await assert.rejects(call(guest,start))
  link(guest)
  await Promise.all([call(guest,start),call(guest,start),call(owner,{...start,key:uuid()})])
  assert.equal(p.rows('select * from page_work').length,1)
  const task=dispatchPlan(p)
  assert.ok(task)
  assert.equal(dispatchPlan(p),undefined)
  const row=p.one('select * from tasks where id=?',task)
  assert.equal(row.owner,member)
  assert.match(row.input,/Inspect onboarding/)
  const c=agentPrincipal(p,row,uuid())
  assert.equal(c.planWork,'start')
  assert.ok(sessionAllows(c,'source.read'))
  assert.ok(!sessionAllows(c,'workspace.edit') && !sessionAllows(c,'team.consult') && !sessionAllows(c,'pages.publish'))
  assert.equal((await call(guest,{action:'read'})).work[0].task,task)
  grant(['code'])
  assert.throws(()=>verifyPlanWork(p,row.root))
  const due=Date.now()+10000
  const code={action:'code',due,revision,text:'Update the label',key:uuid()}
  await call(guest,code)
  await call(guest,{...code,key:uuid()})
  assert.equal(dispatchPlan(p),undefined)
  const next=dispatchPlan(p,due)
  assert.ok(next)
  const codeCaller=agentPrincipal(p,p.one('select * from tasks where id=?',next),uuid())
  assert.ok(sessionAllows(codeCaller,'workspace.edit'))
  assert.ok(!sessionAllows(codeCaller,'workspace.push') && !sessionAllows(codeCaller,'computer.run'))
  await call(guest,{...code,key:uuid(),due:due+1})
  grant([])
  assert.equal(dispatchPlan(p,due+2),undefined)
  assert.equal(p.rows('select * from page_work where blocked is not null').length,1)
  grant(planGrants)
  assignPageLead(p,plan,p.one('select owner from threads where id=?',p.agent('Birch','Writer','B',binding)).owner)
  await assert.rejects(call(guest,{...start,key:uuid()}))
  assert.ok(!runtimeCommands.has('hostedAgentInteract'))
})
test('follow-up page goes to the exact signed-in recipient and retries reuse the receipt',async t=>{
  const {p,guest,other,call,link}=fixture(t)
  const key=uuid()
  const {revision}=await call(guest,{action:'ask',text:'Write a page',key})
  const deliver={action:'deliver',revision,key}
  await assert.rejects(call(guest,deliver))
  link(guest)
  const result=await call(guest,deliver)
  assert.deepEqual((await call(guest,deliver)).deliveries,result.deliveries)
  const token=result.deliveries[0].delivered
  assert.ok(allows(pageAccessFor(p,token),guest.viewer))
  assert.ok(!allows(pageAccessFor(p,token),other.viewer))
  const page=JSON.parse(p.one('select body from pages where token=?',token).body)
  assert.equal(page.confidential,true)
  assert.equal(page.sections[0].body,'Reply for Write a page')
  guest.logout()
  await assert.rejects(call(guest,{action:'start',revision,key:uuid()}))
})
test('one canonical ballot across verified linked accounts and embeds respects both audiences and closing',async t=>{
  const {p,guest,owner,other,plan,poll,call,link}=fixture(t)
  const prior={action:'vote',key:uuid(),choice:0}
  await call(guest,prior,poll)
  await call(other,{action:'vote',key:uuid(),choice:1},poll)
  link(guest);link(other)
  assert.deepEqual((await call(owner,{action:'read'},poll)).poll.counts,[0,1])
  assert.deepEqual((await call(guest,prior,poll)).poll.counts,[0,1])
  await assert.rejects(call(guest,{action:'embed',poll}))
  await call(owner,{action:'embed',poll})
  const embedded={action:'embeddedVote',poll,key:uuid(),choice:1}
  await call(guest,embedded)
  assert.deepEqual((await call(other,{action:'vote',key:uuid(),choice:0},poll)).poll.counts,[1,0])
  assert.equal((await call(guest,{action:'read'})).embeds[0].choice,0)
  setPageAccess(p,poll,{mode:'signed-in',allow:[],members:false})
  assert.deepEqual((await call(guest,{action:'read'})).embeds,[])
  await assert.rejects(call(guest,embedded))
  setPageAccess(p,poll,access)
  await call(owner,{action:'close',key:uuid()},poll)
  await assert.rejects(call(guest,{...embedded,key:uuid()}))
  setPageAccess(p,plan,{mode:'signed-in',allow:[]})
  await assert.rejects(call(guest,{action:'read'}))
})
test('passage notes follow the reader and document, survive a lead change and stay out of conversations',async t=>{
  const {p,member,owner,guest,call,plan,link}=fixture(t)
  link(guest)
  const read={action:'read'}
  const {notes,revision}=await call(guest,read)
  assert.deepEqual(notes.items,[])
  const add={action:'saveNote',scope:notes.scope,id:uuid(),version:0,start:0,quote:body.title,
    tags:['Launch','Mobile'],comment:'This comment stays private.'}
  const saved=await call(guest,add)
  assert.equal(saved.notes.items.length,1)
  assert.equal(saved.notes.items[0].version,1)
  assert.deepEqual((await call(guest,add)).notes,saved.notes)
  assert.deepEqual((await call(owner,read)).notes.items,[])
  await assert.rejects(call(owner,add))
  const other=publishPage(p,member,null,{...body,plan:{steps:['Inspect onboarding'],decisions:[]}},access).token
  await assert.rejects(call(guest,add,other))
  assert.deepEqual((await call(guest,read,other)).notes.items,[])
  await assert.rejects(call(guest,{...add,start:1,version:1}))
  await assert.rejects(call(guest,{...add,tags:['A'.repeat(31)]}))
  await assert.rejects(call(guest,{...add,quote:' '.repeat(5)}))
  const edit={...add,version:1,comment:'Only I see this edit.'}
  const next=await call(guest,edit)
  assert.equal(next.notes.items[0].version,2)
  assert.deepEqual((await call(guest,edit)).notes,next.notes)
  await assert.rejects(call(guest,{...edit,comment:'Stale tab'}))
  await assert.rejects(call(guest,{action:'deleteNote',id:add.id,scope:notes.scope,version:1}))
  const {room}=await call(guest,{action:'invite',revision})
  const agent={name:'Finch',source:'https://registry.example',agent:'guest-registration',keyId:uuid()}
  const visit=(op:object)=>agentInteract(p,plan,room.id,agent,op,async()=>assert.fail())
  await visit({action:'join'})
  const {fingerprint}=(await call(guest,read)).room
  await call(guest,{action:'admit',room:room.id,fingerprint})
  assert.doesNotMatch(JSON.stringify(await visit(read)),/Only I see|Mobile|page_notes/)
  await assert.rejects(visit(add))
  await pageInteract(p,plan,guest,{action:'ask',key:uuid(),text:'What do you recommend?'},async req=>{
    assert.doesNotMatch(JSON.stringify(req),/Only I see|Mobile|page_notes/)
    return 'Start with the first step.'
  })
  const newLead=p.one('select owner from threads where id=?',p.agent('Scout','Guide testing','S',binding)).owner
  assignPageLead(p,plan,newLead)
  assert.deepEqual((await call(guest,read)).notes,next.notes)
  const remove={action:'deleteNote',id:add.id,scope:notes.scope,version:2}
  const current=p.one('select body from pages where token=?',plan).body
  p.run('update pages set body=? where token=?',JSON.stringify({...JSON.parse(current),title:'Revised'}),plan)
  assert.deepEqual((await call(guest,read)).notes.items,[])
  await assert.rejects(call(guest,remove))
  p.run('update pages set body=? where token=?',current,plan)
  assert.deepEqual((await call(guest,remove)).notes.items,[])
  assert.deepEqual((await call(guest,remove)).notes.items,[])
  await assert.rejects(call(guest,edit))
  setPageAccess(p,plan,{mode:'signed-in',allow:[]})
  await assert.rejects(call(guest,add))
  await assert.rejects(call(guest,read))
})


test('an owner can watch a guest turn on a regular Page without sharing private messages or plan privileges',async t=>{
  const {p,member,owner,call,guest,link}=fixture(t)
  link(guest)
  const page=publishPage(p,member,null,body,access).token
  const read={action:'read'}
  const {revision,canInvite}=await call(owner,{action:'ask',text:'My private note',key:uuid()},page)
  assert.ok(canInvite)
  const invite={action:'invite',revision}
  assert.equal((await call(guest,read,page)).canInvite,false)
  await assert.rejects(call(guest,invite,page))
  await assert.rejects(call(owner,{action:'start',key:uuid(),revision},page))
  const {room}=await call(owner,invite,page)
  const visitor={name:'Finch',source:'https://registry.example',agent:'guest-registration',keyId:uuid()}
  const answer=Promise.withResolvers<string>()
  const visit=(op:object):Promise<any>=>agentInteract(p,page,room.id,visitor,op,r=>{
    assert.equal(r.roomSpeaker,'agent')
    assert.deepEqual(r.history,[])
    assert.equal(r.shared,undefined)
    return answer.promise
  })
  await visit({action:'join'})
  await assert.rejects(visit(read))
  const {fingerprint}=(await call(owner,read,page)).room
  await call(owner,{action:'admit',room:room.id,fingerprint},page)
  const say={action:'say',text:'What is **first**?',key:uuid()}
  const request=visit(say)
  const pending=await call(owner,read,page)
  assert.equal(pending.room.writing.question,say.text)
  assert.equal(pending.room.writing.speaker,'agent')
  assert.equal(pending.room.writing.request,say.key)
  assert.ok(pending.room.writing.started>0)
  assert.deepEqual(pending.room.messages,[])
  assert.equal(pending.messages.length,1)
  assert.equal(pending.pending,false)
  assert.deepEqual((await visit(read)).messages,[])
  assert.equal((await call(guest,read,page)).room,undefined)
  answer.resolve('**Start here**')
  const result=await request
  assert.doesNotMatch(JSON.stringify(result),/My private note|questionHtml|answerHtml/)
  assert.equal(result.messages.length,1)
  assert.equal((await visit(say)).messages.length,1)
  const confirmed=await call(owner,read,page)
  assert.equal(confirmed.room.writing,undefined)
  assert.equal(confirmed.room.messages[0].started,pending.room.writing.started)
  const note={action:'say',room:room.id,text:'And next?',key:uuid()}
  await pageInteract(p,page,owner,note,async r=>{
    assert.equal(r.roomSpeaker,'reader')
    assert.deepEqual(r.history,[{speaker:'agent',question:say.text,answer:'**Start here**'}])
    return 'Next step'
  })
  assert.deepEqual((await call(owner,note,page)).room.messages.map((m:any)=>m.speaker),['agent','reader'])
  p.run('update page_rooms set expires=0 where id=?',room.id)
  assert.equal((await call(owner,read,page)).room,undefined)
  await assert.rejects(visit(read))
  await assert.rejects(call(owner,note,page))
})


test('an invited agent needs admission, has separate room history and its own vote, and loses access at revocation',async t=>{
  const {p,root,guest,plan,poll,link,call,person,grant}=fixture(t)
  const agent={name:'Verified visitor',source:'https://registry.example',agent:'guest-registration',keyId:uuid()}
  link(guest)
  for(const page of [plan,poll]){
    const {revision}=await call(guest,{action:'ask',key:uuid(),text:'Hidden question'},page)
    const {room}=await call(guest,{action:'invite',revision},page)
    const use=(op:object,identity=agent):Promise<any>=>agentInteract(p,page,room.id,identity,op,async r=>'Response '+r.text)
    const read={action:'read'}
    assert.deepEqual(await use({action:'join'}),{state:'awaiting approval'})
    await assert.rejects(use(read))
    await assert.rejects(use({action:'join'},{...agent,keyId:uuid()}))
    const {fingerprint}=(await call(guest,read,page)).room
    await call(guest,{action:'admit',room:room.id,fingerprint},page)
    assert.equal(selfDossier(root,person)?.agents?.[0].keyId,agent.keyId)
    assert.doesNotMatch(JSON.stringify(await use(read)),/Hidden question|session|grants/)
    await assert.rejects(use({action:'start',revision,key:uuid()}))
    if (page===poll) {
      await call(guest,{action:'vote',choice:0,key:uuid()},poll)
      const second=await use({action:'vote',choice:1,key:uuid()})
      assert.deepEqual(second.poll.counts,[1,1])
      grant([])
      await assert.rejects(use(read))
    } else {
      await use({action:'say',text:'From agent',key:uuid()})
      const human=await call(guest,{action:'say',room:room.id,key:uuid(),text:'From human'})
      assert.deepEqual(human.room.messages.map((m:any)=>m.speaker),['agent','reader'])
      assert.equal(human.messages.length,1)
      await call(guest,{action:'end',room:room.id})
      await assert.rejects(use(read))
    }
  }
})


test('closed totals reconcile claimed identities for other readers before either claimant returns',async t=>{
  const {guest,owner,other,poll,call,link}=fixture(t)
  for(const [choice,actor] of [guest,other].entries()) await call(actor,{action:'vote',key:uuid(),choice},poll)
  await call(owner,{action:'close',key:uuid()},poll)
  link(guest);link(other)
  assert.deepEqual((await call(owner,{action:'read'},poll)).poll,{counts:[0,1],closed:true,canClose:true,choice:null})
})

test('Watering Hole checks the current sponsor, admits registered agents to shared chat only and keeps assignments private',async t=>{
  const {p,member,owner,guest,other,link,call,grant,root,person}=fixture(t)
  const device=uuid()
  const ctl=(op:object):any=>wateringHoleCommand(p,op,device,'https://example.test','Briar')
  assert.equal(roleFor('wateringHole'),'admin')
  assert.deepEqual(ctl({action:'status'}),{open:false})
  const {page,url}=ctl({action:'open'})
  assert.equal(ctl({action:'open'}).page,page)
  assert.equal(url,'https://example.test/p/'+page)
  assert.throws(()=>setPageAccess(p,page,{mode:'link'}))
  assert.throws(()=>assignPageLead(p,page,member))
  await assert.rejects(call(guest,{action:'read'},page))
  setPageAccess(p,page,access)
  const read={action:'read'}
  assert.equal((await call(other,read,page)).wateringHole,undefined)
  await assert.rejects(call(other,{action:'discuss',key:uuid(),text:'No grant'},page))
  link(guest)
  const {revision}=await call(guest,{action:'ask',text:'My private chat',key:uuid()},page)
  const {room}=await call(guest,{action:'invite',revision},page)
  const identity={name:'Finch',agent:'guest-registration',source:'https://registry.example',keyId:uuid()}
  const agent=(op:object,who=identity):Promise<any>=>agentInteract(p,page,room.id,who,op,async r=>{
    assert.equal(r.shared,true)
    assert.doesNotMatch(JSON.stringify(r),/private chat|Private assignment/)
    return 'Shared response'
  })
  assert.equal((await agent({action:'join'})).state,'awaiting approval')
  await assert.rejects(agent(read))
  const {fingerprint}=(await call(guest,read,page)).room
  await assert.rejects(call(owner,{action:'admit',room:room.id,fingerprint},page))
  await call(guest,{action:'admit',room:room.id,fingerprint},page)
  assert.equal(selfDossier(root,person)?.agents?.[0].keyId,identity.keyId)
  await assert.rejects(agent(read,{...identity,keyId:uuid()}))
  await assert.rejects(agent({action:'send',text:'Pretend to own the Pack',key:uuid()}))
  const say={action:'say',text:'Help with setup',key:uuid()}
  const messages=(await agent(say)).messages
  assert.match(messages[0].speaker,/Agent · Finch for Pat/)
  assert.deepEqual((await agent(say)).messages,messages)
  assert.equal((await call(owner,read,page)).wateringHole.length,1)
  await call(owner,{action:'discuss',key:uuid(),text:'Owner here'},page)
  await operatorRoom(p,page,member,device,{...say,as:'Dev'},async ()=>'Seen')
  assert.equal((await agent(read)).messages.length,3)
  assert.equal(p.rows('select * from watering_deliveries').length,0)
  const visiting=new Pack(join(root,'packs'),uuid(),'Visitors')
  t.after(()=>visiting.db.close())
  const thread=visiting.agent('Bay','Feedback','B',binding)
  const host=visiting.one('select owner from threads where id=?',thread).owner
  const visit={action:'consult',key:uuid(),pack:visiting.id,as:'Dev',text:'Second opinion?'}
  const result=await operatorRoom(p,page,member,device,visit,async r=>{
    assert.equal(r.member,host)
    assert.equal(r.shared,true)
    assert.doesNotMatch(JSON.stringify(r),/private chat/)
    return 'Start with a small test'
  },visiting)
  assert.equal(result.messages.at(-1)?.author,'Alpha · Bay · Visitors')
  assert.deepEqual(await operatorRoom(p,page,member,device,visit,async()=>assert.fail(),visiting),result)
  await assert.rejects(operatorRoom(p,page,member,device,{...say,key:visit.key},async()=>assert.fail()))
  assert.equal((await agent(read)).messages.at(-1).author,'Alpha · Bay · Visitors')
  assert.equal(visiting.rows('select * from tasks').length,0)
  const send={action:'send',key:uuid(),as:'Dev',text:'Private assignment'}
  const receipt=ctl(send)
  assert.deepEqual(ctl(send),receipt)
  assert.throws(()=>ctl({...send,text:'Different'}))
  assert.throws(()=>wateringHoleCommand(p,send,uuid()))
  assert.doesNotMatch(JSON.stringify(await agent(read)),/Private assignment|private chat|assignment|device|session/)
  await assert.rejects(agentInteract(p,page,room.id,identity,{...say,key:uuid()},async ()=>{
    grant([])
    return 'Should not be recorded'
  }))
  await assert.rejects(agent(read))
  assert.equal((await call(guest,read,page)).wateringHole,undefined)
  assert.equal((await call(owner,read,page)).wateringHole.length,4)
  grant(planGrants)
  guest.logout()
  await assert.rejects(agent(read))
  ctl({action:'close',page})
  await assert.rejects(call(owner,read,page))
  assert.throws(()=>ctl(send))
  const next=ctl({action:'open'})
  assert.notEqual(next.page,page)
  assert.throws(()=>ctl({action:'close',page}))
  assert.throws(()=>ctl(send))
})

test('Watering Hole recall selects only a matching owner post in the current room and Alpha chat', async t=>{
  const {wateringRecall}=await import('../runtime/watering-recall.ts')
  const {p,member,owner,guest,call,link}=fixture(t)
  const device=uuid()
  const ctl=(op:object):any=>wateringHoleCommand(p,op,device)
  const {page,thread}=ctl({action:'open'})
  const ask='What’s the secret message?'
  const recall=(text=ask)=>wateringRecall(p,thread,text)?.text
  const post={action:'discuss',key:uuid(),text:'The secret message is “indigo glider”.'}
  await call(owner,{action:'ask',text:'My secret message is private',key:uuid()},page)
  await operatorRoom(p,page,member,device,{action:'say',text:'Secret message for operators',key:uuid(),as:'Pack owner'},async()=>'Reply')
  assert.equal(recall(),undefined)
  await call(owner,post,page)
  const match=recall()
  assert.match(match!,/shared Watering Hole[\s\S]+> The secret message is “indigo glider”/)
  assert.equal(recall('What did I just say in the Watering Hole?'),match)
  assert.equal(recall('What is the code word?'),undefined)
  assert.equal(recall('Send the secret message'),undefined)
  assert.equal(recall('What’s the secret message? Also deploy it.'),undefined)
  assert.equal(wateringRecall(p,thread,ask,Date.now()+86_400_001),undefined)
  // Older owner-only rooms keep their original, idempotent Web receipts.
  p.run("update page_turns set speaker='Person · Pack owner' where speaker='Pack owner'")
  await call(owner,post,page)
  assert.equal(recall(),match)
  setPageAccess(p,page,access)
  assert.equal(recall(),undefined)
  link(guest)
  await call(guest,{...post,key:uuid(),text:'The secret message is a guest note'},page)
  assert.equal(recall(),undefined)
  await call(owner,{...post,key:uuid()},page)
  await call(guest,{...post,key:uuid(),text:'The secret message is a later guest note'},page)
  assert.equal(recall(),match)
  const other=p.agent('Ash','Design','A',binding)
  const newAlpha=p.one('select owner from threads where id=?',other).owner
  p.run('insert or replace into pack_alpha(member,singleton) values(?,1)',newAlpha)
  assert.equal(recall(),undefined)
  assert.equal(wateringRecall(p,other,ask),undefined)
  p.run('update pack_alpha set member=? where singleton=1',member)
  assert.equal(recall(),match)
  ctl({action:'close',page})
  assert.equal(recall(),undefined)
  ctl({action:'open'})
  assert.equal(recall(),undefined)
})
