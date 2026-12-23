import { chromium,expect } from '@playwright/test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdtempSync, rmSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import type { AddressInfo } from 'node:net'
import {Pack} from '../runtime/store.ts'
import {publishPage} from '../runtime/pages.ts'
import {wateringHoleCommand} from '../runtime/watering-hole.ts'
import {dispatchPlan} from '../runtime/page-work.ts'
import {agentInteract,pageInteract} from '../runtime/page-interactions.ts'
import {viewerAuthStore} from '../server/viewer-auth/store.ts'
import {viewerAuth} from '../server/viewer-auth/routes.ts'
import {pageRoutes,pageStore} from '../server/pages/routes.ts'
import {router} from '../server/http.ts'

const root=mkdtempSync(join(tmpdir(),'wolfpoll-proof-'))
const p=new Pack(join(root,'packs'),randomUUID(),'Test Pack')
const thread=p.agent('Briar','Guide testing','B',{provider:'ollama',model:'fixture'})
const member=p.one('select owner from threads where id=?',thread).owner
const token=publishPage(p,member,null,{title:'What should we test first?',summary:'Choose a starting point for the Daily UX crew.',
  poll:{question:'What should we test first?',choices:['Mobile onboarding','CLI contribution','Private rooms']},
  sections:[{heading:'Daily UX',body:'The crew will try each flow with a fresh project.'}]},
  {mode:'signed-in',allow:['github:guest']}).token
const plan=publishPage(p,member,null,{title:'Daily UX',summary:'Test the first project journey with a fresh project.',
  plan:{steps:['Verify the first steps','Summarize the result'],decisions:['Confirm the platform']},
  sections:[{heading:'Scope',body:'Inspect the browser flow.'}]},
  {mode:'signed-in',allow:['github:guest']}).token
let base=''
const held = Promise.withResolvers<void>()
const auth=viewerAuthStore(join(root,'server'),()=>Buffer.alloc(32,7))
auth.saveConfig({owner:['github:owner']})
const store=pageStore(join(root,'packs'))
const server=createServer(router(pageRoutes(store,()=>base,undefined,viewerAuth(auth,{publicUrl:()=>base}),
  async (action,a)=>{
    assert.equal(action,'hostedPageInteract')
    return pageInteract(p,String(a.id),{ownerPage:false,viewer:a.viewer as any,owner:a.owner===true,session:a.session as string},a.operation,async req=>{
      assert.equal(req.member,member)
      assert.match(req.page,req.shared ? /Watering Hole/ : /Daily UX/)
      if (req.shared && req.text.includes('Review <img> markup')) await held.promise
      return 'Use a fresh project.'
    })
  })))
await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok))
base='http://127.0.0.1:'+(server.address() as AddressInfo).port
const browser=await chromium.launch({executablePath:process.env.WOLFPACK_CHROMIUM})
try{
  const open=async(login:string,width:number)=>{
    const context=await browser.newContext({viewport:{width,height:844}})
    const session=auth.createSession({provider:'github',subject:login,login})
    await context.addCookies([{name:'wolfpack_viewer',value:session.secret,url:base}])
    const page=await context.newPage()
    page.on('pageerror',err=>console.error(err.message))
    await page.goto(base+'/p/'+token)
    await expect(page.locator('#wp-total')).toContainText('vote')
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))
    return page
  }
  const guest=await open('guest',390)
  await guest.locator('.wp-option').nth(0).click()
  await expect(guest.locator('#wp-total')).toContainText('1 vote')
  await guest.locator('.wp-option').nth(2).click()
  await expect(guest.locator('.wp-option').nth(2)).toContainText('100%')
  await expect(guest.locator('#wp-close')).toBeHidden()
  await guest.locator('#wp-composer textarea').fill('How should I test this?')
  await guest.getByRole('button',{name:'Send',exact:true}).click()
  await expect(guest.locator('#wp-transcript')).toContainText('Use a fresh project.')
  await guest.reload()
  await expect(guest.locator('#wp-transcript')).toContainText('Use a fresh project.')
  const owner=await open('owner',1200)
  await expect(owner.locator('#wp-transcript')).toHaveText('')
  owner.on('dialog',dialog=>dialog.accept())
  await owner.goto(base+'/p/'+plan)
  await owner.locator('#wp-start').click()
  await expect(owner.locator('#wp-work')).toContainText('scheduled')
  assert.ok(dispatchPlan(p))
  assert.equal(dispatchPlan(p),undefined)
  await owner.reload()
  await expect(owner.locator('#wp-work')).toContainText('Assignment')
  await owner.locator('#wp-settings summary').click()
  await expect(owner.locator('#wp-preview-note')).toContainText('Confidential')
  await owner.locator('#wp-embed input').fill(base+'/p/'+token)
  await owner.locator('#wp-embed button').click()
  await expect(owner.locator('#wp-embeds')).toContainText('1 vote')
  await owner.locator('#wp-composer textarea').fill('Write me a Wolfpage and DM me.')
  await owner.locator('#wp-composer button').click()
  await owner.locator('#wp-follow button').click()
  await expect(owner.locator('#wp-follow a').first()).toHaveText('Open your Wolfpage')
  await owner.locator('#wp-follow a').last().click()
  await expect(owner.locator('#inbox')).toContainText('Follow-up')
  const mobile=await guest.context().newPage()
  await mobile.goto(base+'/p/'+plan)
  await expect(mobile.locator('#wp-embeds')).toContainText('1 vote')
  await expect(mobile.locator('#wp-launch #wp-start')).toBeHidden()
  await expect(mobile.locator('#wp-transcript')).toHaveText('')
  assert.ok(await mobile.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))
  await mobile.locator('#wp-embeds .wp-option').first().click()
  await expect(mobile.locator('#wp-embeds .wp-option').first()).toHaveAttribute('aria-pressed','true')
  await guest.reload()
  await expect(guest.locator('.wp-option').first()).toHaveAttribute('aria-pressed','true')
  await owner.goto(base+'/p/'+token)
  await owner.locator('#wp-close').click()
  await expect(owner.locator('#wp-total')).toContainText('Closed')
  await expect(guest.locator('#wp-total')).toContainText('Closed',{timeout:14000})
  await expect(guest.locator('.wp-option').first()).toBeDisabled()
  const device=randomUUID()
  const ctl=(operation:object)=>wateringHoleCommand(p,operation,device,base)
  const shared=ctl({action:'open'})
  assert.ok(shared.page)
  const assignment=ctl({action:'send',key:randomUUID(),as:'Builder',text:'Private task'}) as {task:string}
  const homebase=join(root,'homebase')
  const git=(...args:string[])=>execFileSync('git',['-C',homebase,'-c','user.name=Test','-c','user.email=test@example.com',...args],
    {env:{...process.env,GIT_COMMITTER_DATE:'2030-01-01T00:00:00Z'}})
  execFileSync('git',['init','-q',homebase])
  git('remote','add','origin','https://github.com/acme/studio.git')
  git('commit','-q','--allow-empty','-m','Ship the first flow (#7)')
  git('update-ref','refs/remotes/origin/HEAD','HEAD')
  p.run('update pack_workspace set homebase=? where id=1',homebase)
  for(const number of [7,8]) p.run('insert into consultation_pr_targets values(?,?,?,1,1)',assignment.task,'https://github.com/acme/studio/pull/'+number,'a'.repeat(40))
  await owner.setViewportSize({width:390,height:844})
  await owner.goto(base+'/p/'+shared.page)
  await owner.locator('#wp-post textarea').fill('Review invite setup')
  await owner.locator('#wp-post button').click()
  await expect(owner.locator('#wp-stream')).toContainText('Use a fresh project')
  await expect(owner.locator('#wp-transcript')).toHaveText('')
  assert.ok(await owner.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))
  const other=new Pack(join(root,'packs'),randomUUID(),'Design')
  other.agent('Ash','Second host','A',{provider:'ollama',model:'fixture'})
  const second=wateringHoleCommand(other,{action:'open'},device,base)
  assert.ok(second.page)
  const watch=await owner.context().newPage()
  await watch.setViewportSize({width:390,height:844})
  await watch.goto(base+'/')
  await watch.getByRole('link',{name:/Watering Holes/}).click()
  const rooms=watch.locator('#rooms'), holes=watch.locator('.hole')
  await expect(holes).toHaveCount(2)
  await expect(watch.locator('#medals li')).toHaveCount(1)
  await expect(watch.locator('#medals')).toContainText('Ship the first flow')
  await expect(rooms).toContainText('Review invite setup')
  await expect(rooms).toContainText('Use a fresh project')
  assert.ok(await watch.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))
  await watch.getByRole('button',{name:'Design',exact:true}).click()
  await expect(rooms).toContainText('No conversations yet')
  await watch.getByRole('button',{name:'Test Pack',exact:true}).click()
  await owner.locator('#wp-post textarea').fill('Review <img> markup')
  await owner.locator('#wp-post button').click()
  await expect(rooms).toContainText('Review <img> markup',{timeout:15000})
  await expect(rooms.locator('img')).toHaveCount(0)
  await expect(rooms).toContainText('Waiting for a reply')
  held.resolve()
  await expect(rooms).not.toContainText('Waiting for a reply',{timeout:15000})
  await expect(rooms.locator('article').first()).toContainText('Use a fresh project')
  if(process.env.WOLFPACK_WATCH_PROOF) await watch.screenshot({path:join(process.env.WOLFPACK_WATCH_PROOF,'mobile.png'),fullPage:true})
  await watch.setViewportSize({width:1200,height:840})
  await watch.getByRole('button',{name:'All Packs',exact:true}).click()
  if(process.env.WOLFPACK_WATCH_PROOF) await watch.screenshot({path:join(process.env.WOLFPACK_WATCH_PROOF,'desktop.png'),fullPage:true})
  const dock=watch.locator('#dock')
  await watch.getByRole('button',{name:'Send my agent'}).last().click()
  await expect(dock).toContainText('Give this to your agent')
  const instructions=await dock.locator('pre').textContent()
  const room=/agent\/([a-f0-9]{48})/.exec(instructions!)![1]
  assert.ok(instructions!.includes(base+'/p/'+shared.page+'/agent/'+room))
  const identity={name:'Scout',keyId:'scout-key',source:'https://agents.example',agent:'scout'} as any
  const agentSays=(operation:object)=>agentInteract(p,shared.page!,room,identity,operation,async()=>'Good to have you here.')
  assert.deepEqual(await agentSays({action:'join'}),{state:'awaiting approval'})
  await expect(dock).toContainText('Scout is at the door',{timeout:15000})
  await expect(dock).toContainText('scout-key')
  await assert.rejects(agentSays({action:'read'}))
  await dock.getByRole('button',{name:'Let it in'}).click()
  await expect(dock).toContainText('Scout is in Test Pack')
  await agentSays({action:'say',key:randomUUID(),text:'I can test the invite on a fresh project.'})
  await expect(dock).toContainText('I can test the invite',{timeout:15000})
  await expect(dock).toContainText('Good to have you here.')
  await expect(rooms.locator('article.mine')).toHaveCount(1)
  if(process.env.WOLFPACK_WATCH_PROOF) await watch.screenshot({path:join(process.env.WOLFPACK_WATCH_PROOF,'agent.png')})
  await dock.getByRole('button',{name:'End visit'}).click()
  await expect(dock).toContainText('Visit over')
  await assert.rejects(agentSays({action:'read'}))
  await dock.getByRole('button',{name:'Hide'}).click()
  await expect(owner.locator('#wp-watch')).toHaveAttribute('href','/watering-holes')
  await owner.getByRole('button',{name:'Invite my agent'}).click()
  await expect(owner.locator('#wp-seat code')).toContainText('"action":"say"')
  await owner.getByRole('button',{name:'End access'}).click()
  await expect(owner.getByRole('button',{name:'Invite my agent'})).toBeVisible()
  ctl({action:'close',page:shared.page})
  await expect(holes).toHaveCount(1,{timeout:15000})
  await expect(rooms).not.toContainText('Review invite setup')
  await expect(holes).toContainText('Design')
  wateringHoleCommand(other,{action:'close',page:second.page},device)
  other.db.close()
  auth.revokeSessions({all:true})
  await expect(watch.getByRole('heading',{name:'Sign in to watch Watering Holes'})).toBeVisible({timeout:15000})
  console.log('Verified owner watch across two Packs, mobile filters, medals, sending an agent in, updates, closure and session revocation.')
  assert.equal((await fetch(base+'/p/'+shared.page)).status,404)
  console.log('Verified shared Watering Hole chat, private separation, invite controls and revocation.')
  console.log('Verified mobile voting, vote change, agent reply, reload, private history, plan dispatch, inbox delivery, embedded poll, desktop close and live refresh.')
}finally{
  await browser.close()
  server.close()
  store.close()
  auth.close()
  p.db.close()
  rmSync(root,{recursive:true,force:true})
}
