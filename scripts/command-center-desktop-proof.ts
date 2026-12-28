import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import {seedCloudUsage} from '../tests/fixtures/cloud-usage.ts'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { commandCenterDeck } from '../runtime/command-center-home.ts'
import { dailyHowlView } from '../runtime/daily-howl.ts'
import { commandCenterPack } from '../runtime/command-center-id.ts'
import { writeCostFile } from '../runtime/cost-ledger.ts'
import { writePrices } from '../runtime/model-prices.ts'
import { recordModelUsage } from '../runtime/model-usage.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { registeredModelEvaluator, recordModelEvaluation } from '../runtime/workshop/model-evaluations.ts'
import { installModelAdvisor } from '../runtime/workshop/model-advisor.ts'
import { publishNativeLiveMessage } from '../runtime/live-messages.ts'
import { briefRenderings, workBriefSource } from '../runtime/work-brief.ts'
import { chiefMessage, setupCommandCenter } from '../runtime/command-center.ts'
import { sentryRoutine, githubRoutine } from '../runtime/routine-kinds.ts'

const profile = mkdtempSync(join(tmpdir(),'wolfpack-command-center-desktop-'))
const now = Date.now()
function seed(name: string, agent: string, routine: string, at: number, summary: string, icon: string) {
  const pack = new Pack(join(profile,'packs'),randomUUID(),name)
  pack.run('update pack set paused=1,icon=?',icon)
  const thread = pack.agent(agent,'Check operational outcomes','R',{provider:'ollama',model:'fixture'})
  const member = pack.one('select owner from threads where id=?',thread).owner
  const task = pack.message(thread,'Run the scheduled check.')
  pack.event(thread,task,member,'text',{text:summary})
  pack.run("update tasks set state='completed' where id=?",task)
  pack.run("insert into routines(id,member,clock,zone,weekdays,enabled,next_at,revision) values(?,?,'09:00','UTC',127,0,0,1)",routine,member)
  pack.run("insert into routine_runs(task,routine,occurrence,scheduled,revision,outcome,summary,finished) values(?,?,?,?,1,'attention',?,?)",task,routine,task,at,summary,at)
  const ordinary = pack.message(thread,'What did you do today?')
  pack.event(thread,ordinary,member,'text',{text:'This answer belongs in the conversation.'})
  pack.run("update tasks set state='completed' where id=?",ordinary)
  return {pack,thread}
}
const target = seed('Acme CLI','Porter',sentryRoutine,now,'**Raw release report.** [Approval](https://example.com/approval) is missing.','GiRocket')
const work = seed('Widgets','Nova',githubRoutine,now-120_000,'**Raw backlog report.** Three issues await review.','GiCircleForest')
const needsReview = work.pack.message(work.thread,'Review the interrupted merchant check.')
work.pack.run("update tasks set state='interrupted' where id=?",needsReview)
work.pack.run('update events set at=? where task=?',now-60_000,needsReview)
const pending = target.pack.message(target.thread,'Confirm the rollout date.')
target.pack.run("update tasks set state='waiting_for_input' where id=?",pending)
target.pack.run("insert into cards(id,task,kind,scope,state) values(?,?,'input',?,'pending')",randomUUID(),pending,
  JSON.stringify({question:'Should the rollout start on Thursday?'}))
const releaseThread = target.pack.agent('Relay','Checks release artifacts','R',{provider:'ollama',model:'fixture'})
const queued = target.pack.message(releaseThread,'Can you check that the installer digest matches the registry?')
const packs = new Set([target.pack,work.pack])
const command = setupCommandCenter(join(profile,'packs'),packs)
dailyHowlView(command,[target.pack,work.pack],(await commandCenterDeck([target.pack,work.pack])).items,[])
const news = (pack: {id:string}, packName: string, headline: string, story: string, next: string[], numbers: number[]) => ({
  id:randomUUID().slice(0,20),headline,story,next,
  facts:numbers.map(number=>({id:`merged:acme/app#${number}`,kind:'merged',pack:pack.id,packName,at:now,text:headline,url:`https://github.com/acme/app/pull/${number}`,label:'#'+number})),
})
command.run('insert into howl_editions(id,at,basis,body) values(?,?,?,?)',randomUUID(),now,'proof',JSON.stringify({
  lead:news(target.pack,'Acme CLI','Acme’s approved work is merged and waiting to ship','Porter reports that every change you approved is merged, and the main copy passed its tests at the last check. Automatic releases still need your go-ahead.',['finish','explain'],[28,29,31,32,38,39,40]),
  stories:[
    news(target.pack,'Acme CLI','Setup now fits on one screen','Merged work adds a copy button for code and easier pairing code entry.',['check'],[41]),
    news(work.pack,'Widgets','People now see what to do next','Joining a room or creating an invite shows the next command.',['check'],[44]),
  ],
  trouble:[news(work.pack,'Widgets','The daily experience checks still can’t run','Three testers stopped at the same setup step, so no fix has been confirmed for users.',['fix'],[45])],
  words:{},
}))
const chief = command.one('select thread from chief_identity where id=1').thread
command.run("insert into howl_actions(id,kind,label,title,pack,thread,task,created,state,result,finished) values(?,'story','Finish it','Ship the new icon',?,?,?,?,'done','The new icon is live on the website and in the app. Porter checked both.',?)",
  randomUUID(),commandCenterPack,chief,randomUUID(),now,now)
for (const [title,result] of [['Publish the notes','Not done: an old attempt failed.'],['Publish the notes','Not done: GitHub refused the change.'],['Fix the preview','Not done: [the preview](https://github.com/acme/app/pull/45) stops between commands.']])
  command.run("insert into howl_actions(id,kind,label,title,pack,thread,task,created,state,result,finished,notified) values(?,'story','Get it fixed',?,?,?,?,?,'stuck',?,?,'stuck')",
    randomUUID(),title,commandCenterPack,chief,randomUUID(),now-60_000,result,now-60_000)
const quietSince = now-40*60_000
const quietThread = target.pack.agent('Tess','Checks installers','T',{provider:'ollama',model:'fixture'})
const quietJob = target.pack.message(quietThread,'Check the digest')
const quietKey = randomUUID()
command.tx(()=>chiefMessage(command,chief,quietKey,'Check the installer digest',{ownerComposer:true}))
const quietLead = command.one('select result from commands where id=?',quietKey).result
command.run("update tasks set state='completed' where id=?",quietLead)
command.run('update events set at=? where task=?',quietSince,quietLead)
target.pack.run('update events set at=? where task=?',quietSince,quietJob)
command.run('insert into chief_assignments(id,lead,pack,member,thread,request,criteria,created) values(?,?,?,?,?,?,?,?)',
  target.pack.one('select root from tasks where id=?',quietJob).root,quietLead,target.pack.id,
  target.pack.one('select owner from threads where id=?',quietThread).owner,quietThread,'Check the digest','It matches',quietSince)
command.run("insert into howl_actions(id,kind,label,title,pack,thread,task,created) values(?,'story','Double-check it','Check the installer digest',?,?,?,?)",
  randomUUID(),commandCenterPack,chief,quietLead,quietSince)
const workshop=createWorkshop(join(profile,'packs'),packs,developmentCheckout)
workshop.run('update pack set paused=1')
installReviews(workshop)
const meter=installModelAdvisor(workshop)!
const source={type:'receipt',reference:'PRIVATE_COST_PROOF_RECEIPT',checkedAt:now} as const
writeCostFile(profile,{entries:[{id:'plan',vendor:'Fixture AI',label:'Monthly plan',kind:'recurring',scope:'shared',category:'subscription',amount:200,currency:'USD',cadence:'monthly',startsAt:now-86_400_000,source},{id:'purchased',vendor:'Fixture AI',label:'Prepaid credits',kind:'cash',scope:'shared',category:'prepaid',amount:50,currency:'USD',paidAt:now-1000,receiptId:'fixture-payment',source}]})
writePrices(profile,{prices:{'codex-account':{'gpt-6.2-sol':{input:2,cached:.1,output:10}}}})
recordModelUsage(target.pack,{member:target.pack.one('select owner from threads where id=?',target.thread).owner,surface:'task',provider:'codex-account',model:'gpt-6.2-sol',outcome:'ok',ms:200,tokens:{input:1_000_000,cached:0,output:100_000,reasoning:0,total:1_100_000}})
const brief=briefRenderings({stream:'meter-model-advice',title:'Model recommendations',changes:[{key:'test-haiku',change:'Trial Haiku for intake',impact:'Require identical matched acceptance cases.'}]},'Meter')
publishNativeLiveMessage(workshop,workBriefSource(workshop.id,meter.member,meter.thread,'meter-model-advice'),meter.thread,meter.member,'Brief',brief.body)
const gauge=registeredModelEvaluator(workshop)!
const evaluationTask=workshop.message(gauge.thread,'Compare the matching intake cases.')
const evaluationSegment=randomUUID()
workshop.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',evaluationSegment,gauge.thread,evaluationTask,'{}')
recordModelEvaluation(workshop,evaluationTask,{key:'haiku-intake',subject:'Intake comparison',cases:3,baseline:{provider:'codex-account',model:'gpt-6.2-sol',attempted:3,accepted:3,referenceUsd:0.23,referencePricedCases:3},candidate:{provider:'claude-code',model:'claude-haiku-5-5',attempted:3,accepted:2,referenceUsd:0.00318,referencePricedCases:3},acceptance:'Preserve uncertain facts.',finding:'One case did not preserve uncertainty.'},undefined,evaluationSegment)
workshop.event(gauge.thread,evaluationTask,gauge.member,'text',{text:'Matched intake evidence: one candidate failure.',segment:evaluationSegment})
workshop.run("update tasks set state='completed' where id=?",evaluationTask)

await seedCloudUsage(profile,target.pack.id,{
  month:new Date(now).toISOString().slice(0,7),updated:now,rows:[
    {scope:'organization',providerUsd:0.14,checked:now,machines:1,seconds:100,estimateUsd:0.0102,pending:0},
    {scope:'trial',providerUsd:null,checked:null,machines:1,seconds:106,estimateUsd:0.0108,pending:1},
  ],
})
for (const pack of packs) pack.db.close()
const modelHome = process.env.WOLFPACK_CODEX_ACCOUNT_HOME
const useModel = !!modelHome || process.env.WOLFPACK_PROOF_MODEL==='1'
const app = await _electron.launch({
  args:[resolve('.')],
  env:{
    HOME:process.env.HOME!,PATH:process.env.PATH!,WOLFPACK_PROFILE:profile,
    WOLFPACK_NODE:process.execPath,WOLFPACK_TEST_WINDOW:'hidden',WOLFPACK_TEST_NOTIFICATIONS:'1',
    CODEX_HOME:modelHome ?? join(profile,'no-account'),
    WOLFPACK_OLLAMA_URL:useModel ? process.env.WOLFPACK_OLLAMA_URL ?? '' : 'http://127.0.0.1:1',
  },
})
try {
  const page = await app.firstWindow()
  await page.emulateMedia({reducedMotion:'reduce'})
  await app.evaluate(({Notification})=>{
    const howls: Electron.Notification[] = []
    Object.assign(globalThis,{howls})
    Notification.prototype.show = function () { if (this.groupId.endsWith('/daily-howl')) howls.push(this) }
  })
  const button = (name:string)=>page.getByRole('button',{name,exact:true})
  const center = page.getByRole('region',{name:'Command Center',exact:true})
  const packsRail = page.getByRole('navigation', {name:'Packs',exact:true})
  await expect(button('Command Center')).toHaveCount(1)
  await expect(packsRail.getByRole('button', {name:'Command Center',exact:true})).toHaveAttribute('aria-current','page')
  await expect(center).toBeVisible()
  await expect(center.getByText('Loading Command Center…', { exact: true })).toBeHidden({ timeout: 25_000 })
  const currentRailItems = packsRail.locator('[aria-current]')
  const packSidebar = page.getByRole('complementary', { name: 'Pack sidebar' })
  const choosePack = (name: string) => packsRail.getByRole('button', { name, exact: true })
  const checkSelected = async (label: string) => {
    await expect(currentRailItems).toHaveCount(1)
    await expect(currentRailItems).toHaveAttribute('aria-label', label)
  }
  const captureNavigation = async (stage: string) => {
    const directory = process.env.WOLFPACK_NAVIGATION_SCREENSHOTS
    if (directory) await page.screenshot({path:join(directory, stage+'.png'),animations:'disabled'})
  }
  await choosePack('Acme CLI').click()
  await packSidebar.getByRole('button', {name:'Chat with Porter',exact:true}).click()
  const draft = page.getByPlaceholder('Message Porter…')
  await draft.fill('Unsaved Pack A draft')
  await expect(packSidebar).toBeVisible()
  await checkSelected('Acme CLI')
  await captureNavigation('01-pack-a')

  await choosePack('Command Center').click()
  await expect(center).toBeVisible()
  await expect(center.getByText('Loading Command Center…', { exact: true })).toBeHidden({ timeout: 25_000 })
  await expect(center.getByRole('region', {name:'Packs',exact:true})).toBeVisible()
  await checkSelected('Command Center')
  await expect(packSidebar).toHaveCount(0)
  for (const action of ['Pack menu', 'Workspace tools', 'Chat with Porter', 'Project library'])
    await expect(button(action)).toHaveCount(0)
  const [railBox, mainBox] = await Promise.all([packsRail.boundingBox(), page.getByRole('main').boundingBox()])
  if (!railBox || !mainBox) throw Error('Primary navigation and Command Center must both occupy the window')
  expect(Math.abs(mainBox.x - (railBox.x + railBox.width))).toBeLessThan(2)
  await captureNavigation('02-command-center')

  await choosePack('Widgets').click()
  await expect(packSidebar).toBeVisible()
  await expect(packSidebar.getByRole('button', {name:'Chat with Nova',exact:true})).toBeVisible()
  await expect(button('Chat with Porter')).toHaveCount(0)
  await expect(center).toHaveCount(0)
  await checkSelected('Widgets')
  await captureNavigation('03-pack-b')

  await choosePack('Acme CLI').click()
  await expect(draft).toHaveValue('Unsaved Pack A draft')
  await choosePack('Command Center').click()
  console.log('Pack A → Command Center → Pack B: one selected destination, no reserved middle column, Pack B actions restored, and Pack A draft preserved')

  const costs=center.getByRole('region',{name:'Cost & efficiency'})
  const openCosts = async () => {
    await center.getByRole('button',{name:'Money',exact:true}).click()
    await center.getByText('All the numbers',{exact:true}).click()
  }
  await center.getByRole('button',{name:'Money',exact:true}).click()
  await expect(center.getByRole('heading',{name:/^Your Packs cost about \$\d/})).toBeVisible()
  await center.getByText('All the numbers',{exact:true}).click()
  await expect(costs.getByText('Fly · Wolfpack org',{exact:true})).toBeVisible()
  await expect(costs.getByText('$0.0210',{exact:true})).toBeVisible()
  await expect(costs.getByText('2 Machines · 206 seconds',{exact:true})).toBeVisible()
  await expect(costs.getByText('$200.00',{exact:false}).first()).toBeVisible()
  await expect(costs.getByText('$250.00',{exact:true})).toBeVisible()
  await expect(costs.getByText('$3.00',{exact:true}).first()).toBeVisible()
  await expect(costs.getByText('Trial Haiku for intake',{exact:true})).toBeVisible()
  await expect(costs.getByText('Intake comparison · Acceptance failed',{exact:true})).toBeVisible()
  await expect(costs.getByText('Cash savings unverified',{exact:true})).toBeVisible()
  await costs.getByRole('button',{name:'Open Gauge’s evidence'}).click()
  await expect(page.locator('.transcript').getByText('Matched intake evidence: one candidate failure.')).toBeVisible()
  await button('Command Center').click()
  await openCosts()
  await costs.getByRole('button',{name:'Show cost details'}).click()
  await expect(costs.getByText('Fixture AI',{exact:false})).toBeVisible()
  await expect(costs.getByText(/PRIVATE_COST_PROOF_RECEIPT/)).toHaveCount(0)
  await costs.getByRole('button',{name:'Hide cost details'}).click()
  await costs.getByRole('button',{name:'Open Meter’s latest brief'}).click()
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack',workshop.id)
  await expect(page.locator('.transcript').getByText('Trial Haiku for intake',{exact:true})).toBeVisible()
  await button('Command Center').click()
  await openCosts()
  await costs.getByRole('button',{name:'Chat with Meter'}).click()
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack',workshop.id)
  await expect(page.getByPlaceholder('Message Meter…')).toBeVisible()
  await button('Command Center').click()
  console.log('Command Center cost summary, reference usage, actual private-ledger entries, Meter brief and destination verified')
  const active = center.getByRole('region',{name:'Active jobs'})
  const release = active.getByRole('button',{name:/^Relay .*Acme CLI, waiting$/})
  await expect(release).toContainText('Can you check that the installer digest matches the registry?')
  await expect(center.getByRole('heading',{name:'Acme’s approved work is merged and waiting to ship'})).toBeVisible()
  await expect(center.getByRole('heading',{name:'1 thing needs you'})).toBeVisible()
  const following = center.getByRole('region',{name:'What you asked for'}).getByRole('button')
  await expect(following).toContainText('Done: Ship the new icon')
  const shot = process.env.WOLFPACK_PROOF_SCREENSHOT
  if (shot) for (const [name,width,height,scheme,open] of [['front',1360,1000,'light',''],['dark',1360,1000,'dark',''],['narrow',720,1000,'light',''],['tracker',1360,1000,'dark','Tracker'],['tracker-narrow',720,1000,'light','Tracker'],['money',1360,900,'light','Money'],['back',1360,900,'light','Back issues']] as const) {
    await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(size[0],size[1]),[width,height] as const)
    await page.emulateMedia({reducedMotion:'reduce',colorScheme:scheme})
    await center.getByRole('button',{name:open || 'Front page',exact:true}).click()
    await page.waitForTimeout(500)
    await page.screenshot({path:shot.replace(/\.png$/,`-${name}.png`),animations:'disabled'})
    expect(await center.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1)
  }
  await page.emulateMedia({reducedMotion:'reduce',colorScheme:'light'})
  await center.getByRole('button',{name:'Front page',exact:true}).click()
  await center.getByRole('button',{name:'Back issues',exact:true}).click()
  await center.getByRole('searchbox',{name:'Search every article'}).fill('experience checks')
  await expect(center.getByRole('region',{name:'Back issues'}).getByRole('article')).toHaveCount(1)
  await center.getByRole('button',{name:'Front page',exact:true}).click()
  const askBox = center.getByRole('textbox',{name:'Ask or tell your Packs anything'})
  const oneLine = (await askBox.boundingBox())!.height
  await askBox.fill('Look at every release from this month and tell me which ones people noticed. '.repeat(4))
  assert((await askBox.boundingBox())!.height > oneLine * 1.8, 'the box grows so the whole message is readable')
  await askBox.fill('First line')
  await askBox.press('Shift+Enter')
  assert.equal(await askBox.inputValue(),'First line\n')
  await center.getByRole('textbox',{name:'Ask or tell your Packs anything'}).fill('Which release is next?')
  await askBox.press('Enter')
  await expect(following).toContainText('Which release is next?')
  await center.getByRole('button',{name:'Finish it',exact:true}).click()
  await expect(following).toContainText('Acme’s approved work is merged and waiting to ship')
  await following.click()
  const tracker = center.getByRole('region',{name:'Tracker'})
  await expect(tracker.getByRole('region',{name:'On it'}).getByRole('heading',{name:'Which release is next?'})).toBeVisible()
  const quiet = tracker.getByRole('region',{name:'On it'}).getByRole('listitem').filter({hasText:'Check the installer digest'})
  await expect(quiet.locator('[aria-current=step]')).toHaveText('Sent')
  await expect(quiet).toContainText('Acme CLI is paused.')
  await expect(quiet).toContainText('Tess hasn’t started yet.')
  const failed = tracker.getByRole('region',{name:'Couldn’t finish'})
  await expect(failed.getByRole('button',{name:'The preview',exact:true})).toBeVisible()
  await failed.getByRole('button',{name:'Clear Publish the notes'}).click()
  await expect(failed.getByRole('listitem')).toHaveCount(1)
  await expect(failed.getByRole('button',{name:'Try again'})).toBeEnabled()
  await failed.getByRole('textbox',{name:'Say how to finish Fix the preview'}).fill('Use the test account')
  await expect(failed.getByRole('button',{name:'Try again'})).toHaveCount(0)
  await failed.getByRole('button',{name:'Send'}).click()
  await expect(failed).toHaveCount(0)
  await expect(tracker.getByRole('region',{name:'On it'}).getByRole('heading',{name:'Fix the preview'})).toBeVisible()
  await center.getByRole('button',{name:'Front page',exact:true}).click()
  await expect(center.getByRole('button',{name:'Sort them all out'})).toBeEnabled()
  const packTiles = center.getByRole('region',{name:'Packs'})
  const packTile = packTiles.getByRole('button',{name:'Acme CLI',exact:true})
  await expect(packTile.locator('img')).toHaveAttribute('src','./game-icons/-gi-rocket.svg')
  await expect.poll(()=>packTile.locator('img').evaluate((image: HTMLImageElement)=>image.naturalWidth)).toBeGreaterThan(0)
  await expect(center.getByRole('heading',{name:/Upcoming routines|Latest outcomes/})).toHaveCount(0)
  await center.getByRole('button',{name:'Clear the deck',exact:true}).click()
  const deck = page.getByRole('dialog',{name:'Clear the deck'})
  await expect(deck.getByText('Should the rollout start on Thursday?')).toBeVisible()
  await expect(deck.getByText(/Acme CLI · Porter/)).toBeVisible()
  await deck.getByLabel('Should the rollout start on Thursday?').fill('Thursday is approved.')
  await deck.getByRole('button',{name:'Send answer'}).click()
  await expect(deck.getByText('Review the interrupted merchant check.')).toBeVisible()
  await expect(deck.getByText(/Widgets · Nova/)).toBeVisible()
  await deck.getByRole('button',{name:'Drop',exact:true}).click()
  await expect(deck.getByText('You’re caught up.')).toBeVisible()
  await deck.getByRole('button',{name:'Undo drop'}).click()
  await expect(deck.getByText('Review the interrupted merchant check.')).toBeVisible()
  await deck.getByRole('button',{name:'Open chat'}).click()
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack',work.pack.id)
  await expect(page.locator('.transcript').getByText('Review the interrupted merchant check.')).toBeVisible()
  await button('Command Center').click()
  await center.getByRole('button',{name:'Clear the deck',exact:true}).click()
  await deck.getByRole('button',{name:'Resume',exact:true}).click()
  await expect(deck.getByText('You’re caught up.')).toBeVisible()
  await deck.getByRole('button',{name:'Close',exact:true}).last().click()
  await expect(center.getByText(/Raw release report|Raw backlog report|example.com|This answer belongs in the conversation/)).toHaveCount(0)
  const howlTitles = () => app.evaluate(()=>(globalThis as unknown as {howls: Electron.Notification[]}).howls.map(notice=>notice.title))
  await expect.poll(howlTitles,{timeout:40_000}).toContainEqual(expect.stringMatching(/^(Finished|Couldn’t finish): Which release is next\?$/))
  await choosePack('Widgets').click()
  await expect(center).toHaveCount(0)
  await app.evaluate(()=>{ (globalThis as unknown as {howls: Electron.Notification[]}).howls[0].emit('click') })
  await expect(center.getByRole('heading',{name:'The Daily Howl'})).toBeVisible()
  console.log('A finished button sent one Daily Howl notification, and clicking it opened the newspaper')
  await release.click()
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack',target.pack.id)
  await expect(page.locator('.transcript').getByText('Can you check that the installer digest matches the registry?')).toBeVisible()
  await button('Command Center').click()
  await packTile.click()
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack',target.pack.id)
  await button('Command Center').click()
  await button('Chat with Chief').click()
  await expect(page.getByPlaceholder('Message Chief…')).toBeVisible()
  await expect(page.locator('.chief-portrait').first()).toBeVisible()
  const packToggle = page.locator('#pack-toggle')
  const libraryChoice = page.getByRole('dialog',{name:'Choose a Pack for Project library'})
  const runbookChoice = page.getByRole('dialog',{name:'Choose a Pack for Runbooks'})
  await button('Project library').click()
  await expect(libraryChoice.getByRole('button',{name:'Acme CLI',exact:true})).toBeVisible()
  await expect(libraryChoice.getByRole('button',{name:'Widgets',exact:true})).toBeVisible()
  await expect(libraryChoice.getByRole('button',{name:'Command Center',exact:true})).toHaveCount(0)
  await libraryChoice.getByRole('button',{name:'Cancel'}).click()
  await expect(packToggle).toHaveAttribute('data-pack', commandCenterPack)
  await expect(page.getByPlaceholder('Message Chief…')).toBeVisible()
  await button('Runbooks').click()
  await runbookChoice.getByRole('button',{name:'Acme CLI',exact:true}).click()
  await expect(packToggle).toHaveAttribute('data-pack',target.pack.id)
  await expect(page.getByText('Choose a homebase to find its runbooks.')).toBeVisible()
  await button('Return to Chief').click()
  await expect(page.getByPlaceholder('Message Chief…')).toBeVisible()
  await button('Workspace tools').click()
  await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('button',{name:'Project library',exact:true}).click()
  await libraryChoice.getByRole('button',{name:'Widgets',exact:true}).click()
  await expect(packToggle).toHaveAttribute('data-pack',work.pack.id)
  await expect(page.getByRole('heading',{name:'Choose a homebase',exact:true})).toBeVisible()
  await button('Return to Chief').click()
  await expect(page.getByPlaceholder('Message Chief…')).toBeVisible()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  const palette = page.getByRole('dialog',{name:'Command palette'})
  await palette.getByRole('combobox').fill('Ask the Librarian')
  await palette.getByRole('option',{name:/Ask the Librarian/}).click()
  await libraryChoice.getByRole('button',{name:'Acme CLI',exact:true}).click()
  const librarian = page.getByRole('dialog',{name:'Librarian chat'})
  await expect(librarian.getByText('Acme CLI',{exact:true})).toBeVisible()
  await librarian.getByRole('button',{name:'Return to Chief',exact:true}).click()
  await expect(page.getByPlaceholder('Message Chief…')).toBeVisible()
  await expect(packToggle).toHaveAttribute('data-pack',commandCenterPack)
  console.log('Chief project shelves: cancelled in place, opened two exact Packs from rail and Workspace tools, and returned directly from the palette Librarian')
  await button('Command Center').click()
  for (const [info, task, expected] of [[target,pending,'queued'],[work,needsReview,'queued'],[target,queued,'queued']] as const) {
    const stored = new Pack(join(profile,'packs'),info.pack.id)
    try { expect(stored.one('select state from tasks where id=?',task).state).toBe(expected) }
    finally { stored.db.close() }
  }
  console.log('Command Center opened first, answered, dropped, restored and resumed work across two Packs, opened work and Packs from Home, and opened Chief’s chat')
} finally {
  await app.close()
  rmSync(profile,{recursive:true,force:true})
  rmSync(profile+'.codex-work',{recursive:true,force:true})
}
