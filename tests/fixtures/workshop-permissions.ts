import { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../../runtime/store.ts'
import { setPackAlpha } from '../../runtime/command-center-home.ts'
import { chiefChat, setupCommandCenter } from '../../runtime/command-center.ts'
import { connectWorkshop, createWorkshop, developmentCheckout } from '../../runtime/workshop/workspace.ts'
import { installReviews } from '../../runtime/workshop/reviews.ts'
import { installPermissionCases } from '../../runtime/workshop/permissions-cases.ts'
import { installPermissionsResident } from '../../runtime/workshop/permissions-resident.ts'
import { agentPrincipal, bindDiagnostics, invoke } from '../../runtime/toolkit/host.ts'
import type { Principal, Row } from '../../runtime/toolkit/contracts.ts'

export const binding={provider:'ollama',model:'fixture'} as const

export const openBoth='Open routes workshop.plugin_catalog, workshop.plugin_inventory for Scout in Workshop'

export function fixture(t:TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'wp-permission-case-')),base=join(dir,'packs'),server=join(dir,'server')
  mkdirSync(server)
  const pack=new Pack(base,uuid(),'Widgets'),outside=new Pack(base,uuid(),'Other')
  const alpha=pack.agent('Nova','Alpha','N',binding),worker=pack.agent('Rook','Release checker','R',binding),other=pack.agent('Piper','Other worker','P',binding)
  const unrelated=outside.agent('Quartz','Other Pack Alpha','Q',binding)
  const member=(p:Pack,thread:string)=>p.one('select owner from threads where id=?',thread).owner as string
  setPackAlpha(pack,member(pack,alpha));setPackAlpha(outside,member(outside,unrelated))
  const packs=new Set([pack,outside]);const center=setupCommandCenter(base,packs),chief=chiefChat(center)!
  const w=createWorkshop(base,packs,developmentCheckout);connectWorkshop(packs)
  installReviews(w)
  const latch=installPermissionsResident(w)!
  t.after(()=>{bindDiagnostics(async()=>[]);for(const p of packs)p.db.close();rmSync(dir,{recursive:true,force:true})})
  const claim=(p:Pack,id?:string)=>{
    const task=p.claim()!;assert(task);if(id) assert.equal(task.id,id)
    const run=uuid();p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
    return {task,principal:agentPrincipal(p,task,run)}
  }
  const call=(p:Pack,c:Principal,args:Row)=>invoke(p,c,'workshop.permissions',args)
  const request=async(p:Pack,thread:string,text:string,params:Row)=>{
    const id=p.message(thread,text);const src=claim(p,id)
    const opened=await call(p,src.principal,{action:'request',...params})
    assert.equal(opened.outcome,'ok',opened.summary)
    const data=opened.data as Row
    if(p!==w)p.finish(src.task,'completed')
    return {data,src}
  }
  return {dir,base,server,packs,pack,outside,unrelated,alpha,worker,other,member,center,chief,w,latch,claim,call,request}
}

/** A case assigned before immediate access answers were introduced. */
export function legacyCase(f:ReturnType<typeof fixture>,mode:'inspect'|'repair',named:boolean) {
  const {pack,alpha,worker,w,latch,claim,member}=f
  installPermissionCases(w)
  const src=claim(pack,pack.message(alpha,'Inspect the existing permission case.'))
  const task=w.message(latch.thread,'Report the existing permission case.')
  const id=uuid()
  w.run(`insert into workshop_permission_cases(id,source_pack,source_task,source_thread,source_member,source_root,authority,mode,original,request,target_pack,target_resource,target_member,task,created)
    values(?,?,?,?,?,?,'alpha',?,'','',?,?,?,?,?)`,id,pack.id,src.task.id,alpha,src.task.owner,src.task.root,mode,pack.id,named?'pack.query':null,named?member(pack,worker):null,task,Date.now())
  return {src,data:{case:id,task}}
}

export function directMessage(p:Pack,thread:string,text:string) {
  return p.message(thread,text,false,undefined,false,undefined,undefined,undefined,{connectedOwner:true})
}

export function signedRequest(p:Pack,thread:string,text:string) {
  return p.message(thread,text,false,undefined,false,undefined,undefined,undefined,{requestKey:uuid(),connectedOwner:true,peopleOwner:true})
}

/** A failure inside Wolfpack, recorded the way a real call records it. */
export function recordFault(p:Pack,c:Principal,tool='pack.query') {
  const id=uuid(),now=Date.now()
  p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome) values(?,'agent',?,?,?,?,?,?,'fixture','{}',?,?,'failed')`,
    id,c.member,'fixture',c.session,c.run,c.root,tool,now,now)
  p.run("insert into toolkit_failures values(?,'runtime','Private fault detail.')",id)
  p.run("insert into toolkit_refusals values(?,'bug',null)",id)
  return id
}
