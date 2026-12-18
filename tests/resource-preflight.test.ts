import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { getSource, mount, queue, readFile, tick } from '../runtime/toolkit/sources.ts'

const binding = {provider:'ollama' as const, model:'fixture'}

function fixture(t: import('node:test').TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(),'wp-resource-preflight-')))
  const packs = join(base,'profile','packs'), root = join(base,'chart')
  mkdirSync(packs,{recursive:true})
  mkdirSync(root)
  const p = new Pack(packs,randomUUID(),'Resource fixture')
  t.after(()=>{p.db.close();rmSync(base,{recursive:true,force:true})})
  saveWorkspace(p,'Resource fixture',resolveWorkspace({homebase:root},packs).settings)
  const thread = p.agent('Anvil','Investigates chart evidence','A',binding)
  const member = p.one('select owner from threads where id=?',thread).owner
  p.message(thread,'Read the approved synthetic chart.')
  const task = p.claim()!, run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,JSON.stringify({workspace:{homebase:root}}))
  const c = agentPrincipal(p,task,run)
  const preflight = async(tool:string,input:Row) =>
    (await invoke(p,c,'toolkit.check',{tool,input})).data as Row
  const ref = (source:string,path:string) =>
    ({source,path,hash:p.one('select hash from kit_files where source=? and path=?',source,path).hash})
  return {p,c,member,root,preflight,ref}
}

test('indexed resource preflight agrees with execution and preserves current disk checks',async t=>{
  const {p,c,member,root,preflight,ref} = fixture(t)
  writeFileSync(join(root,'chart.ts'),'export const label = "Synthetic chart marker"\n')
  const source = await mount(p,root)
  await tick(p)
  const input = ref(source,'chart.ts')
  const code = {source,path:input.path,line:1,column:14,operation:'definition'}
  const search = {source,query:'Synthetic chart marker'}
  const docs = {source,package:'example'}
  const command = {location:'inputs',source,files:[{path:input.path,hash:input.hash}],command:'cat',args:[input.path]}
  for (const [tool,args] of [['source.read',input],['code.inspect',code],['knowledge.search',search],['docs.lookup',docs],['computer.run',command]] as const) {
    assert.equal((await preflight(tool,args)).status,'available',tool)
  }
  const read = await invoke(p,c,'source.read',input)
  assert.equal(read.outcome,'ok')
  assert.match((read.data as Row).text,/Synthetic chart marker/)
  const oldRevision = p.one('select revision from kit_sources where id=?',source).revision
  writeFileSync(join(root,'chart.ts'),'export const label = "Updated synthetic chart marker"\n')
  assert.equal((await preflight('source.read',input)).status,'available')
  assert.equal((await invoke(p,c,'source.read',input)).outcome,'stale')
  queue(p,source)
  await tick(p)
  assert.equal((await preflight('source.read',input)).status,'stale')
  const current = ref(source,input.path)
  assert.equal((await preflight('source.read',{...current,revision:oldRevision})).status,'stale')
  assert.equal((await preflight('code.inspect',{...code,revision:oldRevision})).status,'stale')
  assert.equal((await preflight('source.read',current)).status,'available')
  assert.equal((await invoke(p,c,'source.read',current)).outcome,'ok')
  // Revocation during I/O must be enforced before returning any indexed content.
  const snapshot = getSource(p,c,source)
  const revoked = {...c,guard:()=>{c.guard();p.run('insert or ignore into kit_denials values(?,?)',member,source)}}
  await assert.rejects(readFile(p,revoked,snapshot,current.path,current.hash),/cannot read the requested source or file/)
  for (const [tool,args] of [['source.read',current],['code.inspect',code],['knowledge.search',search],['docs.lookup',docs],['computer.run',{...command,files:[{path:current.path,hash:current.hash}]}]] as const) {
    const checked = await preflight(tool,args)
    assert.equal(checked.status,'denied',JSON.stringify({tool,checked}))
    assert.equal(checked.category,'context')
    const actual = await invoke(p,c,tool,args)
    assert.equal(actual.outcome,'denied',tool)
    assert.equal(actual.summary,checked.reason,tool)
    assert.equal(actual.data,null,tool)
  }
  assert.deepEqual(await preflight('source.read',current),await preflight('source.read',{...current,source:randomUUID()}))
  assert.equal((await preflight('source.read',{path:join(root,current.path)})).status,'needs_action')
})

test('revoked nested mount cannot be read, searched or recovered from a warmed compiler through its ancestor',async t=>{
  const {p,c,member,root,preflight,ref} = fixture(t)
  const nested = join(root,'nested')
  mkdirSync(nested)
  writeFileSync(join(root,'index.ts'),"import {chart} from './nested/chart'\nexport const view = chart\n")
  writeFileSync(join(nested,'chart.ts'),'export const chart = "Synthetic nested marker"\n')
  const parent = await mount(p,root)
  await tick(p)
  const child = await mount(p,nested)
  await tick(p)
  const throughParent = ref(parent,'nested/chart.ts')
  const throughChild = ref(child,'chart.ts')
  const normal = ref(parent,'index.ts')
  const code = {source:parent,path:normal.path,line:2,column:22,operation:'definition'}
  const warm = await invoke(p,c,'code.inspect',code)
  assert.equal(warm.outcome,'ok',warm.summary)
  assert.ok((warm.data as Row).results.some((r:Row)=>r.path==='nested/chart.ts'))
  assert.equal((await invoke(p,c,'source.read',throughParent)).outcome,'ok')
  p.run('insert into kit_denials values(?,?)',member,child)
  for (const input of [throughParent,throughChild]) {
    const check = await preflight('source.read',input)
    assert.equal(check.status,'denied')
    const result = await invoke(p,c,'source.read',input)
    assert.equal(result.outcome,'denied')
    assert.equal(result.summary,check.reason)
    assert.equal(result.data,null)
  }
  assert.equal((await preflight('source.read',{path:join(nested,'chart.ts')})).status,'needs_action')
  for (const query of [{query:'Synthetic nested marker'},{source:parent,query:'Synthetic nested marker'}]) {
    const result = await invoke(p,c,'knowledge.search',query)
    assert.equal(result.outcome,'ok',result.summary)
    assert.ok((result.data as Row).hits.every((hit:Row)=>hit.source===parent && hit.path===normal.path))
    assert.doesNotMatch(JSON.stringify(result.data),/Synthetic nested marker|nested\/chart\.ts/)
  }
  const inspected = await invoke(p,c,'code.inspect',code)
  assert.equal(inspected.outcome,'ok',inspected.summary)
  assert.ok(!(inspected.data as Row).results.some((r:Row)=>r.path==='nested/chart.ts'))
  const hiddenCode = {...code,path:throughParent.path,line:1,column:14}
  assert.equal((await preflight('code.inspect',hiddenCode)).status,'denied')
  assert.equal((await invoke(p,c,'code.inspect',hiddenCode)).outcome,'denied')
  assert.equal((await preflight('project.context',{directory:'nested'})).status,'denied')
  assert.equal((await invoke(p,c,'project.context',{directory:'nested'})).outcome,'denied')
  assert.equal((await preflight('github.repository',{})).status,'denied')
  assert.equal((await preflight('index.status',{})).status,'denied')
  assert.equal((await invoke(p,c,'source.read',normal)).outcome,'ok')
})
