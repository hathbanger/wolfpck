import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect, type ElectronApplication } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { recordSentryOutcomes, sentryResolutions } from '../runtime/pack-outcomes.ts'

import { saveWorkspace, workspaceForPack } from '../runtime/pack-config.ts'
import { sentryReviewFixture } from '../tests/fixtures/sentry-pr-review.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-dashboard-proof-'))
const p = new Pack(join(profile, 'packs'), randomUUID(), 'Acme CLI (disposable)')
const homebase = mkdtempSync(join(tmpdir(), 'wolfpack-dashboard-homebase-'))
execFileSync('git', ['init', '-q', homebase])
execFileSync('git', ['-C', homebase, 'remote', 'add', 'origin', 'https://github.com/Acme-Labs/Acme-mono.git'])
saveWorkspace(p, 'Acme CLI (disposable)', workspaceForPack(p, {homebase}).settings)
const names = ['Bolt', 'Tally', 'Stitch', 'Flint', 'Dibs', 'Rivet']
const wolves = names.map(name => {
  const thread = p.agent(name, 'Fixture agent', name[0], { provider: 'ollama', model: 'fixture' })
  return { name, thread, id: p.one('select owner from threads where id=?', thread).owner }
})
const insert = "insert into outbox(id,body,state,tries,queued_at,confirmed_at) values (?,?,'persisted',1,?,?)"
const payload = (from: typeof wolves[number], to: typeof wolves[number], kind: string) =>
  JSON.stringify({ from: from.id, to: to.id, thread: from.thread, kind, text: 'Fixture payload must stay private' })
for (const [i, wolf] of wolves.entries())
  p.run(insert, randomUUID(), payload(wolf, wolves[(i + 1) % wolves.length], i % 2 ? 'receipt' : 'question'), Date.now() - 60_000 - i * 1000, Date.now() - i * 1000)
const relayTask = p.tx(() => p.message(wolves[0].thread, 'Seed a disposable peer delivery.'))
const relayRoot = p.one('select root from tasks where id=?', relayTask).root
p.run("update tasks set state='completed' where id=?", relayTask)
const closureTime = Date.now() - 1000
const url = 'https://demo.sentry.io/issues/123'
const closure = sentryResolutions({organizationSlug:'demo',issueId:'123',issueUrl:url,
  activity:[{id:'resolution-1',type:'set_resolved',dateCreated:new Date(closureTime).toISOString()}]},
'demo','123','CLI-19 · Request timed out')
for (let retry = 0; retry < 2; retry++) recordSentryOutcomes(p,closure,wolves[0].id,randomUUID())
if (process.argv.includes('--workload-only')) {
  setPackAlpha(p,wolves[1].id)
  const job = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)',job,'Workload fixture')
  p.task(job,wolves[1].id,wolves[1].thread,'Attempt one','interrupted')
  p.task(job,wolves[1].id,wolves[1].thread,'Attempt two','queued')
  p.task(job,wolves[1].id,wolves[1].thread,'Continuation','queued')
}
p.run('update pack set paused=1')
const dbPath = p.db.location()!
p.db.close()
let app: ElectronApplication | undefined
let db: DatabaseSync | undefined
await verifyDashboard()

async function verifyDashboard() {
try {
  app = await _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: process.env.HOME!, PATH: process.env.PATH!, WOLFPACK_PROFILE: profile,
      WOLFPACK_NODE: process.execPath, WOLFPACK_TEST_WINDOW: 'hidden',
    },
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
  await page.getByRole('button', { name: 'Workspace tools', exact: true }).click()
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  const dashboard = page.getByRole('region', { name: 'Pack dashboard', exact: true })
  const map = dashboard.getByRole('region', { name: 'Pack network' })
  const stream = dashboard.getByRole('region', { name: 'Delivery stream' })
  await expect(map.getByRole('button', { name: 'Filter network traffic for Bolt' })).toBeVisible()
  await expect(dashboard).toContainText('Team workload')
  if (process.argv.includes('--workload-only')) {
    const workload = dashboard.getByRole('region',{name:'Team workload'})
    const tally = workload.getByRole('listitem').filter({hasText:'Tally'})
    await expect(tally).toContainText('1 queued')
    await expect(tally).toContainText('Paused')
    await expect(tally).not.toContainText('to review')
    await expect(workload.getByRole('listitem').filter({hasText:'Bolt'})).toContainText('1 completed')
    const policy = workload.getByRole('button',{name:'Automatic recruitment'})
    await expect(policy).toHaveAttribute('aria-pressed','false')
    await policy.click()
    await expect(policy).toHaveAttribute('aria-pressed','true')
    db = new DatabaseSync(dbPath,{readOnly:true,timeout:5000})
    assert.equal((db.prepare('select member from pack_capacity_hiring').get() as {member:string}).member,wolves[1].id)
    const capture = process.env.WOLFPACK_DASHBOARD_CAPTURE
    if (capture) await workload.screenshot({path:capture,animations:'disabled'})
    await policy.click()
    await expect(policy).toHaveAttribute('aria-pressed','false')
    assert.equal(db.prepare('select member from pack_capacity_hiring').get(),undefined)
    console.log('PASS native Pack workload dashboard groups repeated attempts and owner enables and revokes Alpha recruitment')
    return
  }
  await expect(dashboard).toContainText('Good News')
  const outcomes = dashboard.getByRole('region', {name:'Outcomes',exact:true})
  await expect(outcomes.getByText('Sentry resolved',{exact:true})).toHaveCount(1)
  await expect(outcomes.getByRole('link',{name:'CLI-19 · Request timed out'})).toHaveAttribute('href',url)
  await expect(outcomes.getByText('Reported by Bolt',{exact:true})).toBeVisible()
  await expect(stream.getByText(/Fixture payload/)).toHaveCount(0)

  // Commit both transport phases after the dashboard opens. The daemon observes the
  // commits and pushes changes across the real preload connection to the renderer.
  const reviews = dashboard.locator('[aria-label="Reviewed Sentry pull requests"]')
  await expect(reviews).toHaveCount(0)
  if (process.env.WOLFPACK_DASHBOARD_BEFORE) await dashboard.screenshot({path:process.env.WOLFPACK_DASHBOARD_BEFORE,animations:'disabled'})
  const receipt = sentryReviewFixture(p.id, Date.now() - 86401_000)
  const file = join(profile, 'review-receipt.json')
  writeFileSync(file, JSON.stringify(receipt))
  const result = execFileSync(process.execPath, ['server/ctl.ts','--root',profile,'sentry-review-receipt',p.id,file], {encoding:'utf8',timeout:16_000})
  assert.deepEqual(JSON.parse(result), {pack:p.id,receipt:receipt.receipt,checkedAt:receipt.checkedAt,pairs:5})
  await expect(reviews).toContainText('At last review · Open PRs: 3 · Expected to close: 1 · Diagnostic: 4', {timeout:15_000})
  await expect(reviews).toContainText('Stale GitHub evidence · Refresh review before acting')
  await expect(reviews).toContainText('Sentry status unavailable')
  await expect(reviews).toContainText('head changed; review required')
  await expect(reviews.getByRole('link', {name:'ACME-WEB-9J'})).toHaveAttribute('href','https://demo.sentry.io/issues/ACME-WEB-9J')
  await expect(reviews.getByRole('link', {name:'#15330'})).toHaveAttribute('href','https://github.com/acme-labs/acme-mono/pull/15330')
  await expect(reviews.getByRole('link', {name:'ACME-WEB-DX'})).toHaveCount(1)
  await expect(reviews).toContainText('merged · staging · CI failing')
  if (process.argv.includes('--sentry-only')) {
    const capture = process.env.WOLFPACK_DASHBOARD_CAPTURE
    if (capture) await dashboard.screenshot({path:capture,animations:'disabled'})
    console.log('PASS native Dashboard rendered the authenticated Sentry receipt, links, counts and stale status')
    return
  }
  db = new DatabaseSync(dbPath)
  const end = randomUUID(), now = Date.now()
  db.prepare(`insert into pack_outcomes(kind,source_key,url,title,occurred_at,reporter,reporter_name,invocation)
    values('sentry.resolved',?,?,?,?,?,?,?)`).run(
    'demo/resolution-2',url,'CLI-19 · Request timed out',now,wolves[1].id,wolves[1].name,randomUUID(),
  )
  db.prepare("insert into outbox(id,body,state,tries,queued_at,next) values (?,?,'awaiting_receipt',1,?,?)")
    .run(end, payload(wolves[0], wolves[2], 'question'), now, now + 60_000)
  await expect(outcomes.getByText('Reported by Tally',{exact:true})).toBeVisible({timeout:15_000})
  await expect(outcomes.getByText('Sentry resolved',{exact:true})).toHaveCount(2)
  await expect(stream.getByText('Awaiting receipt', {exact: true })).toBeVisible({ timeout: 4800 })
  await expect.poll(async () => map.locator('canvas').evaluate((el: HTMLCanvasElement) => {
    const { data } = el.getContext('2d')!.getImageData(0, 0, el.width, el.height)
    for (let i = 0; i < data.length; i += 4)
      if (data[i] > 215 && data[i + 1] > 125 && data[i + 1] < 210 && data[i + 2] < 170 && data[i + 3] > 100)
        return true
    return false
  }), { timeout: 1200, intervals: [40] }).toBe(true)
  db.prepare("update outbox set state='persisted',confirmed_at=? where id=?").run(Date.now(), end)
  await expect(stream.getByText('Awaiting receipt', {exact: true })).toHaveCount(0, { timeout: 4800 })
  const capture = process.env.WOLFPACK_DASHBOARD_CAPTURE
  if (capture) await dashboard.screenshot({path: capture, animations: 'disabled'})

  await dashboard.getByRole('button', { name: 'Network', exact: true }).click()
  const network = page.getByRole('region', { name: 'Network activity', exact: true })
  await network.getByRole('button', { name: 'Filter network traffic for Bolt' }).click()
  await expect(network.getByRole('heading', { name: 'Bolt traffic' })).toBeVisible()
  await network.getByRole('combobox', { name: 'Filter delivery history' }).selectOption('receipt')
  const history = network.getByRole('region', { name: 'Delivery history' })
  await expect(history.getByRole('listitem')).toHaveCount(1)
  await expect(history.getByRole('listitem')).toContainText('Receipt')
  await expect(history.getByRole('listitem')).not.toContainText('Question')
  await network.getByRole('button', { name: 'Clear Bolt filter' }).click()
  const envelopeId = randomUUID()
  db.prepare("insert into outbox(id,body,state,tries,queued_at) values (?,?,'queued',0,?)").run(
    envelopeId, JSON.stringify({
      v: 1, id: envelopeId, pack: p.id, from: wolves[1].id, to: wolves[3].id,
      root: relayRoot, thread: wolves[0].thread, task: relayTask, kind: 'info',
      parent: relayTask, expires: Date.now() + 90_000, text: 'Real local peer transport proof',
    }), Date.now(),
  )
  await expect.poll(() => (db!.prepare('select state from outbox where id=?').get(envelopeId) as {state:string}).state,
    { timeout: 35_000 }).toBe('persisted')
  await expect(network.getByRole('region', { name: 'Delivery stream' }).getByRole('listitem')
    .filter({ hasText: 'Flint' }).first()).toContainText('Confirmed')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(network.locator('.dash-live i')).toHaveCSS('animation-name', 'none')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 720))
  assert(await network.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'The network page stays within the narrow viewport')
  console.log('PASS native Dashboard and network page render Pack data, animate a pushed delivery, update confirmation, filter peers and receipts, confirm a real signed peer receipt, and fit a narrow window')
} finally {
  db?.close()
  await app?.close()
  rmSync(homebase, {recursive: true, force: true})
  rmSync(profile, {recursive: true, force: true})
}
}
