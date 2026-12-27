import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { accountModels } from '../runtime/codex-account.ts'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { scriptedOllama } from './fixtures/scripted-ollama.ts'

const realReviewer = process.argv.includes('--account')
if (realReviewer) process.env.WOLFPACK_CODEX_ACCOUNT_HOME ??= process.env.CODEX_HOME || join(homedir(), '.codex')
const reviewBinding = realReviewer ? { provider: 'codex-account', model: (await accountModels())[0].id } : undefined

const dir = mkdtempSync(join(tmpdir(), 'wp-memory-desktop-'))
const id = randomUUID()
const base = join(dir, 'packs')
const pack = new Pack(base, id, 'Proof Team')
const binding = { provider: 'ollama', model: 'fixture' } as const
const thread = pack.agent('Rivet', 'Desktop engineer', 'R', binding)
const member = pack.one('select owner from threads where id=?', thread).owner
const task = pack.message(thread, 'For future status reports, always start with SKYLINE and give the verified result.', true)
const source = pack.one("select id from events where task=? and author='owner'",task).id
const response = pack.event(thread,task,member,'text',{text:'I will lead future status reports with SKYLINE.'})
pack.run("update tasks set state='completed' where id=?",task)
pack.run('update events set at=? where id in (?,?)', Date.now()-360_000, source, response)
const workshop = createWorkshop(base, new Set([pack]), developmentCheckout)
installSkillTables(workshop)
installReviews(workshop)
const wId = workshop.id
const sage = workshop.one('select member,thread from workshop_memory_agent')
const savedGuidance = 'Start status reports with SKYLINE and the verified result.'
workshop.run('update threads set binding=? where id=?', JSON.stringify(binding), workshopIdentity(workshop)!.thread)
workshop.run('update threads set binding=? where id=?', JSON.stringify(reviewBinding ?? binding), sage.thread)
workshop.db.close()
pack.db.close()

function requestContext(text: string) {
  try { return JSON.parse(text) }
  catch { return {} }
}
const model = await scriptedOllama(({text}, structured) => {
  const payload = requestContext(text)
  if (Array.isArray(payload.conversations)) return JSON.stringify([{
    source, quote: 'always start with SKYLINE', topic: 'status-reports', guidance: savedGuidance,
  }])
  if (structured && /fresh summary/i.test(payload.request ?? '')) return JSON.stringify({
    action:'reply',text: payload.learnedOwnerPreferences?.some((entry: {guidance:string}) => entry.guidance.includes('SKYLINE'))
      ? 'SKYLINE verified result.' : 'Verified result.',
  })
  return undefined
})

let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
let db: DatabaseSync | undefined
try {
  app = await _electron.launch({args: [resolve('.')],env: {
    HOME: homedir(), PATH:process.env.PATH!, WOLFPACK_NODE:process.execPath,
    WOLFPACK_PROFILE:dir, WOLFPACK_TEST_WINDOW:'hidden', WOLFPACK_OLLAMA_URL:model.url,
  }})
  const page = await app.firstWindow()
  const button = (name:string) => page.getByRole('button',{name,exact:true})
  const packMenu=page.locator('#pack-toggle')
  await expect(packMenu).toHaveAttribute('data-pack', id)
  await button('Workshop').click()
  await expect(packMenu).toHaveAttribute('data-pack',wId)
  await expect(button('Chat with Sage')).toBeVisible()
  await page.getByRole('region',{name:'Workshop',exact:true}).getByRole('button',{name:'Improvements',exact:true}).click()
  const reviews = page.locator('details').filter({has:page.getByText(/^Autonomous reviews/)}).last()
  await reviews.locator('summary').click()
  await reviews.getByRole('checkbox',{name:'Proof Team',exact:true}).check()
  db = new DatabaseSync(join(base,wId,'state.sqlite'),{readOnly:true})
  await expect.poll(() => db!.prepare('select count(*) n from workshop_memory_versions where member=? and dismissed=0').get(member)?.n,
    {timeout:75_000}).toBe(1)
  const memory = page.locator('.improvement-news article').filter({hasText:'Memory updated for Rivet'})
  await expect(memory).toBeVisible({timeout:8000})
  const reviewJobs = db.prepare('select count(*) n from workshop_memory_jobs').get()
  assert.equal(reviewJobs?.n, 1)
  if (!realReviewer)
    assert.equal(model.requests.filter(r => Array.isArray(requestContext(r.text).conversations)).length, 1)
  console.log('PASS the native subscription queued one background Sage job and delivered one Workshop memory receipt')

  async function gotoPack(packId: string) {
    await page.evaluate(id => localStorage.setItem('pack',id),packId)
    await page.reload()
    await expect(packMenu).toHaveAttribute('data-pack',packId)
  }
  await gotoPack(id)
  await button('Chat with Rivet').click()
  let composer = page.getByPlaceholder('Message Rivet…')
  await composer.fill('Give me a fresh summary of status.')
  await composer.press('Enter')
  await expect(page.locator('.transcript').getByText('SKYLINE verified result.',{exact:true})).toBeVisible({timeout:25_000})
  assert.ok(model.requests.some(r => requestContext(r.text).learnedOwnerPreferences?.some((entry: {guidance:string}) => entry.guidance.includes('SKYLINE'))))
  console.log('PASS the saved guidance reached Rivet on the normal conversation path')

  await button('Workshop').click()
  await expect(packMenu).toHaveAttribute('data-pack',wId)
  await page.getByRole('region',{name:'Workshop',exact:true}).getByRole('button',{name:'Improvements',exact:true}).click()
  await expect(memory).toBeVisible()
  await memory.locator('summary').click()
  await memory.getByRole('button',{name:'Undo memory update'}).click()
  await expect(memory.getByText('Update undone')).toBeVisible()
  await gotoPack(id)
  await button('Chat with Rivet').click()
  composer = page.getByPlaceholder('Message Rivet…')
  await composer.fill('Please give me another fresh summary of status.')
  await composer.press('Enter')
  await expect(page.locator('.transcript').getByText('Verified result.',{exact:true})).toBeVisible({timeout:25_000})
  const after = requestContext(model.requests.findLast(r=>requestContext(r.text).request?.includes('another fresh summary'))!.text)
  assert.deepEqual(after.learnedOwnerPreferences, [])
  assert.ok(!after.history.some((message: { text:string }) => message.text === 'SKYLINE verified result.'))
  console.log('PASS undo removed the preference and its prior generated reply from the next turn’s context')
} finally {
  await app?.close()
  db?.close()
  await model.close()
  rmSync(dir,{recursive:true,force:true})
}
