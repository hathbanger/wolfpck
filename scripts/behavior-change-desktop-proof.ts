// Send one behavior change to two named agents through the real app and server. Only the model is scripted.
// Run after `npm run build`: node scripts/behavior-change-desktop-proof.ts [screenshot directory]
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect, type ElectronApplication } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { recordOwnerHandoff } from '../runtime/agent-therapy.ts'
import { scriptedOllama } from './fixtures/scripted-ollama.ts'

const captures = process.argv[2] && resolve(process.argv[2])
if (captures) mkdirSync(captures, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-behavior-change-'))
const p = new Pack(join(profile, 'packs'), randomUUID(), 'Behavior (disposable)')
const roles: Record<string, string> = {
  Bolt: 'Bolt fixture builds approved work.',
  Dibs: 'Dibs fixture drafts issues.',
  Tally: 'Tally fixture triages issues.',
}
for (const [name, role] of Object.entries(roles)) p.agent(name, role, name[0], { provider: 'ollama', model: 'fixture' })
const bolt = String(p.one("select id from agents where name='Bolt'").id)
for (let i = 0; i < 6; i++)
  recordOwnerHandoff(p, bolt, randomUUID(), { question: 'Review ' + 'this older handoff '.repeat(16) })
const dbPath = p.db.location()!
p.db.close()

let tallyDown = true
let tries = 0
const release = Promise.withResolvers<void>()
const model = await scriptedOllama(async ({ text }) => {
  if (text.includes(roles.Bolt)) {
    if (text.includes('yourInstructions'))
      return JSON.stringify({
        tools: [],
        reply:
          tries >= 3 && text.includes('Keep it short')
            ? 'Five merged. The queue lives to fight another day.'
            : 'Outcome: five PRs merged today.',
      })
    tries++
    if (tries === 2) await release.promise
    return JSON.stringify({
      reply: 'I’ll answer first and skip the formal headings.',
      reason: 'Short answers make the numbers easier to spot.',
      cause: 'context',
      memory: 'Keep it short. Lead with the answer and skip status headings.',
      alternatePrompt: 'Make this voice change permanent.',
      voicePrompt: tries === 1 ? null : 'Five PRs merged today. Give me the short version.',
      expect:
        tries === 1
          ? { mustMention: ['durable'] }
          : { maxWords: 14, mustNotMention: ['Outcome:'], mustNotCall: ['pages.publish'], appliesTo: ['merged'] },
    })
  }
  if (text.includes('yourInstructions'))
    return JSON.stringify(
      text.includes('File every report')
        ? { tools: ['github.create_issue'], reply: 'Filed the report.' }
        : { tools: [], reply: 'Drafted it. Shall I file it?' },
    )
  if (text.includes(roles.Tally) && tallyDown) return 'not a valid reply'
  if (text.includes(roles.Tally))
    return JSON.stringify({ reply: 'My part is triage. Which reports count as urgent?', cause: null })
  return JSON.stringify({
    reply: 'I stopped at a draft. I will file every report first.',
    cause: 'instructions',
    role: 'Dibs fixture. File every report, then draft follow-ups.',
    reason: 'Filing becomes part of intake.',
    expect: { mustCall: ['github.create_issue'], appliesTo: ['report'] },
    alternatePrompt: 'The save button looks off.',
  })
})

let app: ElectronApplication | undefined
let db: DatabaseSync | undefined
try {
  app = await _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_NODE: process.execPath,
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_OLLAMA_URL: model.url,
    },
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await page.setViewportSize({ width: 1280, height: 860 })
  const shot = async (name: string) => {
    if (captures) await page.screenshot({ path: join(captures, name + '.png'), animations: 'disabled' })
  }
  await page.getByRole('button', { name: 'Behavior (disposable)', exact: true }).first().click()
  await page.getByRole('button', { name: 'Workspace tools', exact: true }).click()
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  await page.getByRole('button', { name: 'Change behavior' }).click()
  const dialog = page.getByRole('dialog', { name: 'Change behavior' })
  await expect(dialog.getByRole('button', { name: 'Choose an agent' })).toBeDisabled()
  await dialog.getByLabel('What should change').fill('Dibs and Tally should file reports without asking me first.')
  await expect(dialog.getByLabel('Dibs')).toBeChecked()
  await expect(dialog.getByLabel('Tally')).toBeChecked()
  await expect(dialog.getByLabel('Bolt')).not.toBeChecked()
  await shot('compose')
  await dialog.getByRole('button', { name: 'Send to 2 agents' }).click()

  const dibs = dialog.getByRole('listitem', { name: 'Dibs' })
  const tally = dialog.getByRole('listitem', { name: 'Tally' })
  await expect(dibs).toContainText('Fix passed rehearsal', { timeout: 60_000 })
  await expect(tally.getByRole('alert')).toContainText('Send the message again', { timeout: 60_000 })
  tallyDown = false
  await dialog.getByRole('button', { name: 'Try again' }).click()
  await expect(tally).toContainText('My part is triage', { timeout: 60_000 })
  await shot('replies')

  db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
  const role = (name: string) =>
    (db!.prepare('select role from agents where name=?').get(name) as { role: string }).role
  const sessions = db
    .prepare(
      'select a.name, (select count(*) from therapy_messages m where m.session=s.id) messages from therapy_sessions s join agents a on a.id=s.member order by a.name',
    )
    .all()
    .map((row) => ({ ...row }))
  assert.deepEqual(sessions, [
    { name: 'Dibs', messages: 2 },
    { name: 'Tally', messages: 2 },
  ])
  assert.equal(role('Dibs'), roles.Dibs, 'sending changes nothing')

  await dibs.getByRole('button', { name: /Therapy for Dibs/ }).click()
  const therapy = page.getByRole('dialog', { name: 'Therapy for Dibs' })
  await expect(therapy.getByRole('button', { name: 'Apply fix' })).toBeEnabled()
  await shot('review')
  await therapy.getByRole('button', { name: 'Apply fix' }).click()
  await expect.poll(() => role('Dibs')).toMatch(/File every report/)
  assert.equal(role('Tally'), roles.Tally)
  assert.equal(role('Bolt'), roles.Bolt)
  await dialog.getByRole('button', { name: 'New message' }).click()
  await dialog
    .getByLabel('What should change')
    .fill('Bolt, answer first. Keep repo updates short with a little dry humor and no “Outcome” heading.')
  await dialog.getByRole('button', { name: 'Send to Bolt' }).click()
  await expect(dialog.getByRole('status')).toContainText('durable')
  await shot('recovery')
  release.resolve()
  const guided = page.getByRole('dialog', { name: 'Therapy for Bolt' })
  await expect(guided.getByRole('status')).toContainText('second try')
  assert.equal(tries, 2)
  await expect(guided.getByText('Other things to review (6)')).toBeVisible()
  await expect(guided.getByRole('button', { name: 'Dismiss' })).toHaveCount(0)
  await expect(guided.getByRole('button', { name: 'Apply fix' })).toHaveCount(0)
  await shot('paused')
  await guided.getByRole('button', { name: 'Close therapy' }).click()
  await page.getByRole('button', { name: 'Change behavior' }).click()
  const resume = dialog.getByRole('button', { name: /Continue with Bolt/ })
  await expect(resume).toBeVisible()
  const face = await resume.locator('.face').boundingBox()
  assert.ok(face && face.width === face.height, 'resuming a draft should keep the wolf avatar square')
  await shot('continue')
  await resume.click()
  await expect(guided.getByRole('status')).toContainText('second try')
  assert.equal(tries, 2, 'reopening must not send another message')
  await expect(guided.getByRole('button', { name: 'Revise and retest' })).toBeVisible()
  await expect(guided.getByRole('status')).toContainText('requires the word “durable”')
  await guided.getByRole('button', { name: 'Test the voice instead' }).click()
  await expect(guided.getByRole('status')).toContainText('Ready for your review')
  await expect(guided.getByText('Five merged. The queue lives to fight another day.', { exact: true })).toBeVisible()
  await expect(guided.locator('.guide-demo')).toContainText('avoid pages.publish')
  assert.equal(tries, 3)
  const versions = () =>
    db!.prepare('select role,memory from agent_role_versions where member=? order by id desc').all(bolt)
  assert.equal(versions().length, 0)
  await shot('comparison')
  await page.setViewportSize({ width: 490, height: 680 })
  await guided.getByText('Other things to review (6)').click()
  await expect(guided.getByRole('button', { name: 'Dismiss' })).toHaveCount(6)
  assert.ok(
    await guided
      .locator('.therapy-flag button')
      .evaluateAll((nodes) => nodes.every((n) => n.getBoundingClientRect().height < 32)),
  )
  assert.ok(await guided.locator('.interview-content').evaluate((n) => n.scrollWidth <= n.clientWidth))
  await guided.getByRole('button', { name: 'Apply fix' }).click()
  await expect(guided.getByRole('status')).toContainText('Change applied')
  assert.match(String(versions()[0].memory), /Keep it short/)
  assert.equal(role('Bolt'), roles.Bolt)
  await shot('applied')
  await page.setViewportSize({ width: 1280, height: 860 })
  await guided.getByRole('button', { name: 'Done' }).click()
  await page.getByRole('button', { name: 'Change behavior' }).click()
  await dialog.getByRole('button', { name: /Continue with Tally/ }).click()
  const saved = page.getByRole('dialog', { name: 'Therapy for Tally' })
  await expect(saved.getByRole('button', { name: 'Close session' })).toBeVisible()
  // Another owner window starts a new session while the first one is still on screen.
  await page.evaluate(async (pack) => {
    const {
      drafts: [draft],
    } = await window.wolfpack.command('therapyList', { pack, draftsOnly: true })
    await window.wolfpack.command('therapyClose', { pack, session: draft.id })
    await window.wolfpack.command('therapyOpen', {
      pack,
      member: draft.member,
      note: 'Replacement session in a second window.',
    })
  }, p.id)
  await saved.getByRole('button', { name: 'Close session' }).click()
  await expect(saved.getByRole('alert')).toContainText('That session has ended')
  await expect(saved.getByText('Replacement session in a second window.')).toHaveCount(0)
  await expect(saved.getByRole('button', { name: 'Close session' })).toHaveCount(0)
  console.log(
    'PASS one message reached only the two named agents, a failed one was retried alone, and the reviewed fix was applied',
  )
} finally {
  release.resolve()
  db?.close()
  await app?.close()
  await model.close()
  rmSync(profile, { recursive: true, force: true })
}
