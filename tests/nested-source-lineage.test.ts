import { ownerLimit } from './fixtures/sharing-reader.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { contextExpired } from '../runtime/source-context.ts'
import { consultPackLibrarian } from '../runtime/librarian-consultation.ts'
import type { ceremonyTurn } from '../runtime/codex-account.ts'
import { packGuide } from '../runtime/knowledge-guide.ts'
import { consultationReplies, handoffPrompt, recordBriefAccess, workBrief } from '../runtime/work-handoffs.ts'
import { inheritAccess } from '../runtime/toolkit/access.ts'
import { agentPrincipal, invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import type { Row, ToolId } from '../runtime/toolkit/contracts.ts'
import { mount, tick } from '../runtime/toolkit/sources.ts'

const binding = {provider:'ollama' as const, model:'fixture'}

async function fixture(t: import('node:test').TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(),'wp-nested-lineage-')))
  const packs = join(base,'profile','packs'), root = join(base,'chart')
  mkdirSync(packs,{recursive:true})
  const nested = join(root,'nested'), deep = join(nested,'deep')
  mkdirSync(deep,{recursive:true})
  writeFileSync(join(root,'README.md'),'# Chart\n\nOrdinaryparentfixture for the test.\n')
  writeFileSync(join(root,'index.ts'),"import {chart} from './nested/deep/chart'\nexport const view = chart\n")
  writeFileSync(join(deep,'chart.ts'),'export const chart = "Synthetic inbound marker 832"\n')
  writeFileSync(join(nested,'ARCHITECTURE.md'),'# Nested architecture\n\nSynthetic architecture excerpt for the nested chart.\n')
  writeFileSync(join(root,'package.json'),'{"dependencies":{"example":"1.0.0"}}')
  mkdirSync(join(root,'node_modules/example'),{recursive:true})
  writeFileSync(join(root,'node_modules/example/package.json'),'{"name":"example","version":"1.0.0"}')
  writeFileSync(join(root,'node_modules/example/README.md'),'# Example\n\nSynthetic versioned package instructions.\n')
  let p = new Pack(packs,randomUUID(),'Resource fixture')
  const id = p.id
  t.after(()=>{if(p.db.isOpen)p.db.close();rmSync(base,{recursive:true,force:true})})
  saveWorkspace(p,'Resource fixture',resolveWorkspace({homebase:root},packs).settings)
  const add = (name:string)=>{
    const chat = p.agent(name,'Investigates chart evidence',name[0],binding)
    return {chat,id:p.one('select owner from threads where id=?',chat).owner as string,name}
  }
  const anvil = add('Anvil'), ridge = add('Ridge'), slate = add('Slate')
  const parent = await mount(p,root)
  await tick(p)
  const child = await mount(p,nested)
  await tick(p)
  const grandchild = await mount(p,deep)
  await tick(p)
  const ref = (source:string,path:string)=>({source,path,hash:p.one('select hash from kit_files where source=? and path=?',source,path).hash})
  function begin(text:string,manifest:Row={}) {
    const id = p.message(anvil.chat,text)
    const task = p.claim()!
    assert.equal(task.id,id)
    const run = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,JSON.stringify({workspace:{homebase:root},...manifest}))
    return {task,run,c:agentPrincipal(p,task,run,[ridge,slate])}
  }
  const resources = (run:string)=>p.rows('select distinct resource from kit_exposure where context=?',run).map(row=>row.resource)
  const allow = (member:string,resource:string,enabled:boolean)=>toolkitCommand(p,'toolkitAccess',{member,resource,enabled})
  return {get p(){return p},reopen:()=>{p.db.close();p=new Pack(packs,id);return p},root,anvil,ridge,slate,parent,child,grandchild,ref,begin,resources,allow}
}

test('nested grants expire only data whose read required those grants',async t=>{
  const f = await fixture(t)
  const {p,anvil,parent,child,grandchild,ref,begin,resources,allow} = f
  const calls = [
    {input:ref(parent,'README.md'),expected:[parent]},
    {input:ref(parent,'nested/deep/chart.ts'),expected:[parent,child,grandchild]},
    {input:ref(grandchild,'chart.ts'),expected:[grandchild]},
  ]
  const contexts:string[] = []
  for (const {input,expected} of calls) {
    const {task,run,c} = begin('Review the approved chart.')
    const result = await invoke(p,c,'source.read',input)
    assert.equal(result.outcome,'ok',result.summary)
    assert.deepEqual(resources(run).filter(id=>[parent,child,grandchild].includes(id)).sort(),expected.sort())
    contexts.push(run)
    p.finish(task,'completed')
  }
  await allow(anvil.id,child,false)
  assert.deepEqual(contexts.map(context=>contextExpired(p,context)),[false,true,false])
  await allow(anvil.id,child,true)
  assert.deepEqual(contexts.map(context=>contextExpired(p,context)),[false,true,false])
})

test('receiving prompts and the recipient epoch enforce the original nested data dependency',async t=>{
  const f = await fixture(t)
  const {p,anvil,ridge,slate,parent,child,ref,begin,allow,resources} = f
  const initial = begin('Read the chart label for the independent review.')
  const read = await invoke(p,initial.c,'source.read',ref(parent,'nested/deep/chart.ts'))
  assert.equal(read.outcome,'ok',read.summary)
  const marker = (read.data as Row).text
  const reply = p.event(anvil.chat,initial.task.id,anvil.id,'text',{text:marker,segment:initial.run})
  p.finish(initial.task,'completed')
  const objective = 'Please coordinate an independent review of the previous chart result.'
  const lead = begin(objective,{consultationReplies:[reply]})
  assert.equal(consultationReplies(p,lead.task.id,[reply],[anvil.id,ridge.id]).length,1)
  await allow(ridge.id,child,false)
  assert.equal(consultationReplies(p,lead.task.id,[reply],[anvil.id,ridge.id]).length,0)
  assert.equal(consultationReplies(p,lead.task.id,[reply],[anvil.id,slate.id]).length,1)
  const handoff = {mode:'assign',topic:objective,focus:'review',replyId:reply}
  ownerLimit(p)
  const without = await invoke(p,lead.c,'team.consult',{...handoff,member:'Ridge'})
  assert.equal(without.outcome,'ok',without.summary)
  assert.match(String((without.data as Row).notice),/was left out: Ridge may not receive it/)
  assert.doesNotMatch(handoffPrompt(workBrief(p,(without.data as Row).child)!),/Synthetic inbound marker 832/)
  const allowed = await invoke(p,lead.c,'team.consult',{...handoff,member:'Slate'})
  assert.equal(allowed.outcome,'ok',allowed.summary)
  const recipient = (allowed.data as Row).child
  const envelope = JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=?",recipient).body)
  const peer = 'fixture-peer-'+anvil.id
  p.run('update agents set peer=? where id=?',peer,anvil.id)
  p.receive(slate.id,peer,envelope)
  const task = p.claim()!
  assert.equal(task.id,recipient)
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
  const brief = workBrief(p,recipient)!
  assert.match(handoffPrompt(brief),/Synthetic inbound marker 832/)
  recordBriefAccess(p,agentPrincipal(p,task,run),brief)
  assert.ok(resources(run).includes(child))
  assert.ok(p.rows('select 1 from kit_exposure where context=? and member=? and resource=?',run,slate.id,child).length)
  await allow(slate.id,child,false)
  assert.equal(contextExpired(p,run),true)
  assert.doesNotMatch(handoffPrompt(workBrief(p,recipient)!),/Synthetic inbound marker 832/)
  await allow(anvil.id,child,false)
  assert.doesNotMatch(handoffPrompt(workBrief(p,recipient)!),/Synthetic inbound marker 832/)
})

test('ranked search, warm compiler, documentation, guide and staged commands retain their actual nested inputs',async t=>{
  const f = await fixture(t)
  const {p,anvil,parent,child,grandchild,ref,begin,resources,allow,root} = f
  const docSource = await mount(p,join(root,'package.json'))
  await tick(p)
  // The graph edge is returned from the parent hit even though the nested file
  // has no lexical match for the requested root-only phrase.
  p.run("insert or ignore into kit_graph_snapshot values(?, 'fixture', ?,null,1,0,'[]')",parent,p.one('select revision from kit_sources where id=?',parent).revision)
  p.run("insert or ignore into kit_graph_edges values(?, 'README.md', 'nested/deep/chart.ts', 'related', 'source', 'fixture edge')",parent)
  const pin = ref(parent,'nested/deep/chart.ts')
  const probes: {tool:ToolId;args:Row;dependency:string}[] = [
    {tool:'knowledge.search',args:{source:parent,query:'Ordinaryparentfixture'},dependency:grandchild},
    {tool:'code.inspect',args:{source:parent,path:'index.ts',line:2,column:22,operation:'definition'},dependency:grandchild},
    {tool:'code.inspect',args:{source:parent,path:'index.ts',line:2,column:22,operation:'definition'},dependency:child},
    {tool:'docs.lookup',args:{source:parent,package:'example'},dependency:docSource},
    {tool:'computer.run',args:{source:parent,files:[{path:pin.path,hash:pin.hash}],location:'inputs',command:'true'},dependency:child},
    {tool:'knowledge.guide',args:{entry:'layout'},dependency:grandchild},
  ]
  const contexts: {run:string;dependency:string}[] = []
  for (const {tool,args,dependency} of probes) {
    const {task,run,c} = begin('Review the chart resources.')
    const result = await invoke(p,c,tool,args)
    assert.equal(result.outcome,'ok',tool+': '+result.summary)
    assert.ok(resources(run).includes(dependency),tool+': '+JSON.stringify(resources(run)))
    if(tool==='knowledge.search') {
      const hits=(result.data as Row).hits
      assert.deepEqual(hits.map((hit:Row)=>hit.path),['README.md'])
      assert.ok(hits[0].relationships.some((edge:Row)=>edge.path==='nested/deep/chart.ts'))
    }
    contexts.push({run,dependency})
    p.finish(task,'completed')
  }
  await allow(anvil.id,child,false)
  for(const item of contexts.filter(item=>item.dependency!==docSource)) assert.equal(contextExpired(p,item.run),true)
  await allow(anvil.id,docSource,false)
  assert.equal(contextExpired(p,contexts.find(item=>item.dependency===docSource)!.run),true)
  const {c} = begin('Read the permitted chart summary.')
  const guide=await invoke(p,c,'knowledge.guide',{entry:'layout'})
  assert.equal(guide.outcome,'ok',guide.summary)
  assert.doesNotMatch(JSON.stringify(guide.data),/nested\//)
  const code=await invoke(p,c,'code.inspect',probes[1].args)
  assert.equal(code.outcome,'ok',code.summary)
  assert.doesNotMatch(JSON.stringify(code.data),/"path":"nested\/deep\/chart.ts"/)
})

test('upgrading old exposures restores provable nested lineage and retires ambiguous inherited context',async t=>{
  const f = await fixture(t)
  const {p,parent,child,grandchild,ref,begin,anvil,allow,resources} = f
  const sibling = begin('Read the parent-only chart.')
  assert.equal((await invoke(p,sibling.c,'source.read',ref(parent,'README.md'))).outcome,'ok')
  p.finish(sibling.task,'completed')
  const nested = begin('Read the deeper chart.')
  assert.equal((await invoke(p,nested.c,'source.read',ref(parent,'nested/deep/chart.ts'))).outcome,'ok')
  p.run('delete from kit_exposure where context=? and resource in (?,?)',nested.run,child,grandchild)
  p.finish(nested.task,'completed')
  const copied = begin('Review the earlier material.')
  inheritAccess(p,copied.run,[],[nested.run])
  p.finish(copied.task,'completed')
  p.db.exec('pragma user_version=92')
  const reopened = f.reopen()
  assert.ok(reopened.one('pragma user_version').user_version >= 93)
  assert.equal(contextExpired(reopened,sibling.run),false)
  assert.ok(resources(nested.run).includes(child))
  assert.equal(contextExpired(reopened,copied.run),true)
  await allow(anvil.id,child,false)
  assert.equal(contextExpired(reopened,nested.run),true)
  assert.equal(contextExpired(reopened,sibling.run),false)
})

test('shared guide cache and personal Librarian exclude nested evidence before deriving a response',async t=>{
  const f = await fixture(t)
  const {p,anvil,parent,child,begin,allow} = f
  const warm = packGuide(p)
  assert.ok(warm.entries.some(entry=>entry.key==='layout'&&entry.text.includes('nested/')))
  const task = begin('Review approved chart documentation.')
  const consulted = new Set<string>()
  const turn:typeof ceremonyTurn = async input=>{
    assert.match(input.prompt,/Synthetic architecture excerpt/)
    return {id:randomUUID(),text:JSON.stringify({answer:'The docs explain the chart.',sources:[0]}),draft:undefined}
  }
  const answer = await consultPackLibrarian(p,task.task,task.c,'Explain the chart.',AbortSignal.timeout(10000),turn,randomUUID(),id=>consulted.add(id))
  assert.equal(answer.state,'answered')
  assert.ok(consulted.has(child))
  await assert.rejects(consultPackLibrarian(p,task.task,task.c,'Explain the chart.',AbortSignal.timeout(10000),async input=>{
    const result = await turn(input)
    await allow(anvil.id,child,false)
    return result
  },randomUUID()),/source access changed/)
  const after = packGuide(p)
  assert.ok(after.files<warm.files)
  assert.doesNotMatch(JSON.stringify(after.entries),/nested\/|Nested architecture/)
  p.run("update kit_sources set state='indexing' where id=?",parent)
  assert.doesNotMatch(JSON.stringify(packGuide(p).entries),/nested\/|Nested architecture/)
  p.run("update kit_sources set state='ready' where id=?",parent)
  const permitted = new Set<string>()
  const safe = await consultPackLibrarian(p,task.task,task.c,'Explain the chart.',AbortSignal.timeout(10000),async input=>{
    assert.match(input.prompt,/Ordinaryparentfixture/)
    assert.doesNotMatch(input.prompt,/Synthetic architecture excerpt|Nested architecture|nested\/ARCHITECTURE/)
    return {id:randomUUID(),text:JSON.stringify({answer:'The parent doc is available.',sources:[0]}),draft:undefined}
  },randomUUID(),id=>permitted.add(id))
  assert.equal(safe.state,'answered')
  assert.ok(permitted.has(parent))
  assert.ok(!permitted.has(child))
})
