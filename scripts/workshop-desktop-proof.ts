// Exercise the owner's review and release controls. Simulate only the model's tool choices.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { _electron, expect } from '@playwright/test'
import { dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { createOwnerRoutine } from '../runtime/owner-routines.ts'
import { Pack } from '../runtime/store.ts'
import {
  connectWorkshop,
  workshopIdentity,
} from '../runtime/workshop/workspace.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { installSkillScout, saveScoutExample } from '../runtime/workshop/skill-scout.ts'
import { stageSkill } from '../runtime/workshop/skills.ts'
import { settleOwnerActions, trackOwnerAction } from '../runtime/owner-actions.ts'

const dir = mkdtempSync(join(tmpdir(), 'workshop-desktop-proof-')),
  base = join(dir, 'packs')
const id = randomUUID(),
  pack = new Pack(base, id, 'Desktop team')
const thread = pack.agent('Rivet', 'Desktop engineer', 'R', {
  provider: 'ollama',
  model: 'fixture',
})
const member = pack.one('select owner from threads where id=?', thread).owner
for (let i=0;i<9;i++) {
  pack.event(thread,null,'owner','text',{text:'What should I check in build '+i+'?', peopleOwner:1})
}
const personal=(text:string)=>pack.message(thread,text,true,undefined,false,undefined,undefined,undefined,{peopleOwner:true})
const task = personal('Check the caption on a sent PNG.')
const evidence = pack.event(thread, task, member, 'text', {
  text: 'The image loaded. The caption was obscured.',
})
pack.run("update tasks set state='completed' where id=?", task)
const secondDM=personal('Did tapping work?')
pack.event(thread,secondDM,member,'text',{text:'The tap worked.'})
pack.run("update tasks set state='completed' where id=?",secondDM)
const firstAt = Date.now() - 9 * 86400000
const interval = 14 * 86400000
const start=firstAt-10*interval
const scheduled = createOwnerRoutine(pack, {member, instruction:'Check handoff delivery. Keep private details here.', firstAt:start, everyMinutes:20160},start-1000)
const history:string[]=[]
for(let at=start;at<firstAt;at+=interval){
  const previous=dispatchChatRoutine(pack,at,scheduled.id)!
  history.push(pack.event(thread,previous,member,'text',{text:'Previous delivery '+(history.length+1)}))
  pack.run('update events set at=? where task=?',at,previous)
  pack.run("update tasks set state='completed' where id=?",previous)
}
const tick = dispatchChatRoutine(pack,firstAt,scheduled.id)!
pack.event(thread,tick,member,'text',{text:'The fixture arrived.'})
pack.run("update tasks set state='completed' where id=?",tick)
const earlier = Date.now()-3*86400000
const quiet = createOwnerRoutine(pack, {member,instruction:'Report only changes.',firstAt:earlier,everyMinutes:10080},earlier-1000)
const report = dispatchChatRoutine(pack,earlier,quiet.id)!
pack.run("insert into work_brief_runs values(?,null,0,'No changes','No changes')",report)
pack.run("update tasks set state='completed' where id=?",report)
const stalled = createOwnerRoutine(pack, {member,instruction:'Check stalled work.',firstAt:earlier,everyMinutes:1440},earlier-1000)
const pending = dispatchChatRoutine(pack,earlier,stalled.id)!
pack.run("update tasks set state='waiting_for_event' where id=?",pending)
dispatchChatRoutine(pack,Date.now(),stalled.id)
pack.run('update pack set paused=1')
pack.db.close()
const previews:string[]=[]
const provider=createServer(async(req,res)=>{
  res.setHeader('content-type','application/json')
  if(req.url==='/api/tags') return res.end(JSON.stringify({models:[{name:'fixture'}]}))
  if(req.url==='/api/show') return res.end(JSON.stringify({capabilities:['completion','tools']}))
  let body=''
  for await (const chunk of req)body+=chunk
  const messages=JSON.parse(body||'{}').messages
  const direct=messages?.[0]?.content.includes('In DMs, answer my question first.')
  previews.push(direct?'draft':'saved')
  const text=direct?'Test the caption first.':'I would start by checking the caption.'
  res.end(JSON.stringify({choices:[{message:{role:'assistant',content:JSON.stringify({action:'reply',text})}}]}))
})
await new Promise<void>(ready=>provider.listen(0,'127.0.0.1',ready))
provider.unref()
const launch = () =>
  _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: dir,
      WOLFPACK_OLLAMA_URL:'http://127.0.0.1:'+(provider.address() as {port:number}).port,
      WOLFPACK_NODE: process.execPath,
      WOLFPACK_TEST_WINDOW: 'hidden',
    },
  })
let app = await launch()
try {
  let page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const cmd = (name: string, args: Record<string, unknown> = {}) =>
    page.evaluate(([name, args]) => window.wolfpack.command(name, args), [
      name,
      args,
    ] as const)
  await page.locator('[data-pack-choice="'+id+'"]').click({timeout:30000})
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', id)
  await button('Workshop').click()
  await button('Create Workshop').click()
  await button('Improvements').click()
  const info = await cmd('workshopInfo')
  const owner = { pack: info.id, thread: info.thread }
  await cmd('pause', { pack: info.id, paused: true })
  await page.getByText(/Autonomous reviews ·/).click()
  await expect(page.getByText('Desktop team', {exact:true})).toBeVisible()
  const sourceDb = new DatabaseSync(join(base, id, 'state.sqlite'))
  try {
    sourceDb.prepare('update pack set name=?').run('Renamed desktop fixture')
    await expect(page.getByText('Renamed desktop fixture', {exact:true})).toBeVisible({timeout:5000})
    sourceDb.prepare('update pack set name=?').run('Desktop team')
    await expect(page.getByText('Desktop team', {exact:true})).toBeVisible({timeout:5000})
  } finally {
    sourceDb.close()
  }
  assert.deepEqual(
    (await cmd('packs')).map((p: { id: string }) => p.id),
    [id],
  )
  await button('Skills').click()
  const seedCard = page.getByRole('article').filter({hasText:'Turn a session into a lesson'})
  await expect(seedCard.getByRole('button',{name:'Inspect v1',exact:true})).toBeHidden()
  await seedCard.locator('summary').first().click()
  await seedCard.getByRole('button',{name:'Inspect v1',exact:true}).click()
  await button('Activate skill').click()
  await expect(button('Disable skill')).toBeVisible()
  await button('Desktop team').click()
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', id)
  await page.getByRole('complementary',{name:'Pack sidebar'}).getByRole('button',{name:'Chat with Rivet',exact:true}).click()
  const reply = page.locator('.transcript').getByText('The image loaded. The caption was obscured.', { exact: true })
  await expect(reply).toBeVisible()
  await reply.hover()
  await page.keyboard.press('Tab')
  await expect(button('Review with Dexter')).toHaveCount(0)
  await button('Pack menu').click()
  await page.locator('#workspace-tools').getByRole('button', { name: 'Tasks', exact: true }).click()
  await page.locator('#task-' + task).getByRole('button', { name: 'Review with Dexter' }).click()
  await page.getByText(/Shared evidence ·/).click()
  await expect(
    page
      .getByRole('dialog')
      .getByText('The image loaded. The caption was obscured.'),
  ).toBeVisible()
  await button('Submit to Dexter').click()
  await expect(button('Open Workshop')).toBeVisible()
  // Stop the worker before advancing the disposable assignment via its normal agent principal.
  await app.close()
  const w = new Pack(base, info.id)
  try {
    connectWorkshop(new Set([w]))
    const review = w.one('select id,task from improvement_reviews')
    w.run('update pack set paused=0')
    const t = w.claim()!
    assert.equal(t.id, review.task)
    const run = randomUUID()
    w.run(
      "insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",
      run,
      info.thread,
      t.id,
    )
    const who = agentPrincipal(w, t, run)
    assert.equal(who.member, workshopIdentity(w)!.dexter)
    assert.equal(
      (await invoke(w, who, 'skills.read', { id: 'review-execution' })).outcome,
      'ok',
    )
    assert.equal(
      (await invoke(w, who, 'sessions.inspect', { review: review.id })).outcome,
      'ok',
    )
    assert.equal((await invoke(w, who, 'skills.list', {})).outcome, 'ok')
    const draft = await invoke(w, who, 'skills.propose', {
      review: review.id,
      decision: 'propose',
      scope: 'pack',
      problem: 'An image can cover its caption.',
      evidence: [evidence],
      benefit: 'Check the visible caption.',
      verification: 'Inspect the sent message.',
      package: {
        markdown:
          '---\nname: inspect-caption\ndescription: Verify the caption on a sent image.\n---\n\nSend an image and check that its caption is visible.',
      },
    })
    assert.equal(draft.outcome, 'ok', draft.summary)
    const event = w.event(info.thread, null, who.member, 'text', {
      skillRelease: 'Inbox fixture', releaseDetail: 'PR #12988 · Verified repair', text: 'Inbox fixture',
    })
    w.run('insert into dexter_watch_recoveries values(?)', event)
    w.finish(t, 'completed')
    const scout=stageSkill(w,'global','',who.member,{
      markdown:'---\nname: trace-a-receipt\ndescription: Trace a durable delivery receipt.\n---\n\nCheck the receipt for the task before retrying.',
    })
    w.run('insert into dexter_skill_scout_drafts values(?,?,?,?,?)',
      scout.name,scout.version,t.id,'https://github.com/example/skills','Two attempts can produce one destination receipt.')
    installSkillScout(w)
    const example=w.claim()!
    saveScoutExample(w,example,'Two attempts produced one destination receipt.')
    for (const [title, detail] of [
      ['Check the caption', 'The full explanation for the caption fix.'],
      ['Check the caption', 'The full explanation for the caption fix.'],
      ['Check the caption', 'The full explanation for the caption fix.'],
      ['Check the image', 'The full explanation for the image fix.'],
    ]) {
      const report = w.message(info.thread, title)
      trackOwnerAction(w, {
        key: randomUUID(), kind: 'fix', label: 'Fix it', title, pack: w.id, thread: info.thread, task: report, source: '',
      })
      w.event(info.thread, report, who.member, 'text', { text: `Done: ${detail}` })
      w.run("update tasks set state='completed' where id=?", report)
    }
    settleOwnerActions(w, [w])
    w.run('update pack set paused=1')
  } finally {
    w.db.close()
  }
  const secondTeam=new Pack(base,randomUUID(),'Second team')
  secondTeam.run('update pack set paused=1')
  secondTeam.db.close()
  app = await launch()
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.locator('[data-pack-choice="'+id+'"]').click({timeout:30000})
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', id)
  await button('Workshop').click()
  const dashboard=page.getByRole('region',{name:'Workshop',exact:true})
  const fixes = dashboard.getByRole('list', { name: 'Your fixes' })
  const caption = fixes.getByRole('listitem').filter({ hasText: 'Check the caption' })
  const image = fixes.getByRole('listitem').filter({ hasText: 'Check the image' })
  await expect(caption.getByText('3 reports', { exact: true })).toBeVisible()
  await expect(image.getByText('1 report', { exact: true })).toBeVisible()
  const explanation = caption.getByText('The full explanation for the caption fix.', { exact: true })
  await expect(explanation).toBeHidden()
  await caption.locator('summary').focus()
  await page.keyboard.press('Enter')
  await expect(explanation).toBeVisible()
  await expect(image.getByText('The full explanation for the image fix.')).toBeHidden()
  await caption.getByRole('button', { name: 'Clear Check the caption' }).click()
  await expect(caption).toHaveCount(0)
  await expect(image).toBeVisible()
  await image.getByRole('button', { name: 'Open chat', exact: true }).click()
  await expect(page.locator('.transcript').getByText('Done: The full explanation for the image fix.')).toBeVisible()
  await button('Workshop').click()
  await expect(dashboard).toBeVisible()
  await dashboard.getByRole('button',{name:'Wolf tuner',exact:true}).click()
  const blueprints=page.getByRole('region',{name:'Agent blueprints',exact:true})
  const control=(name:string)=>blueprints.getByRole('button',{name,exact:true})
  const proof=process.env.WOLFPACK_BLUEPRINT_PROOF
  const capture=async (name:string)=>{
    assert(await blueprints.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=window.innerWidth+1))
    if(proof){
      const data=await app.evaluate(async ({BrowserWindow})=>{
        const image=await BrowserWindow.getAllWindows()[0].webContents.capturePage()
        return image.toPNG().toString('base64')
      })
      writeFileSync(proof+'-'+name+'.png',Buffer.from(data,'base64'))
    }
  }
  const cards=blueprints.locator('.wt-card')
  await expect(cards.first()).toBeVisible()
  await capture('grid')
  await blueprints.getByLabel('Sort wolves').selectOption('jobs')
  await blueprints.getByLabel('Find a wolf').fill('Rivet')
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('No ratings')
  await blueprints.getByLabel('Find a wolf').fill('')
  await blueprints.getByLabel('Filter blueprints by Pack').selectOption({label:'Desktop team'})
  await blueprints.getByRole('button',{name:/Rivet/}).click()
  await expect(blueprints.getByRole('heading',{name:'Rivet'})).toBeVisible()
  await capture('audit')
  await control('Review replies').click()
  const tunerReply=blueprints.locator('.wt-replies article').filter({hasText:'The image loaded.'})
  await expect(tunerReply).toContainText('Check the caption on a sent PNG.')
  await expect(blueprints.locator('.wt-replies')).not.toContainText('The fixture arrived.')
  const nailed=tunerReply.getByRole('button',{name:'Nailed it'})
  await nailed.click()
  await expect(nailed).toHaveAttribute('aria-pressed','true')
  assert((await cmd('replyFeedback',{pack:id,thread})).some((r:any)=>r.event===evidence&&r.verdict==='nailed'))
  await capture('replies')
  await control('Grid').click()
  await expect(cards.filter({hasText:'Rivet'})).toContainText('1/1 nailed it')
  await cards.filter({hasText:'Rivet'}).click()
  await control('Review replies').click()
  await tunerReply.getByRole('button',{name:'Undo rating'}).click()
  await expect(nailed).toHaveAttribute('aria-pressed','false')
  const replies=blueprints.locator('.wt-replies article')
  for (const text of ['The image loaded.', 'The tap worked.']) {
    const missed=replies.filter({hasText:text}).getByRole('button',{name:'Missed it'})
    await missed.click()
    await expect(missed).toHaveAttribute('aria-pressed','true')
  }
  await control('Blueprint').click()
  await expect(blueprints.getByText('Try “Finish the loop”')).toBeVisible()
  await control('Preview trait').click()
  await expect(blueprints.getByLabel('Role instructions',{exact:true})).toHaveValue(/Before closing a task/)
  await control('Cancel').click()
  await control('Review replies').click()
  for (const text of ['The image loaded.', 'The tap worked.']) {
    const undo=replies.filter({hasText:text}).getByRole('button',{name:'Undo rating'})
    await undo.click()
    await expect(undo).toHaveCount(0)
  }
  await control('Blueprint').click()
  await control('Test DMs').click()
  const role=blueprints.getByLabel('Role instructions',{exact:true})
  const original=await role.inputValue()
  assert.equal(original,'Desktop engineer')
  await blueprints.getByText('Add a working trait').click()
  await blueprints.getByRole('button',{name:'Creative',exact:true}).click()
  await expect(blueprints.getByRole('button',{name:/Analogy/})).toBeVisible()
  await blueprints.getByRole('button',{name:'Voice',exact:true}).click()
  await blueprints.getByRole('button',{name:/Personal DM.*answer my question first/}).click()
  const updated=await role.inputValue()
  assert.notEqual(updated,original)
  const preview=blueprints.getByRole('region',{name:'DM preview'})
  await preview.getByRole('button',{name:'Recent DMs'}).click()
  await expect(preview).toContainText('Did tapping work?')
  assert.equal(previews.length,0)
  await preview.getByRole('button',{name:'Replay last 10'}).click()
  await expect(preview.getByRole('status')).toHaveText('10 tested',{timeout:30000})
  assert.deepEqual(previews,Array(10).fill(['saved','draft']).flat())
  await preview.getByRole('button',{name:'Message 2',exact:true}).click()
  await expect(preview).toContainText('Check the caption on a sent PNG.')
  await expect(preview).toContainText('I would start by checking the caption.')
  await expect(preview).toContainText('Test the caption first.')
  await capture('preview')
  await role.fill(original)
  await expect(preview).not.toContainText('Test the caption first.')
  await role.fill(updated)
  const reason='Lead with the result on desktop checks'
  await blueprints.getByPlaceholder('For example, fewer repeat questions on release checks').fill(reason)
  await control('Review changes').click()
  await expect(blueprints.getByText('Before',{exact:true})).toBeVisible()
  await capture('edit')
  await control('Save and monitor').click()
  await expect(blueprints.getByRole('heading',{name:reason})).toBeVisible()
  const storedRole=()=>{
    const db=new DatabaseSync(join(base,id,'state.sqlite'),{readOnly:true})
    try {return db.prepare('select role from agents where id=?').get(member)?.role}
    finally {db.close()}
  }
  assert.equal(storedRole(),updated)
  await control('Better').click()
  await expect(control('Better')).toHaveAttribute('aria-pressed','true')
  await control('Add a note').click()
  await blueprints.getByLabel('Change feedback note').fill('The answer came first.')
  await control('Save note').click()
  await expect(blueprints.getByText('The answer came first.')).toBeVisible()
  const review=async()=> (await cmd('workshopBlueprint',{pack:info.id,source:id,member})).history[0].review
  assert.equal((await review()).note,'The answer came first.')
  await capture('history')
  await control('Same').click()
  await expect(control('Same')).toHaveAttribute('aria-pressed','true')
  assert.equal((await review()).value,'same')
  await control('Clear change rating').click()
  await expect(control('Same')).toHaveAttribute('aria-pressed','false')
  assert.equal(await review(),null)
  await blueprints.getByText('See exact changes').click()
  await control('Review restoring previous values').click()
  await control('Save and monitor').click()
  await expect(blueprints.getByRole('heading',{name:/Restore values from before/})).toBeVisible()
  assert.equal(storedRole(),original)
  await expect(blueprints.getByText('See exact changes')).toHaveCount(2)
  await control('Fit a new wolf').click()
  const room=page.getByRole('region',{name:'Wolf fitting room'})
  const brief=room.getByLabel('Describe the job')
  const target=room.getByLabel('Pack to fit')
  await target.selectOption({label:'Desktop team'})
  await brief.fill('Reproduce bugs and test fixes')
  await expect(room.getByRole('heading',{name:'Thimble'})).toBeVisible()
  await target.selectOption({label:'Second team'})
  await expect(brief).toHaveValue('')
  await target.selectOption({label:'Desktop team'})
  await brief.fill('Write release notes and documentation')
  await expect(room.getByRole('heading',{name:'Fable'})).toBeVisible()
  await room.getByRole('button',{name:'Direct',exact:true}).click()
  await expect(room.getByText('Snip, snip. There goes the preamble.')).toBeVisible()
  await room.getByRole('button',{name:'Show more wolves'}).click()
  await expect(room.getByRole('heading',{name:'Fable'})).toHaveCount(0)
  await brief.fill('Write release notes and documentation!')
  await expect(room.getByLabel('Remove Direct')).toBeVisible()
  await room.getByLabel('Wolf’s name').fill('Rivet')
  await expect(room.getByRole('button',{name:/Review Rivet in Desktop team/})).toBeDisabled()
  await room.getByLabel('Wolf’s name').fill('Folio')
  await expect(room.getByRole('button',{name:'Review Folio in Desktop team'})).toBeEnabled()
  await room.getByRole('button',{name:'Visual',exact:true}).click()
  await expect(room.getByText('A picture pocket! Terribly practical.')).toBeVisible()
  await room.getByRole('heading',{name:'Folio'}).scrollIntoViewIfNeeded()
  if(proof){
    const data=await app.evaluate(async ({BrowserWindow})=>
      (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
    writeFileSync(proof+'-fitting.png',Buffer.from(data,'base64'))
  }
  await room.getByRole('button',{name:'Review Folio in Desktop team'}).click()
  const builder=page.getByRole('form',{name:'Add agent'})
  await builder.getByRole('button',{name:'Edit profile'}).click()
  await expect(builder.getByLabel('Operating instructions')).toHaveValue(/Lead with the answer/)
  const countNew=()=>{
    const db=new DatabaseSync(join(base,id,'state.sqlite'),{readOnly:true})
    try {return db.prepare("select count(*) n from agents where name='Folio'").get()?.n}
    finally {db.close()}
  }
  assert.equal(countNew(),0)
  await builder.getByRole('button',{name:'Add agent',exact:true}).click()
  await expect(blueprints.getByRole('heading',{name:'Folio'})).toBeVisible({timeout:15000})
  assert.equal(countNew(),1)
  console.log('Fitting room switched Packs, ranked different jobs, checked a duplicate and created the reviewed wolf exactly once.')
  await control('Workshop').click()
  await dashboard.getByRole('button',{name:'Deliverables',exact:true}).click()
  const feed = page.getByRole('region',{name:'Workshop deliverables'})
  await feed.getByRole('button',{name:/^Paused/}).click()
  await feed.getByLabel('Filter deliverables by Pack').selectOption({label:'Desktop team'})
  await feed.getByLabel('Search deliverables').fill('handoff')
  await feed.getByRole('group',{name:'Routine feed'}).getByRole('button',{name:/Rivet/}).click()
  const reader = feed.getByRole('region',{name:'Routine report'})
  await expect(reader).toContainText('The fixture arrived.')
  const unverified=feed.getByRole('group',{name:'Run evidence'}).getByRole('button',{name:/Unverified/})
  await unverified.click()
  await expect(unverified).toHaveAttribute('aria-pressed','true')
  await feed.getByRole('group',{name:'Routine feed'}).getByRole('button',{name:/Rivet/}).click()
  await expect(reader).toContainText('No supporting evidence')
  await expect(reader).toContainText('no linked source read')
  await reader.getByRole('button',{name:'Load earlier runs'}).click()
  // Wait for the second batch before choosing the last row. Run 2 is
  // temporarily last while the older page is still loading.
  await expect(reader.locator('details')).toHaveCount(history.length)
  const oldest=reader.locator('details').last()
  await oldest.locator('summary').click()
  await expect(oldest.getByText('Previous delivery 1',{exact:true})).toBeVisible()
  const ratings=feed.getByRole('region',{name:'Owner ratings'})
  await oldest.getByRole('button',{name:'Useful'}).click()
  await oldest.getByRole('button',{name:'Caught a problem'}).click()
  await expect(ratings).toContainText('Caught a problem')
  await ratings.locator('summary').click()
  await expect(ratings.getByRole('button',{name:/Caught a problem/})).toBeVisible()
  const historyDb=new DatabaseSync(join(base,id,'state.sqlite'))
  try {historyDb.prepare('insert into hidden_messages(event) values(?)').run(history[0])}
  finally {historyDb.close()}
  await page.evaluate(()=>{window.dispatchEvent(new Event('blur'));window.dispatchEvent(new Event('focus'))})
  await expect(oldest).toContainText('Source unavailable')
  await expect(oldest).not.toContainText('Previous delivery 1')
  await expect(reader).toContainText('The fixture arrived.')
  await expect(feed).not.toContainText('Keep private details')
  await expect(ratings).toContainText('No ratings yet')
  await expect(feed).not.toContainText('Caught a problem')
  if(await ratings.locator('details[open]').count()) await ratings.locator('summary').click()
  const grade=reader.getByRole('group',{name:'Rate report from run 11'})
  await grade.getByRole('button',{name:'Useful'}).click()
  await grade.getByRole('button',{name:'Saved time'}).click()
  await expect(grade.getByRole('button',{name:'Saved time'})).toHaveAttribute('aria-pressed','true')
  await expect(ratings).toContainText('1 useful')
  await feed.getByRole('button',{name:'Refresh deliverables'}).click()
  await expect(grade.getByRole('button',{name:'Saved time'})).toHaveAttribute('aria-pressed','true')
  await grade.getByRole('button',{name:'Missed'}).click()
  await grade.getByRole('button',{name:'Missing evidence'}).click()
  await expect(reader.getByRole('button',{name:/Ask for .*Show evidence/})).toBeVisible()
  await expect(reader.getByRole('button',{name:'Show evidence',exact:true})).toHaveAttribute('aria-pressed','false')
  await expect(ratings).toContainText('1 missed')
  const earlierRun = reader.locator('details').first()
  await earlierRun.locator('summary').click()
  await earlierRun.getByRole('button',{name:'Useful'}).click()
  await expect(ratings).toContainText('1 useful')
  await ratings.locator('summary').click()
  await ratings.getByRole('button',{name:'Show misses only'}).click()
  await expect(ratings.getByRole('button',{name:/Run 10/})).toHaveCount(0)
  await ratings.getByRole('button',{name:'Show all ratings'}).click()
  await ratings.getByRole('button',{name:/Run 10/}).click()
  await expect(reader).toContainText('Previous delivery 10')
  await expect(reader).not.toContainText('The fixture arrived.')
  await reader.getByRole('group',{name:'Rate report from run 10'}).getByRole('button',{name:'Undo'}).click()
  await expect(ratings).toContainText('0 useful')
  await reader.getByRole('button',{name:'Back to latest report'}).click()
  await grade.getByRole('button',{name:'Undo'}).click()
  await expect(ratings).toContainText('No ratings yet')
  await ratings.getByRole('button',{name:/Next unrated/}).click()
  await expect(reader).toContainText('The fixture arrived.')
  console.log('Report ratings persisted, stayed separate from next-run preferences and opened the exact earlier run before undo.')
  await reader.getByRole('button',{name:'Show evidence'}).click()
  await expect(reader.getByRole('status')).toContainText('Saved')
  await feed.getByRole('button',{name:'Refresh deliverables'}).click()
  await expect(reader.getByRole('button',{name:'Show evidence'})).toHaveAttribute('aria-pressed','true')
  await expect.poll(async()=> (await cmd('workshopDeliverables',{pack:info.id,source:id,routine:scheduled.id})).items[0].review?.focus).toBe('proof')
  await expect(reader).toContainText('No supporting evidence')
  await reader.getByRole('button',{name:'Show evidence'}).click()
  await expect.poll(async()=> (await cmd('workshopDeliverables',{pack:info.id,source:id,routine:scheduled.id})).items[0].review).toBeNull()
  await feed.getByRole('button',{name:'Workshop',exact:true}).click()
  console.log('Deliverables opened the correct report and saved feedback to its source Pack.')
  const routines = dashboard.getByRole('region',{name:'Routines',exact:true})
  await routines.getByLabel('Filter routines by Pack').selectOption({label:'Desktop team'})
  await routines.getByLabel('Filter routines by wolf').selectOption({label:'Rivet'})
  await expect(routines.locator('summary').filter({hasText:'Report only changes.'})).toContainText('1 brief')
  await expect(routines.locator('dl div').filter({hasText:'Reported'}).locator('dd')).toHaveText('1')
  await routines.getByRole('button',{name:'Show gaps (1)'}).click()
  await expect(routines.locator('summary')).toHaveCount(1)
  await expect(routines.locator('summary')).toContainText('Run overdue')
  await routines.getByRole('button',{name:'Clear gaps filter'}).click()
  await routines.locator('summary').filter({hasText:'Check handoff delivery.'}).click()
  await expect(routines.locator('details[open]').getByText('No runs recorded in the last 7 days.')).toBeVisible()
  await dashboard.getByRole('button',{name:'14 days'}).click()
  await expect(routines.locator('details[open]').getByText(/1 of 1 run completed.*1 with a reply/)).toBeVisible()
  await expect(routines).not.toContainText('Keep private details')
  await dashboard.getByRole('button',{name:'7 days'}).click()
  const decisions=dashboard.getByRole('region',{name:'Needs you'})
  await decisions.getByText('Inspect caption',{exact:true}).click()
  await expect(decisions.getByRole('heading',{name:'inspect-caption'})).toBeVisible()
  await decisions.getByText('Source evidence',{exact:true}).click()
  await expect(decisions.getByText('The image loaded. The caption was obscured.')).toBeVisible()
  const changes = decisions.getByRole('button',{name:'Request changes'})
  await expect(changes).toBeDisabled()
  await decisions.getByLabel('Revision notes').fill('Show the corrected layout.')
  await expect(changes).toBeEnabled()
  await decisions.getByLabel('Revision notes').fill('')
  await decisions.getByRole('button',{name:'Approve skill'}).click()
  await expect(decisions.getByText('Inspect caption',{exact:true})).toHaveCount(0)
  await dashboard.getByRole('button',{name:'Improvements',exact:true}).click()
  await expect(page.getByRole('complementary',{name:'Improvements'})).toBeVisible()
  await expect(button('Approve skill')).toHaveCount(0)
  const scout = page.getByText('Skill scout', {exact:true})
  await scout.click()
  await expect(page.getByRole('checkbox',{name:'Scout daily while Wolfpack is open'})).toBeVisible()
  await expect(button('Scout now')).toBeVisible()
  const updates = page.getByRole('region', { name: 'Workshop updates' })
  await updates.getByText('Trace a receipt',{exact:true}).click()
  await updates.getByRole('button',{name:'See it in action'}).click()
  await expect(updates.getByRole('region',{name:'Skill example'}).getByText('Two attempts produced one destination receipt.',{exact:true})).toBeVisible()
  await updates.getByRole('searchbox').fill('12988')
  await expect(updates.getByText('PR #12988 · Verified repair')).not.toBeVisible()
  await updates.locator('summary').first().click()
  await expect(updates.getByText('PR #12988 · Verified repair')).toBeVisible()
  await updates.getByRole('button', { name: 'Mark read', exact: true }).first().click()
  await updates.getByRole('combobox').selectOption('read')
  const readUpdate=updates.locator('details').first()
  await expect(readUpdate).toBeVisible()
  if (await readUpdate.getAttribute('open')===null) await readUpdate.locator('summary').click()
  await updates.getByRole('button', { name: 'Mark unread', exact: true }).first().click()
  const catalog = () => cmd('agentSkills', { pack: id, member })
  assert.ok(
    (await catalog()).some(
      (k: { name: string }) => k.name === 'inspect-caption',
    ),
  )
  await button('Skills').click()
  const card = page
    .locator('.improvements article')
    .filter({ hasText: 'Inspect caption' })
  await card.locator('summary').first().click()
  await card.getByRole('button', { name: 'Disable skill' }).click()
  await expect(card.getByText(/disabled/)).toBeVisible()
  assert.ok(
    !(await catalog()).some(
      (k: { name: string }) => k.name === 'inspect-caption',
    ),
  )
  await button('Activity').click()
  await expect(
    page.getByRole('heading', { name: 'approved', exact: true }),
  ).toBeVisible()
  await cmd('workshopAutonomy', {...owner,source:id,enabled:true})
  await page.getByText('Live Pack activity',{exact:true}).click()
  await expect(page.getByText(/Desktop team · through event/)).toBeVisible()
  const state = await cmd('workshopState', owner)
  assert.equal(state.reviews.length, 1)
  console.log(
    'Workshop creation, tuner filtering, reply ratings, trait preview, edit reviews, Blueprint trait save and restore, scoped consent, review tools, restart, proposal approval, Pack discovery, disabling and activity passed.',
  )
} finally {
  provider.close()
  await app.close().catch(() => {})
  rmSync(dir, { recursive: true, force: true })
}
