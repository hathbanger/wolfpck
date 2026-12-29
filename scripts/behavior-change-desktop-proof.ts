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
const dbPath = p.db.location()!
p.db.close()

let tallyDown = true
const model = await scriptedOllama(({ text }) => {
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
  console.log(
    'PASS one message reached only the two named agents, a failed one was retried alone, and the reviewed fix was applied',
  )
} finally {
  db?.close()
  await app?.close()
  await model.close()
  rmSync(profile, { recursive: true, force: true })
}
