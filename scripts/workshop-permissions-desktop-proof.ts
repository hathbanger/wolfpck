// Exercise an owner's actual Workshop chat, supplying only the model's tool choices.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { createCanvas } from '@napi-rs/canvas'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installPermissionsResident } from '../runtime/workshop/permissions-resident.ts'
import { agentPrincipal, invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

const profile=mkdtempSync(join(tmpdir(),'wolfpack-latch-proof-'))
const base=join(profile,'packs'), pack=new Pack(base,randomUUID(),'Widgets fixture')
const binding={provider:'ollama',model:'fixture'} as const
const worker=pack.agent('Rook','Release checker','R',binding)
const other=pack.agent('Piper','Other worker','P',binding)
const member=pack.one('select owner from threads where id=?',worker).owner
const unaffected=pack.one('select owner from threads where id=?',other).owner
const w=createWorkshop(base,new Set([pack]),developmentCheckout)
w.run('update threads set binding=?',JSON.stringify(binding))
const latch=installPermissionsResident(w)!
const workshopId=w.id, packId=pack.id, workshopDB=join(w.dir,'state.sqlite'), packDB=join(pack.dir,'state.sqlite')
const screenshot=join(profile,'permission-denied.png')
const canvas=createCanvas(850,200), context=canvas.getContext('2d')
context.fillStyle='#18202a'; context.fillRect(0,0,850,200)
context.fillStyle='#ffffff'; context.font='24px sans-serif'; context.fillText('Rook · Widgets fixture',30,50)
context.fillStyle='#ffae84'; context.fillText('pack.query denied — member grant disabled',30,112)
writeFileSync(screenshot,canvas.toBuffer('image/png'))
const read=(dbPath:string,sql:string,...args:(string|number)[])=>{
  const db=new DatabaseSync(dbPath,{readOnly:true})
  try {return db.prepare(sql).all(...args)} finally {db.close()}
}
const errors:string[]=[]
let calls=0, pressed=false
const reply='pack.query is off for Rook. Use the card to turn it on.'
const done='Rook has pack.query again.'
const model=createServer(async(req,res)=>{
  try {
    if(req.url==='/api/tags') return res.end(JSON.stringify({models:[{name:'fixture'}]}))
    if(req.url==='/api/show') return res.end(JSON.stringify({capabilities:['completion','tools','vision'],details:{parameter_size:'1B'}}))
    if(req.url!=='/v1/chat/completions') return res.writeHead(404).end()
    let body=''
    for await(const chunk of req) body+=chunk
    const request=JSON.parse(body),messages=request.messages as Row[]
    const user=messages.findLastIndex(m=>m.role==='user')
    const results=messages.slice(user+1).filter(m=>m.role==='tool').map(m=>JSON.parse(m.content))
    const requested=JSON.stringify(messages[user]?.content).includes('LATCH_DESKTOP_FIXTURE')
    let delta:Row={role:'assistant',content:'Fixture idle.'}, finish='stop'
    if(pressed) delta={role:'assistant',content:done}
    else if(requested) {
      assert.ok(request.tools?.some((tool:Row)=>tool.function.name==='pack_workshop_permissions'),'Latch tool missing from execution turn')
      if(results.length===0 || results.length===1) {
        if(results.length===1) {assert.equal(results[0].outcome,'ok');assert.equal(results[0].data.grant.memberDenied,true)}
        const input={action:results.length?'repair':'inspect',pack:packId,member:'Rook',resource:'pack.query'}
        delta={role:'assistant',tool_calls:[{index:0,id:'latch-'+results.length,type:'function',function:{name:'pack_workshop_permissions',arguments:JSON.stringify(input)}}]}
        calls++;finish='tool_calls'
      } else {
        assert.equal(results[1].outcome,'ok');assert.equal(results[1].data.result,'asked')
        delta={role:'assistant',content:reply}
      }
    }
    const chunk=(delta:Row,finish_reason:string|null)=>'data: '+JSON.stringify({id:'latch-fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n'
    res.writeHead(200,{'content-type':'text/event-stream'}).end(chunk(delta,null)+chunk({},finish)+'data: [DONE]\n\n')
  } catch(error) {errors.push(String(error));res.writeHead(500).end(String(error))}
})
let app:Awaited<ReturnType<typeof _electron.launch>>|undefined
try {
  for(const id of [member,unaffected]) await toolkitCommand(pack,'toolkitAccess',{member:id,resource:'pack.query',enabled:false})
  const first=pack.message(worker,'Query the fixture count.'), task=pack.claim()!, run=randomUUID()
  assert.equal(first,task.id)
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
  assert.equal((await invoke(pack,agentPrincipal(pack,task,run),'pack.query',{sql:'select 42 as fixture_count'})).outcome,'denied')
  pack.finish(task,'blocked');pack.db.close();w.db.close()
  await new Promise<void>(ok=>model.listen(0,'127.0.0.1',ok))
  app=await _electron.launch({args:[resolve('.')],env:{...process.env,WOLFPACK_SERVER_URL:'',WOLFPACK_SERVER_TOKEN:'',WOLFPACK_PROFILE:profile,WOLFPACK_NODE:process.execPath,WOLFPACK_TEST_WINDOW:'hidden',WOLFPACK_OLLAMA_URL:'http://127.0.0.1:'+(model.address() as {port:number}).port}})
  const page=await app.firstWindow()
  await expect(page.getByRole('button',{name:'Workshop',exact:true})).toBeVisible({timeout:20000})
  await page.getByRole('button',{name:'Workshop',exact:true}).click()
  await page.getByRole('button',{name:'Chat with Latch',exact:true}).click()
  await page.getByRole('button',{name:'Agent details for Latch'}).click()
  await expect(page.getByText('Permissions · Workshop',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Agent settings'}).click()
  await page.getByRole('tab',{name:'Setup',exact:true}).click()
  await expect(page.getByLabel('Conversation tools')).toHaveValue('execute')
  await page.getByRole('button',{name:'Close agent details'}).click()
  await page.getByLabel('Choose chat attachments').setInputFiles(screenshot)
  const composer=page.getByRole('textbox',{name:'Message',exact:true})
  await composer.fill('LATCH_DESKTOP_FIXTURE: Rook cannot run pack.query in Widgets fixture. Diagnose this screenshot and restore the grant.')
  await page.getByRole('button',{name:'Send',exact:true}).click()
  await expect(page.locator('.transcript').getByText(reply,{exact:true})).toBeVisible({timeout:35000})
  assert.equal(read(packDB,'select 1 from kit_denials where member=? and resource=?',member,'pack.query').length,1,'nothing changes before the button')
  if(process.argv[2]) await page.screenshot({path:process.argv[2].replace(/\.png$/,'-card.png')})
  pressed=true
  await page.getByRole('button',{name:'Turn it on',exact:true}).first().click()
  await expect.poll(()=>read(workshopDB,"select state from workshop_permission_repairs where state='verified'").length,{timeout:35000}).toBe(1)
  await expect.poll(()=>read(packDB,"select 1 from events where json_extract(body,'$.text') like '%trying again%'").length,{timeout:35000}).toBe(1)
  assert.equal(read(packDB,'select 1 from kit_denials where member=? and resource=?',member,'pack.query').length,0)
  assert.equal(read(packDB,'select 1 from kit_denials where member=? and resource=?',unaffected,'pack.query').length,1)
  assert.equal(read(workshopDB,"select 1 from events where thread=? and kind='upload'",latch.thread).length,1)
  assert.equal(calls,2);assert.deepEqual(errors,[])
  if(process.argv[2]) await page.screenshot({path:process.argv[2]})
  console.log('PASS native Workshop Latch chat: the denied grant got one card, the button turned it on, the blocked job resumed, and the other agent’s switch did not change.')
} catch(error) {
  console.error('Model fixture errors:',errors,'Tool calls:',calls)
  console.error('Task evidence:',read(workshopDB,'select state,input from tasks where owner=?',latch.member))
  if(app && process.argv[2]) await (await app.firstWindow()).screenshot({path:process.argv[2].replace(/\.png$/,'-failed.png')}).catch(()=>{})
  throw error
} finally {
  await app?.close()
  model.closeAllConnections();await new Promise<void>(ok=>model.close(()=>ok()))
  rmSync(profile,{recursive:true,force:true})
}
