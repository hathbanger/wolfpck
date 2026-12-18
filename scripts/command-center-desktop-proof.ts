import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { commandCenterPack } from '../runtime/command-center-id.ts'
import { setupCommandCenter } from '../runtime/command-center.ts'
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
  pack.run("insert into routines values(?,?,'09:00','UTC',127,0,0,1)",routine,member)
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
setupCommandCenter(join(profile,'packs'),packs)
for (const pack of packs) pack.db.close()
const modelHome = process.env.WOLFPACK_CODEX_ACCOUNT_HOME
const useModel = !!modelHome || process.env.WOLFPACK_PROOF_MODEL==='1'
const app = await _electron.launch({
  args:[resolve('.')],
  env:{
    HOME:process.env.HOME!,PATH:process.env.PATH!,WOLFPACK_PROFILE:profile,
    WOLFPACK_NODE:process.execPath,WOLFPACK_TEST_WINDOW:'hidden',
    CODEX_HOME:modelHome ?? join(profile,'no-account'),
    WOLFPACK_OLLAMA_URL:useModel ? process.env.WOLFPACK_OLLAMA_URL ?? '' : 'http://127.0.0.1:1',
  },
})
try {
  const page = await app.firstWindow()
  const button = (name:string)=>page.getByRole('button',{name,exact:true})
  const center = page.getByRole('region',{name:'Command Center',exact:true})
  const packsRail = page.getByRole('navigation', {name:'Packs',exact:true})
  await expect(button('Command Center')).toHaveCount(1)
  await expect(packsRail.getByRole('button', {name:'Command Center',exact:true})).toHaveAttribute('aria-current','page')
  await expect(center).toBeVisible()
  await expect(center.getByText('Loading Command Center…', { exact: true })).toBeHidden({ timeout: 25_000 })
  const active = center.getByRole('region',{name:'Active work'})
  const release = active.getByRole('button',{name:/Acme CLI · Relay Queued/})
  await expect(release.getByText('Can you check that the installer digest matches the registry?')).toBeVisible()
  const packTiles = center.getByRole('region',{name:'Packs'})
  const packTile = packTiles.getByRole('button',{name:'Acme CLI',exact:true})
  await expect(packTile.locator('img')).toHaveAttribute('src','./game-icons/-gi-rocket.svg')
  await expect.poll(()=>packTile.locator('img').evaluate((image: HTMLImageElement)=>image.naturalWidth)).toBeGreaterThan(0)
  await expect(center.getByRole('heading',{name:/Upcoming routines|Latest outcomes/})).toHaveCount(0)
  await center.getByRole('button',{name:/Clear the deck.*2 need you/}).click()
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
  await center.getByRole('button',{name:/Clear the deck.*1 need you/}).click()
  await deck.getByRole('button',{name:'Resume',exact:true}).click()
  await expect(deck.getByText('You’re caught up.')).toBeVisible()
  await deck.getByRole('button',{name:'Close',exact:true}).last().click()
  await expect(center.getByText(/Raw release report|Raw backlog report|example.com|This answer belongs in the conversation/)).toHaveCount(0)
  if (useModel) {
    await expect(release.locator('strong')).not.toHaveText('Can you check that the installer digest matches the registry?', {timeout:95_000})
    const summary = await release.locator('strong').innerText()
    expect(summary.length).toBeLessThanOrEqual(100)
    expect(summary.split(' ').length).toBeLessThanOrEqual(14)
    console.log('Live model summary:',summary)
  }
  if (process.env.WOLFPACK_PROOF_SCREENSHOT) await page.screenshot({path:process.env.WOLFPACK_PROOF_SCREENSHOT,animations:'disabled'})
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
