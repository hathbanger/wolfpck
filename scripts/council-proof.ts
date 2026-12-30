import { _electron, expect } from '@playwright/test'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execSync } from 'node:child_process'
import { Pack } from '../runtime/store.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { mount } from '../runtime/toolkit/sources.ts'
import { attachFiles } from '../runtime/chat-uploads.ts'
import {
  attachCouncilFiles,
  councilTick,
  createCouncil,
  fileAssessment,
  fileReport,
  startAssessment,
} from '../runtime/council.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-council-')),
  pack = randomUUID()
const p = new Pack(join(profile, 'packs'), pack, 'Acme CLI')
const binding = { provider: 'ollama' as const, model: 'fixture' }
for (const [name, role] of [
  ['Gavel', 'Keeps deliberation on track'],
  ['Atlas', 'Architecture'],
  ['Ward', 'Security and privacy'],
  ['Brief', 'Legal and regulatory'],
])
  p.agent(name, role, name[0], binding)
const [chair, atlas, ward] = p.rows('select id from agents order by rowid').map((a) => a.id as string)
const seeded = createCouncil(p, {
  name: 'Payments review',
  chair,
  members: [
    { agent: chair, lens: 'Chair' },
    { agent: atlas, lens: 'Architecture' },
    { agent: ward, lens: 'Security & privacy' },
  ],
})
const prd = Array.from({ length: 1200 }, (_, i) =>
  i % 100 === 0 ? `## Section ${i / 100 + 1}` : `Requirement ${i + 1}.`,
).join('\n')
await attachCouncilFiles(
  p,
  { thread: seeded, key: randomUUID(), files: [{ name: 'agent-payments-prd.md', bytes: Buffer.from(prd).toString('base64') }] },
  attachFiles,
)
const session = startAssessment(p, seeded, 'Evaluate the agent payments PRD. Should we pursue it?')
const turn = (member: string, kind: string) =>
  p.one('select task from council_turns where session=? and member=? and kind=?', session, member, kind).task
p.tx(() => {
  fileAssessment(p, turn(atlas, 'assess'), {
    stance: 'revise',
    summary: 'The existing vault already covers scoped credentials. A second token service is not justified yet.',
    findings: [
      { claim: 'The vault API issues merchant-scoped credentials today.', basis: 'confirmed', ref: 'agent-payments-prd.md L402-431' },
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
      '## Dissent', 'Ward filed no assessment, so the security position is open.',
      'See [PR #12](https://github.com/example/council/pull/12) and [issue #13](https://github.com/example/council/issues/13) for context.',
      'Long URL: https://github.com/example/council-with-a-long-repository-name-for-responsive-layout-proof/pull/123456789?source=report-and-some-more-context-for-a-narrow-window',
      '## Decisions needed from leadership', 'Whether a second provider is a requirement or a suggested means.',
      'Padding so the body clears the minimum length for a filed report and reads like a real page of text.',
    ].join('\n\n'),
  })
  p.run("update tasks set state='completed' where id=?", turn(chair, 'report'))
})
councilTick(p)
const assessed = p.one('select id from council_sessions where council=?', seeded).id
p.run("insert into council_positions values(?,?,?,1,'dispute','Merchant scope does not cover refunds or chargebacks.',?)", assessed, ward, atlas, Date.now())
p.event(seeded, null, ward, 'council_position', { target: atlas, finding: 1, position: 'dispute', reason: 'Merchant scope does not cover refunds or chargebacks.', claim: 'The vault API issues merchant-scoped credentials today.' })
p.run(
  'insert into council_briefs values(?,?)',
  p.one('select id from council_reports where session=?', assessed).id,
  JSON.stringify({
    headline: 'Not ready: the vault already does this, and nobody owns refund settlement.',
    blockers: [
      { title: 'Refund settlement has no owner', why: 'Merchant scope stops at purchase, so refunds and chargebacks fall between teams.', unblock: 'Payments Ops names an owner and a reconciliation path.', owner: 'Ward' },
      { title: 'No gap shown in the existing vault', why: 'The PRD asks for a second token service without naming what the vault cannot do.', unblock: 'A written capability gap, or drop the second provider.', owner: 'Atlas' },
    ],
  }),
)
p.run("insert into council_temperatures values(?,?,62,'Reuses the vault',?)", assessed, atlas, Date.now() - 9000)
p.run("insert into council_temperatures values(?,?,41,'Refund path is unowned',?)", assessed, atlas, Date.now() - 4000)
p.run("insert into council_temperatures values(?,?,35,'',?)", assessed, ward, Date.now() - 8000)
p.run("insert into council_posts values(?,?,'Extend the vault. A second token service doubles the audit surface for no new capability.',?)", assessed, atlas, Date.now())
p.run("insert into council_posts values(?,?,'Not as written. Nobody owns refund settlement, and that is where the money leaks.',?)", assessed, ward, Date.now() + 1)
p.run("insert into council_temperatures values(?,?,20,'',?)", assessed, ward, Date.now())
p.event(seeded, null, 'system', 'council_timeline', { session: assessed })
const searchProject = mkdtempSync(join(tmpdir(), 'wolfpack-council-searches-'))
const searchSettings = resolveWorkspace({ homebase: searchProject }, join(profile, 'packs')).settings
saveWorkspace(p, 'Acme CLI', searchSettings)
const searchSource = await mount(p, searchSettings.homebase)
p.run("delete from kit_disabled where tool='coding.ast_grep'")
function structuralSearch(member: string, total: number, outcome: 'ok' | 'partial' = 'ok') {
  const id = randomUUID(), artifact = randomUUID(), at = Date.now()
  p.run('insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome,evidence) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, 'agent', member, 'coding', seeded, 'fixture', 'fixture', 'coding.ast_grep',
    'local', 1, at, at, outcome, JSON.stringify([artifact]))
  p.run('insert into kit_evidence values(?,?,?,?,?,?,?)', artifact, id, member, seeded, 'application/json',
    Buffer.from(JSON.stringify({ source: searchSource, total, partial: outcome === 'partial', matches: total ? [{ path: 'checkout.ts', text: 'receiptFixture()', range: { start: { line: 3 } } }] : [] })),
    at + 60_000)
  p.event(seeded, null, member, 'coding_tool', { id, tool: 'coding.ast_grep', outcome, summary: total + ' structural matches' })
}
structuralSearch(atlas, 0)
structuralSearch(atlas, 1)
structuralSearch(ward, 0, 'partial')
p.event(seeded, null, atlas, 'text', { text: '**@Ward** Who owns refund settlement today?', councilQuestion: randomUUID(), to: ward })
structuralSearch(ward, 0)
structuralSearch(atlas, 0)
p.event(seeded, null, atlas, 'text', { text: 'Ward, who owns refund settlement if we extend the vault? '.repeat(12) })
p.event(seeded, null, ward, 'text', { text: 'Atlas, nobody owns it today. That is why I would not approve this as written.' })
const live = createCouncil(p, {
  name: 'Live round',
  chair,
  members: [
    { agent: chair, lens: 'Chair' },
    { agent: atlas, lens: 'Architecture' },
    { agent: ward, lens: 'Security & privacy' },
  ],
})
startAssessment(p, live, 'Assess the refund flow proposal.')
const round = p.one('select id from council_sessions where council=?', live).id
p.run("insert into council_temperatures values(?,?,70,'Reuses the vault',?)", round, atlas, Date.now())
p.run("insert into council_temperatures values(?,?,45,'Refund path is unowned',?)", round, atlas, Date.now() + 1)
p.run("insert into council_temperatures values(?,?,15,'',?)", round, ward, Date.now() + 2)
p.run('update pack set paused=1')
p.db.close()
const emptyPack = randomUUID()
const empty = new Pack(join(profile, 'packs'), emptyPack, 'No Councils')
empty.agent('Solo', 'Research', 'S', binding)
empty.db.close()

const shots = process.env.WOLFPACK_PROOF_DIR
const app = await _electron.launch({
  args: ['.'],
  env: {
    HOME: homedir(),
    PATH: process.env.PATH!,
    WOLFPACK_PROFILE: profile,
    WOLFPACK_TEST_WINDOW: process.argv.includes('--visible') ? '' : 'hidden',
  },
})
try {
  const page = await app.firstWindow()
  const councilDirectory = page.getByRole('button', { name: 'Councils', exact: true })
  const openCouncil = (name: string) => page.getByRole('button', { name: 'Open council ' + name, exact: true })
  const shortcut = (name: string) => page.getByRole('button', { name: 'Council: ' + name, exact: true })
  const packMenu = page.getByRole('button', { name: 'Pack menu', exact: true })
  const drawer = page.getByRole('navigation', { name: 'Pack management' })
  const switchPack = async (id: string) => {
    await page.locator(`[data-pack-choice="${id}"]`).first().click()
    await expect(packMenu).toHaveAttribute('data-pack', id)
  }
  await expect(page.locator(`[data-pack-choice="${pack}"]`).first()).toBeVisible({ timeout: 40_000 })
  await switchPack(pack)
  await expect(page.locator('.rail-council')).toHaveCount(2)
  await expect(shortcut('Live round')).toHaveCount(1)
  await expect(shortcut('Payments review')).toHaveCount(1)
  await expect(page.locator('.rail-roster > .rail-den-group ~ .rail-council')).toHaveCount(2)
  await expect(page.locator('.rail-roster ~ .rail-councils ~ .rail-create')).toBeVisible()
  if (await drawer.isVisible()) await packMenu.click()
  await shortcut('Live round').click()
  await expect(shortcut('Live round')).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('region', { name: 'Council members and documents' }).getByRole('status')).toContainText('Assessing independently')
  await shortcut('Payments review').click()
  await expect(shortcut('Payments review')).toHaveAttribute('aria-current', 'true')
  await expect(shortcut('Live round')).not.toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('list', { name: 'Council documents' })).toContainText('agent-payments-prd.md')
  const gavel = page.getByRole('button', { name: 'Chat with Gavel', exact: true })
  await gavel.click()
  await expect(gavel).toHaveAttribute('aria-current', 'true')
  await expect(shortcut('Payments review')).not.toHaveAttribute('aria-current', 'true')
  await switchPack(emptyPack)
  await expect(
    page.getByRole('complementary', { name: 'Pack sidebar' }).getByRole('button', { name: 'Chat with Solo', exact: true }),
  ).toBeVisible()
  await expect(page.locator('.rail-council')).toHaveCount(0)
  await expect(councilDirectory).toHaveCount(0)
  await switchPack(pack)
  await expect(page.locator('.rail-council')).toHaveCount(2)
  if (await drawer.isVisible()) await packMenu.click()
  await councilDirectory.click()
  await openCouncil('Payments review').click()
  const results = page.getByRole('region', { name: 'Council results' })
  await expect(results.getByRole('heading', { name: 'Payments review' })).toBeVisible()
  await expect(results.getByRole('meter', { name: 'Atlas temperature' })).toHaveAttribute('aria-valuenow', '41')
  await expect(results.getByRole('meter', { name: 'Gavel temperature' })).toHaveAttribute('aria-valuetext', 'No reading yet')
  await expect(results.getByRole('region', { name: 'Closing posts' })).toContainText('Nobody owns refund settlement')
  await results.getByRole('button', { name: 'Atlas, open full assessment' }).click()
  await page.getByRole('dialog', { name: 'Atlas assessment' }).getByRole('button', { name: 'Close' }).click()
  await results.getByRole('button', { name: 'Open verdict' }).click()
  await page.getByRole('dialog', { name: /^Verdict: Payments review/ }).getByRole('button', { name: 'Close verdict' }).click()
  const reportLinks = results.getByRole('region', { name: 'Council report' }).locator('.markdown a')
  const originalViewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  for (const width of [1360, 720]) {
    await page.setViewportSize({ width, height: originalViewport.height })
    await expect(reportLinks).toHaveCount(3)
    await expect(reportLinks.first()).toHaveAttribute('href', 'https://github.com/example/council/pull/12')
    await expect(reportLinks.nth(1)).toHaveAttribute('href', 'https://github.com/example/council/issues/13')
    await expect(reportLinks.last()).toHaveAttribute('href', /\/pull\/123456789/)
    await expect.poll(() => results.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  }
  await page.setViewportSize(originalViewport)
  await results.getByRole('button', { name: 'View transcript' }).click()
  const searches = page.locator('.transcript .council-search-activity')
  await expect(searches).toHaveCount(2)
  await expect(searches.nth(0).locator('summary').first()).toContainText('3 code searches')
  await expect(searches.nth(0).locator('summary').first()).toContainText('1 with matches · 1 incomplete')
  await expect(searches.nth(1).locator('summary').first()).toContainText('2 code searches')
  await expect(searches.nth(0).getByText('1 structural match', { exact: true })).toBeHidden()
  await searches.nth(0).locator('summary').first().click()
  await expect(searches.nth(0).getByText('1 structural match', { exact: true })).toBeVisible()
  await expect(searches.nth(0).getByText('Incomplete', { exact: true })).toBeVisible()
  await searches.nth(0).getByText('1 structural match', { exact: true }).click()
  await expect(searches.nth(0).getByText('receiptFixture()', { exact: true })).toBeVisible()
  await searches.nth(0).locator('summary').first().click()
  await expect(page.getByText(/Who owns refund settlement today/)).toBeVisible()
  const bar = page.getByRole('region', { name: 'Council members and documents' })
  const more = bar.getByRole('button', { name: 'More actions' })
  const menu = page.getByRole('menu', { name: 'More actions' })
  const action = (name: string) => menu.getByRole('menuitem', { name, exact: true })
  await expect(bar).toContainText('Gavel')
  await expect(bar).toContainText('Chair')
  await expect(bar).toContainText('Security & privacy')
  await expect(bar.getByRole('list', { name: 'Council documents' })).toContainText(
    'agent-payments-prd.md',
  )
  await expect(bar).toContainText('1,200 lines · read in full')
  const draft = page.getByPlaceholder('Message the council, @name a member, or paste a GitHub issue link…')
  const composer = page.locator('.chat-composer-dock > .composer')
  const attach = composer.getByRole('button', { name: 'Attach and chat actions' })
  const send = composer.getByRole('button', { name: 'Send', exact: true })
  await expect(draft).toBeVisible()
  const layout = () => composer.evaluate((el) => {
    const frame = el.getBoundingClientRect()
    const attach = el.querySelector('summary')!.getBoundingClientRect()
    const textarea = el.querySelector('textarea')!
    const input = textarea.getBoundingClientRect()
    const send = el.querySelector('.send button')!.getBoundingClientRect()
    const center = (rect: DOMRect) => rect.top + rect.height / 2
    const style = getComputedStyle(textarea)
    const lineCenter = input.top + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2
    return {
      height: frame.height,
      centered: [center(attach), lineCenter, center(send)].every((y) => Math.abs(y - center(frame)) <= 1),
      fits: [attach, input, send].every((r) => r.top >= frame.top && r.bottom <= frame.bottom) &&
        attach.right <= input.left && input.right <= send.left && textarea.scrollHeight <= textarea.clientHeight + 1,
    }
  })
  await expect(send).toBeDisabled()
  await expect.poll(async () => (await layout()).centered).toBe(true)
  const oneLineHeight = (await layout()).height
  await draft.fill('One-line draft')
  await expect(send).toBeEnabled()
  await expect.poll(layout).toEqual({ height: oneLineHeight, centered: true, fits: true })
  await draft.fill('First line\nSecond line\nThird line')
  await expect.poll(async () => (await layout()).height).toBeGreaterThan(oneLineHeight)
  await expect.poll(async () => (await layout()).fits).toBe(true)
  await draft.clear()
  await expect.poll(layout).toEqual({ height: oneLineHeight, centered: true, fits: true })
  await expect(send).toBeDisabled()
  await attach.click()
  await expect(composer.getByRole('button', { name: 'Attach files…' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(attach).toBeFocused()
  const assessments = page.getByRole('region', { name: 'Independent assessments' })
  await expect(page.locator('.council-side .council-board')).toBeVisible()
  await expect(page.locator('.transcript .council-board[data-docked]')).toBeHidden()
  const tiles = assessments.locator('.council-tile')
  await expect(tiles.nth(0)).toContainText('Revise')
  await expect(tiles.nth(0)).toContainText('1 disputed')
  await expect(tiles.nth(1)).toContainText('No response')
  await expect(tiles.nth(1)).toBeDisabled()
  await expect(assessments.getByRole('list', { name: 'Findings' })).toHaveCount(0)
  await tiles.nth(0).click()
  const detail = page.getByRole('dialog', { name: 'Atlas assessment' })
  await expect(detail.getByRole('list', { name: 'Findings' })).toContainText(
    'confirmed The vault API issues merchant-scoped credentials today. · agent-payments-prd.md L402-431Ward disputes Merchant scope does not cover refunds or chargebacks.',
  )
  await expect(detail.locator('.council-stand')).toHaveText('Ward disputes Merchant scope does not cover refunds or chargebacks.')
  await page.waitForTimeout(700)
  if (shots) await page.screenshot({ path: join(shots, 'council-detail.png') })
  await detail.getByRole('button', { name: 'Close' }).click()
  await expect(detail).toHaveCount(0)
  const timeline = page.getByRole('region', { name: 'Closing posts' })
  await expect(timeline.locator('article')).toHaveCount(2)
  await expect(timeline.locator('article').nth(1)).toContainText('Ward@security_privacy')
  await expect(timeline.locator('article').nth(1)).toContainText('20° Cool')
  await expect(timeline.locator('article').nth(1)).toContainText('Nobody owns refund settlement')
  const voices = page.locator('.entry.council-voice')
  await expect(voices).toHaveCount(3)
  await expect(page.getByRole('button', { name: 'Read full reply' })).toHaveCount(0)
  const tints = await voices.evaluateAll((els) => els.map((el) => getComputedStyle(el.querySelector('.markdown')!).backgroundColor))
  if (new Set(tints).size !== 2) throw Error('Member messages are not colour coded: ' + tints)
  await expect(page.locator('.council-position')).toHaveText('Atlas · finding 1The vault API issues merchant-scoped credentials today.disputes Merchant scope does not cover refunds or chargebacks.')
  const chat = await page.locator('.council-stage > .transcript').evaluate((el) => {
    const bubble = el.querySelector('.entry.council-voice > .markdown')!.getBoundingClientRect()
    const style = getComputedStyle(el)
    return { inner: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), bubble: bubble.width }
  })
  if (chat.inner < 520) throw Error('The chat column is squeezed to ' + chat.inner + 'px')
  const report = page.getByRole('region', { name: 'Council report' })
  await expect(report).toContainText('One-page report · draft 1')
  await expect(report).toContainText('Draft. No human has authorized a decision.')
  await expect(report).toContainText('Assessed by: Atlas (Architecture): revise · Ward (Security & privacy): no response')
  const saved = mkdtempSync(join(tmpdir(), 'wolfpack-council-saved-'))
  const save = (file: string) =>
    app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, join(saved, file))
  await save('report.md')
  await report.getByRole('button', { name: 'Download Markdown' }).click()
  await expect(report.getByRole('status')).toHaveText('Saved as Markdown')
  if (!readFileSync(join(saved, 'report.md'), 'utf8').includes('Draft. No human has authorized a decision.'))
    throw Error('The Markdown download is missing the report.')
  await save('report.pdf')
  await report.getByRole('button', { name: 'Download PDF' }).click()
  await expect(report.getByRole('status')).toHaveText('Saved as PDF')
  const pdf = readFileSync(join(saved, 'report.pdf'))
  if (pdf.subarray(0, 5).toString() !== '%PDF-' || pdf.length < 2000) throw Error('The PDF download is not a PDF.')
  await save('bar.pdf')
  await more.press('Enter')
  await action('Download report').press('Enter')
  await expect.poll(() => { try { return readFileSync(join(saved, 'bar.pdf')).subarray(0, 5).toString() } catch { return '' } }).toBe('%PDF-')
  console.log('The report downloads as Markdown and as a PDF.')
  await bar.getByRole('button', { name: 'Open verdict' }).click()
  const verdict = page.getByRole('dialog', { name: /^Verdict: Payments review/ })
  await expect(verdict.getByRole('region', { name: 'Verdict', exact: true })).toContainText('Not ready')
  await expect(verdict.locator('.verdict-headline')).toHaveText('Not ready: the vault already does this, and nobody owns refund settlement.')
  await expect(verdict.locator('.verdict-scale-ends strong')).toHaveText('Pack at 31° · Cool')
  const blockers = verdict.getByRole('region', { name: 'What is in the way' })
  await expect(blockers.locator('li')).toHaveCount(2)
  await expect(blockers.locator('li').first()).toContainText('Clears when Payments Ops names an owner')
  await expect(verdict.getByRole('region', { name: 'Fault lines' })).toContainText('Ward disputes Merchant scope does not cover refunds or chargebacks.')
  await expect(verdict.getByRole('region', { name: 'How minds moved' })).toContainText('62° → 41°')
  await expect(verdict.getByRole('region', { name: 'Last words' }).locator('button')).toHaveCount(2)
  await blockers.getByRole('button', { name: 'Ask Ward ›' }).click()
  const question = verdict.getByRole('textbox', { name: 'Question for the council' })
  await expect(question).toHaveValue('On “Refund settlement has no owner”: what exactly would clear this, and who has to do it?')
  await expect(verdict.getByRole('group', { name: 'Who to ask' }).getByRole('button', { name: 'Ward' })).toHaveAttribute('aria-pressed', 'true')
  await question.fill('Who should own refund settlement?')
  await verdict.getByRole('button', { name: 'Send question' }).click()
  await expect(verdict.locator('.verdict-said.mine')).toHaveText('You → WardWho should own refund settlement?')
  await expect(verdict.locator('.verdict-waiting')).toContainText('Ward is thinking')
  await page.waitForTimeout(1800)
  if (shots) await page.screenshot({ path: join(shots, 'council-verdict.png') })
  await save('verdict.pdf')
  await verdict.getByRole('button', { name: 'Export PDF' }).click()
  await expect(verdict.locator('.verdict-top [role=status]')).toHaveText('Saved')
  const exported = readFileSync(join(saved, 'verdict.pdf'))
  if (exported.subarray(0, 5).toString() !== '%PDF-' || exported.length < 8000) throw Error('The verdict export is not a PDF.')
  if (shots) writeFileSync(join(shots, 'verdict.pdf'), exported)
  rmSync(saved, { recursive: true, force: true })
  await verdict.getByRole('button', { name: 'Close verdict' }).click()
  await expect(verdict).toHaveCount(0)
  console.log('The verdict dashboard explains the stance, and a question from it reaches the named member.')
  await expect(bar.locator('.council-actions button.primary')).toHaveText('Open verdict')
  await more.press('Enter')
  await expect(action('Add GitHub issue')).toBeFocused()
  await expect(action('Rewrite report')).toBeEnabled()
  await expect(action('Assess proposal')).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(more).toBeFocused()
  if (shots) await page.screenshot({ path: join(shots, 'council-seeded.png'), fullPage: true })
  console.log('A council shows its lenses, its full-length document, the blind assessments and the draft one-pager.')

  await page.getByRole('button', { name: 'Show results', exact: true }).click()
  await results.getByRole('button', { name: 'Invite outside agent' }).click()
  const inviting = page.getByRole('dialog', { name: 'Invite an outside session' })
  const invitation = await inviting.getByRole('textbox', { name: 'Invitation to paste' }).inputValue()
  const command = invitation.split('\n').find((line) => line.trim().endsWith(' help'))!.trim().replace(/ help$/, '')
  if (shots) await page.screenshot({ path: join(shots, 'council-invite.png') })
  await inviting.getByRole('button', { name: 'Copy invitation' }).click()
  await expect(inviting.getByRole('status')).toHaveText('Invitation copied to clipboard.')
  await page.keyboard.press('Escape')
  await expect(inviting).toHaveCount(0)
  const guest = (rest: string, input?: string) => execSync(command + ' ' + rest, { input, encoding: 'utf8' })
  const guestSeat = page.locator('.council-bench .council-guest')
  await expect(results).toBeVisible()
  await expect(results.getByRole('button', { name: 'View invitation' })).toBeVisible()
  await expect(guestSeat).toBeHidden()
  if (!guest('help').includes('answer <item>')) throw Error('The guest command does not explain itself.')
  await expect(results).toBeVisible()
  const briefing = guest('brief')
  await expect(results).toBeHidden()
  await expect(guestSeat).toContainText('Respondent')
  await expect(guestSeat).toContainText('Joined')
  for (const expected of ['You are seated as: Respondent', 'agent-payments-prd.md', 'Docket:', '[1] blocker · raised by Ward', 'Refund settlement has no owner'])
    if (!briefing.includes(expected)) throw Error('The guest brief is missing ' + expected)
  if (!guest('doc agent-payments 1 5').includes('lines 1-5 of')) throw Error('The guest could not read the document.')
  guest('status --text "Reading the vault code"')
  await expect(guestSeat).toContainText('Reading the vault code')
  const docket = page.locator('.council-docket:visible')
  await expect(docket.locator('li').first()).toHaveAttribute('data-state', 'open')
  guest('answer 1', 'Payments Ops already owns refund settlement.\n\n- agent-payments-prd.md lines 10-14 name the owning team.\n- I could not verify the on-call rota.')
  const answer = page.locator('.entry-council_answer .council-answer').last()
  await expect(answer).toContainText('Item 1 · Blocker')
  await expect(answer.locator('li')).toHaveCount(2)
  await expect(docket.locator('li').first()).not.toHaveAttribute('data-state', 'open')
  await docket.locator('li').first().getByText('Guest answer', { exact: true }).click()
  await expect(docket.locator('li').first().getByText(/Payments Ops already owns refund settlement/)).toBeVisible()
  const status = bar.locator('.council-status')
  await expect(status.getByRole('status')).toContainText('Hearing · 1 of')
  await expect(status.getByRole('button', { name: 'View invitation' })).toBeEnabled()
  await more.press('Enter')
  await expect(action('Invite outside session')).toHaveCount(0)
  await page.keyboard.press('Escape')
  let refused = ''
  try { guest('answer 99 --text "There is no such item on this docket at all."') } catch (e) { refused = String((e as { stderr?: string }).stderr) }
  if (!refused.includes('no docket item 99')) throw Error('A bad item number was not refused: ' + refused)
  if (shots) await page.screenshot({ path: join(shots, 'council-hearing.png') })
  if (!guest('read').includes('Room:')) throw Error('The guest could not read the room.')
  guest('done')
  await expect(guestSeat).toContainText('Finished')
  console.log('An outside session joins by command line, reads the case, and its answer lands in the room and on the docket.')

  await more.press('Enter')
  await expect(action('Add GitHub issue')).toBeFocused()
  await page.keyboard.press('Enter')
  const issue = bar.getByPlaceholder('Issue link, owner/repo#123, or #123')
  await expect(issue).toBeFocused()
  await issue.fill('not an issue')
  await bar.getByRole('button', { name: 'Add issue' }).click()
  await expect(page.getByRole('alert')).toContainText('Paste a GitHub issue link, owner/repo#123, or #123')
  await page.getByRole('alert').getByRole('button', { name: 'Dismiss' }).click()
  await bar.getByRole('button', { name: 'Cancel' }).click()
  await expect(more).toBeFocused()
  const sessions = bar.getByRole('combobox', { name: 'Session', exact: true })
  await expect(sessions.locator('option')).toHaveText(['Session 1'])
  await bar.getByRole('button', { name: 'New session' }).click()
  await expect(sessions.locator('option')).toHaveText(['Session 1', /^Session 2 · [A-Z][a-z]+ [A-Z][a-z]+$/])
  await expect(sessions.locator('option:checked')).toHaveText(/^Session 2 · /)
  await expect(report).toHaveCount(0)
  await expect(page.locator('.transcript .message')).toHaveCount(0)
  await expect(bar.getByRole('list', { name: 'Council documents' })).toHaveCount(0)
  await expect(bar.locator('.council-actions button.primary')).toHaveText('Assess proposal')
  await more.press('Enter')
  await expect(action('Download report')).toHaveCount(0)
  await expect(action('Rewrite report')).toHaveCount(0)
  await expect(action('Assess proposal')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.locator('.council-bench figure')).toHaveCount(3)
  await councilDirectory.click()
  await expect(openCouncil('Payments review')).toHaveCount(1)
  await expect(openCouncil('Payments review')).toContainText('2 sessions')
  await expect(shortcut('Payments review')).toHaveCount(1)
  await expect(shortcut('Payments review')).toHaveAttribute('aria-current', 'true')
  await expect(openCouncil('Payments review')).toHaveAttribute('aria-current', 'true')
  await page.keyboard.press('Escape')
  if (shots) await page.screenshot({ path: join(shots, 'council-session.png') })
  await sessions.selectOption({ label: 'Session 1' })
  await expect(page.getByRole('region', { name: 'Council report' })).toContainText('One-page report · draft 1')
  await expect(bar.getByRole('list', { name: 'Council documents' })).toContainText('agent-payments-prd.md')
  console.log('A new session opens an empty room, and the session menu goes back to the earlier one.')

  await councilDirectory.click()
  await openCouncil('Live round').click()
  const round = page.getByRole('region', { name: 'Council members and documents' })
  const bench = page.getByRole('region', { name: 'Council members', exact: true })
  await expect(bench.locator('figure')).toHaveCount(3)
  await expect(bench.locator('figcaption strong')).toHaveText(['Atlas', 'Gavel', 'Ward'])
  const seat = (await bench.locator('.face').first().boundingBox())!
  const firstMessage = (await page.locator('.transcript .entry').first().boundingBox())!
  if (seat.width < 60) throw Error('The wolves on the bench are not large.')
  if (firstMessage.y < seat.y + seat.height) throw Error('The chat does not sit under the bench.')
  await expect(bench.getByRole('meter', { name: 'Atlas temperature' })).toHaveText('45° Undecided▼ 25Refund path is unowned')
  await expect(bench.getByRole('meter', { name: 'Ward temperature' })).toHaveText('15° Cold')
  await expect(bench.getByRole('meter')).toHaveCount(2)
  await expect(round.locator('.council-average')).toHaveText('Council temperature 30° Cool')
  await expect(bench.locator('.council-murmur')).toHaveText([
    'Up next',
    'Waiting for every assessment',
    'Up next',
  ])
  await expect(round.getByRole('status')).toContainText('Assessing independently · 0 of 2 filed')
  await expect(round.locator('.council-actions button.primary')).toHaveCount(0)
  await more.press('Enter')
  await expect(action('Seat a delegate')).toBeDisabled()
  await page.keyboard.press('ArrowDown')
  await expect(action('Add GitHub issue')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(more).toBeFocused()

  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  await page.setViewportSize({ width: 720, height: viewport.height })
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    const toolbar = round.locator('.council-toolbar')
    await expect(toolbar.getByRole('status')).toBeVisible()
    await expect(toolbar.getByRole('combobox', { name: 'Session', exact: true })).toBeInViewport()
    await expect.poll(() => toolbar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await more.press('Enter')
    await expect(action('Add GitHub issue')).toBeInViewport()
    await page.keyboard.press('Escape')
    if (shots) await page.screenshot({ path: join(shots, `council-toolbar-${colorScheme}.png`) })
  }
  await page.emulateMedia({ colorScheme: null })
  await page.setViewportSize(viewport)
  await page.evaluate(() => document.getAnimations().forEach((a) => a.effect?.getComputedTiming().iterations === Infinity || a.finish()))
  if (shots) await page.screenshot({ path: join(shots, 'council-murmurs.png') })
  console.log('Every member shows a live murmur while the council assesses.')

  await councilDirectory.click()
  await page.getByRole('button', { name: 'New council', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'Create council' })
  const create = form.getByRole('button', { name: /^Create council/ })
  await form.getByPlaceholder('Acme CLI').fill('Launch readiness')
  await expect(create).toBeDisabled()
  for (const name of ['Brief', 'Atlas', 'Ward']) await form.getByText(name, { exact: true }).click()
  await expect(form.getByLabel('Lens for Brief')).toHaveValue('Legal and regulatory')
  await form.getByLabel('Lens for Ward').fill('Security')
  await form.locator('.council-seat', { hasText: 'Atlas' }).getByLabel('Chair').check()
  await expect
    .poll(() => form.locator('form').evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBe(0)
  if (shots) await page.screenshot({ path: join(shots, 'council-create.png') })
  await create.click()
  await expect(form).toHaveCount(0)
  await councilDirectory.click()
  await expect(openCouncil('Launch readiness')).toContainText('1 session')
  await expect(openCouncil('Launch readiness')).toHaveAttribute('aria-current', 'true')
  await expect(openCouncil('Payments review')).toContainText('2 sessions')
  await expect(openCouncil('Live round')).toBeVisible()
  if (shots) await page.screenshot({ path: join(shots, 'council-directory.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Agent details for Launch readiness' })).toBeVisible()
  const made = page.getByRole('region', { name: 'Council members and documents' })
  await expect(made.locator('li').first()).toContainText('Atlas')
  await expect(made.locator('li').first()).toContainText('Chair')
  await expect(made).toContainText('Security')
  await expect(made.getByRole('list', { name: 'Council documents' })).toHaveCount(0)
  if (shots) await page.screenshot({ path: join(shots, 'council-created.png') })
  console.log('A separate council is created from the directory with lenses and a chosen chair.')

  const seatFile = (approved: boolean) => ({
    name: 'council-seat-mattbot.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(
      [
        '---',
        'seat: MattBot',
        'represents: Matt Austin, Risk & Sourcing',
        'lens: Risk & sourcing (Matt)',
        'relationship: new',
        'approved_by_person: ' + approved,
        '---',
        '',
        '## Brief',
        'Risk acceptance path, vendor sourcing and procurement readiness.',
        '',
        '## Role',
        'You are MattBot, the Council delegate for Matt Austin. You never accept risk on his behalf.',
        '',
        '## Private notes',
        'Prefers a one-page risk summary.',
      ].join('\n'),
    ),
  })
  const chooseSeat = async (approved: boolean) => {
    await more.press('Enter')
    await page.keyboard.press('ArrowDown')
    await expect(action('Seat a delegate')).toBeFocused()
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.keyboard.press('Enter'),
    ])
    await chooser.setFiles(seatFile(approved))
  }
  await chooseSeat(false)
  await expect(page.getByRole('alert')).toContainText('has not approved this seat file')
  await page.getByRole('alert').getByRole('button', { name: 'Dismiss' }).click()
  await chooseSeat(true)
  await expect(made.locator('.council-roster li', { hasText: 'MattBot' })).toContainText('Risk & sourcing (Matt)')
  await expect(page.locator('.transcript')).toContainText('Seated MattBot, the Council delegate for Matt Austin')
  if (shots) await page.screenshot({ path: join(shots, 'council-seat.png') })
  console.log('A delegate seat file is refused until approved, then seated with its lens.')
  await draft.fill('Council composer send check')
  await send.click()
  await expect(page.locator('.transcript')).toContainText('Council composer send check')
  await expect(draft).toHaveValue('')
} finally {
  await app.close()
  rmSync(searchProject, { recursive: true, force: true })
  rmSync(profile, { recursive: true, force: true })
}
