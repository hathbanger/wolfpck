import { _electron, chromium, expect, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { attachFiles } from '../runtime/chat-uploads.ts'
import { attachCouncilFiles, councilTick, createCouncil, fileAssessment, fileReport, startAssessment } from '../runtime/council.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-council-watch-'))
mkdirSync(join(profile, 'server'), { recursive: true })
writeFileSync(join(profile, 'server', 'council.json'), JSON.stringify({ hosts: ['council.wolfpck.app'] }))
const shots = process.env.WOLFPACK_PROOF_DIR ?? join(profile, 'shots')
mkdirSync(shots, { recursive: true })
const pack = randomUUID()
const p = new Pack(join(profile, 'packs'), pack, 'Acme CLI')
const binding = { provider: 'ollama' as const, model: 'fixture' }
for (const [name, role] of [['Gavel', 'Keeps deliberation on track'], ['Atlas', 'Architecture'], ['Ward', 'Security and privacy']])
  p.agent(name, role, name[0], binding)
const [chair, atlas, ward] = p.rows('select id from agents order by rowid').map((a) => a.id as string)
const council = createCouncil(p, {
  name: 'Payments review',
  chair,
  members: [{ agent: chair, lens: 'Chair' }, { agent: atlas, lens: 'Architecture' }, { agent: ward, lens: 'Security & privacy' }],
})
await attachCouncilFiles(p, {
  thread: council, key: randomUUID(),
  files: [{ name: 'agent-payments-prd.md', bytes: Buffer.from(Array.from({ length: 400 }, (_, i) => `Requirement ${i + 1}.`).join('\n')).toString('base64') }],
}, attachFiles)
const session = startAssessment(p, council, 'Evaluate the agent payments PRD. Should we pursue it?')
const turn = (member: string, kind: string) => p.one('select task from council_turns where session=? and member=? and kind=?', session, member, kind).task
p.tx(() => {
  fileAssessment(p, turn(atlas, 'assess'), {
    stance: 'revise',
    summary: 'The existing vault already covers scoped credentials. A second token service is not justified yet.',
    findings: [
      { claim: 'The vault API issues merchant-scoped credentials today.', basis: 'confirmed', ref: 'agent-payments-prd.md L40-52' },
      { claim: 'Refund flows would need two new endpoints.', basis: 'estimate' },
    ],
    risks: ['A second token service doubles the audit surface.'],
    questions: ['What capability does the proposed provider add that the vault lacks?'],
    alternative: 'Extend the vault and revisit a provider once a gap is demonstrated.',
  })
  p.run("update tasks set state='completed' where id in (select task from council_turns where session=?)", session)
})
councilTick(p)
p.tx(() => {
  fileReport(p, turn(chair, 'report'), {
    markdown: [
      '## Proposal', 'Let agents pay merchants with scoped credentials through a new token provider.',
      '## Recommendation', 'Revise. Extend the existing vault and defer the new provider until a capability gap is shown (Confirmed).',
      '## Dissent', 'Ward would reject it until refund settlement has an owner.',
      '## Decisions needed from leadership', 'Whether a second provider is a requirement or a suggested means.',
      'Padding so the body clears the minimum length for a filed report and reads like a real page of text.',
    ].join('\n\n'),
  })
  p.run("update tasks set state='completed' where id=?", turn(chair, 'report'))
})
councilTick(p)
p.run('insert into council_assessments values(?,?,?,?,?,?)', session, ward, 'reject', JSON.stringify({
  summary: 'Nobody owns refund settlement, and the PRD does not say who will. That is where the money leaks.',
  findings: [{ claim: 'Merchant scope stops at purchase; refunds fall between teams.', basis: 'confirmed' }],
  risks: ['Chargebacks land on an unowned queue.'],
  questions: ['Who owns refund reconciliation?'],
}), null, Date.now())
p.run("insert into council_positions values(?,?,?,1,'dispute','Merchant scope does not cover refunds or chargebacks.',?)", session, ward, atlas, Date.now())
p.event(council, null, ward, 'council_position', { target: atlas, finding: 1, position: 'dispute', reason: 'Merchant scope does not cover refunds or chargebacks.', claim: 'The vault API issues merchant-scoped credentials today.' })
p.run('insert into council_briefs values(?,?)', p.one('select id from council_reports where session=?', session).id, JSON.stringify({
  headline: 'Not ready: the vault already does this, and nobody owns refund settlement.',
  blockers: [{ title: 'Refund settlement has no owner', why: 'Refunds and chargebacks fall between teams.', unblock: 'Payments Ops names an owner.', owner: 'Ward' }],
}))
p.run("insert into council_temperatures values(?,?,62,'Reuses the vault',?)", session, atlas, Date.now() - 9000)
p.run("insert into council_temperatures values(?,?,41,'Refund path is unowned',?)", session, atlas, Date.now() - 4000)
p.run("insert into council_temperatures values(?,?,20,'',?)", session, ward, Date.now())
p.run("insert into council_posts values(?,?,'Extend the vault. A second token service doubles the audit surface.',?)", session, atlas, Date.now())
p.run("insert into council_posts values(?,?,'Not as written. Nobody owns refund settlement.',?)", session, ward, Date.now() + 1)
p.event(council, null, 'system', 'council_timeline', { session })
p.event(council, null, atlas, 'text', { text: 'Ward, who owns refund settlement if we extend the vault? See [the PRD](https://github.com/example/prd/issues/1).' })
p.event(council, null, ward, 'text', { text: 'Atlas, nobody owns it today. That is why I would not approve this as written.' })
p.event(council, null, 'owner', 'text', { text: 'First from the owner.' })
p.event(council, null, 'owner', 'text', { text: 'Second from the owner.' })
p.run('update pack set paused=1')
p.db.close()

const size = { width: 1440, height: 900 }
const app = await _electron.launch({
  args: ['.'],
  env: { HOME: homedir(), PATH: process.env.PATH!, WOLFPACK_PROFILE: profile, WOLFPACK_TEST_WINDOW: process.argv.includes('--visible') ? '' : 'hidden' },
})
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  const desk = await app.firstWindow()
  await desk.setViewportSize(size)
  await desk.locator('[data-pack-choice="' + pack + '"]').click({ timeout: 20_000 })
  await desk.getByRole('button', { name: 'Council: Payments review', exact: true }).click()
  const bar = desk.getByRole('region', { name: 'Council members and documents' })
  await expect(bar).toContainText('Gavel')
  await desk.waitForTimeout(800)
  await desk.screenshot({ path: join(shots, 'desktop-council.png') })

  await bar.getByRole('button', { name: 'More actions' }).click()
  await desk.getByRole('menu', { name: 'More actions' }).getByRole('menuitem', { name: 'Watch link', exact: true }).click()
  const dialog = desk.getByRole('dialog', { name: 'Watch link' })
  await expect(dialog).toContainText('No one can watch this council yet.')
  await dialog.getByRole('button', { name: 'Create watch link' }).click()
  const field = dialog.getByRole('textbox', { name: 'Watch link' })
  await expect(field).toHaveValue(/^http:\/\/127\.0\.0\.1:\d+\/w\/[A-Za-z0-9_-]{43}$/)
  const url = await field.inputValue()
  await expect(dialog.locator('.council-watch-list li')).toHaveCount(1)
  await desk.waitForTimeout(300)
  await desk.screenshot({ path: join(shots, 'desktop-watch-link.png') })
  await dialog.getByRole('button', { name: 'Close' }).click()
  const token = /\/w\/([A-Za-z0-9_-]{43})$/.exec(url)![1]
  const { publicPort } = JSON.parse(readFileSync(join(profile, 'server', 'server.json'), 'utf8'))
  if (!url.startsWith(`http://127.0.0.1:${publicPort}/`)) throw Error('The link does not point at the disposable public port.')
  if (readFileSync(join(profile, 'server', 'wolfpackd.log'), 'utf8').includes(token)) throw Error('The token reached the daemon log.')

  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: size })
  const viewer = await context.newPage()
  const problems: string[] = []
  viewer.on('console', (m) => { if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) problems.push(m.text()) })
  viewer.on('pageerror', (e) => problems.push(e.message))
  viewer.on('response', (r) => { if (r.status() >= 400) problems.push(r.status() + ' ' + new URL(r.url()).pathname.replace(token, '<token>')) })
  const answer = await viewer.goto(url)
  if (answer?.headers()['x-robots-tag'] !== 'noindex, nofollow') throw Error('The viewer is missing noindex.')
  const readOnly = async (page: Page, link = 'Live · read-only') => {
    const vbar = page.getByRole('region', { name: 'Council members and documents' })
    await expect(vbar).toContainText('Gavel')
    const messages = page.locator('.entry.mine')
    await expect(messages.filter({ hasText: 'First from the owner.' }).locator('.by')).toBeVisible()
    await expect(messages.filter({ hasText: 'Second from the owner.' })).toBeVisible()
    await expect(messages.filter({ hasText: 'Second from the owner.' }).locator('.by')).toBeHidden()
    await expect(vbar).toContainText('agent-payments-prd.md')
    await expect(page.locator('.council-watch-link')).toContainText(link, { timeout: 20_000 })
    for (const name of ['More actions', 'New session', 'Assess proposal', 'View invitation', 'Download PDF', 'Download Markdown', 'Copy'])
      await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
    await expect(page.locator('textarea, input[type=file], form')).toHaveCount(0)
    await expect(page.getByText('nobody owns it today', { exact: false })).toBeVisible()
  }
  await readOnly(viewer)
  await viewer.waitForTimeout(800)
  await viewer.screenshot({ path: join(shots, 'viewer-council.png') })
  const tiles = viewer.locator('.council-side .council-tile')
  await tiles.nth(0).click()
  await expect(viewer.getByRole('dialog', { name: 'Atlas assessment' })).toContainText('The vault API issues merchant-scoped credentials today.')
  await viewer.getByRole('dialog', { name: 'Atlas assessment' }).getByRole('button', { name: 'Close' }).click()
  await viewer.locator('.council-bar').getByRole('button', { name: 'Open verdict' }).click()
  const verdict = viewer.getByRole('dialog', { name: /^Verdict: Payments review/ })
  await expect(verdict.locator('.verdict-headline')).toHaveText('Not ready: the vault already does this, and nobody owns refund settlement.')
  for (const name of ['Export PDF', 'Send question', 'Ask Ward ›', 'Report only, PDF'])
    await expect(verdict.getByRole('button', { name, exact: true })).toHaveCount(0)
  await expect(verdict.getByRole('textbox')).toHaveCount(0)
  await viewer.waitForTimeout(600)
  await viewer.screenshot({ path: join(shots, 'viewer-verdict.png') })
  await verdict.getByRole('button', { name: 'Close verdict' }).click()

  const hosted = await context.newPage()
  await hosted.route('https://council.wolfpck.app/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/events')) return route.abort()
    const reply = await new Promise<{ status: number; headers: Record<string, string>; body: Buffer }>((resolve, reject) => {
      request({ host: '127.0.0.1', port: publicPort, path, headers: { host: 'council.wolfpck.app' } }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode!, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, String(v)])), body: Buffer.concat(chunks) }))
      }).on('error', reject).end()
    })
    await route.fulfill(reply)
  })
  const hostedAnswer = await hosted.goto(`https://council.wolfpck.app/${token}`)
  if (hostedAnswer?.status() !== 200) throw Error('council.wolfpck.app/<token> answered ' + hostedAnswer?.status())
  await readOnly(hosted, 'Updating · read-only')
  await hosted.screenshot({ path: join(shots, 'viewer-council-host.png') })
  if ((await fetch(`http://127.0.0.1:${publicPort}/${token}`)).status !== 404) throw Error('The bare token path answered on a non-council host.')

  if (problems.length) throw Error('The viewer logged errors before revocation: ' + problems.join(' | '))
  await bar.getByRole('button', { name: 'More actions' }).click()
  await desk.getByRole('menu', { name: 'More actions' }).getByRole('menuitem', { name: 'Watch link', exact: true }).click()
  await dialog.locator('.council-watch-list li').getByRole('button', { name: 'Revoke' }).click()
  await expect(dialog).toContainText('No one can watch this council yet.')
  await expect(viewer.getByText('This watch link is no longer available')).toBeVisible({ timeout: 10_000 })
  await viewer.screenshot({ path: join(shots, 'viewer-revoked.png') })
  const gone = await fetch(url)
  if (gone.status !== 404) throw Error('A revoked link still answers ' + gone.status)
  console.log('After revocation the viewer saw: ' + [...new Set(problems)].join(' | '))
  if (problems.some((x) => !/404|Failed to load resource/.test(x))) throw Error('The viewer logged errors: ' + problems.join(' | '))
  console.log('Created a watch link in the desktop, followed it read-only in Chromium on both routes, and revoked it.')
  console.log('Screenshots: ' + shots)
} finally {
  await browser?.close()
  await app.close()
  if (!process.env.WOLFPACK_PROOF_DIR) rmSync(profile, { recursive: true, force: true })
}
