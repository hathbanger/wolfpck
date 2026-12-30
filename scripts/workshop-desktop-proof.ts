// Exercise the owner's review and release controls. Simulate only the model's tool choices.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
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

const dir = mkdtempSync(join(tmpdir(), 'workshop-desktop-proof-')),
  base = join(dir, 'packs')
const id = randomUUID(),
  pack = new Pack(base, id, 'Desktop team')
const thread = pack.agent('Rivet', 'Desktop engineer', 'R', {
  provider: 'ollama',
  model: 'fixture',
})
const member = pack.one('select owner from threads where id=?', thread).owner
const task = pack.message(thread, 'Check the caption on a sent PNG.', true)
const evidence = pack.event(thread, task, member, 'text', {
  text: 'The image loaded. The caption was obscured.',
})
pack.run("update tasks set state='completed' where id=?", task)
const firstAt = Date.now() - 9 * 86400000
const scheduled = createOwnerRoutine(pack, {member, instruction:'Check handoff delivery. Keep private details here.', firstAt, everyMinutes:20160},firstAt-1000)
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
const launch = () =>
  _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: dir,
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
    w.run('update pack set paused=1')
  } finally {
    w.db.close()
  }
  app = await launch()
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.locator('[data-pack-choice="'+id+'"]').click({timeout:30000})
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', id)
  await button('Workshop').click()
  const dashboard=page.getByRole('region',{name:'Workshop',exact:true})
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
    'Workshop creation, scoped consent, review tools, restart, proposal approval, Pack discovery, disabling and activity passed.',
  )
} finally {
  await app.close().catch(() => {})
  rmSync(dir, { recursive: true, force: true })
}
