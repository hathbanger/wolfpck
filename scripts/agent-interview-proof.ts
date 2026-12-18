// Drive a real interview using a signed-in Codex account and a disposable Pack.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { frontierModel } from '../runtime/team-tailor.ts'
import { developmentElectron } from './mac-bundle.ts'

const root = mkdtempSync(join(tmpdir(), 'wolfpack-interview-desktop-'))
const profile = join(root, 'profile')
const id = randomUUID()
const p = new Pack(join(profile, 'packs'), id, 'Interview studio')
const role =
  'Review desktop UI behavior. Ask the owner for confirmation before starting each local check.'
const thread = p.agent('Rivet', role, 'R', {
  provider: 'codex-account',
  model: frontierModel,
})
const member = p.one('select owner from threads where id=?', thread).owner
p.event(thread, null, member, 'text', {
  text: 'Should I begin the local check?',
})
p.db.close()
const launch = () =>
  _electron.launch({
    executablePath: developmentElectron(),
    args: [resolve('.')],
    env: {
      ...process.env,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_NODE: process.execPath,
      WOLFPACK_TEST_WINDOW: 'hidden',
    },
  })
let app
try {
  app = await launch()
  let page = await app.firstWindow()
  await page.evaluate((id) => localStorage.setItem('pack', id), id)
  await page.reload()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  await button('Chat with Rivet').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Agent details' }).click()
  const tab = (name: string) => page.getByRole('tab', { name, exact: true })
  await expect(tab('Meet')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('textbox', { name: 'Role', exact: true })).toHaveCount(0)
  await tab('Work').click()
  await expect(page.getByRole('heading', { name: 'Completed shared work' })).toBeVisible()
  await tab('Edit').click()
  const description = page.getByRole('textbox', { name: 'Description', exact: true })
  await description.fill('An unsaved introduction')
  await tab('Setup').click()
  await expect(page.getByRole('heading', { name: 'Connections' })).toBeVisible()
  await tab('Setup').press('ArrowLeft')
  await expect(description).toHaveValue('An unsaved introduction')
  await tab('Edit').press('Home')
  await page.getByRole('button', { name: /^Interview Rivet/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Interview Rivet' })
  await dialog.getByRole('combobox').selectOption({ index: 1 })
  const input = dialog.getByRole('textbox', { name: 'Interview message' })
  await expect(input).toHaveValue(/Should I begin/)
  await input.fill(
    (await input.inputValue()) +
      '\nWhy did you ask me? Identify the specific instruction causing this. Discuss first, leave the draft unchanged for now.',
  )
  await button('Send interview message').click()
  await expect(dialog.locator('.interview-turn.agent')).toHaveCount(1, {
    timeout: 145000,
  })
  await expect(dialog.locator('.interview-turn.agent')).toContainText(
    /ask|confirm|permission/i,
  )
  await input.fill(
    'Update your role to start authorized local checks independently. Also record in your private notebook that my preferred test fixture is named Cedar. Preserve the desktop UI specialty.',
  )
  await button('Send interview message').click()
  await expect(dialog.locator('.interview-turn.agent')).toHaveCount(2, {
    timeout: 145000,
  })
  await button('Review proposed changes').click()
  const review = dialog.locator('.interview-field textarea')
  await expect(review).toHaveCount(2)
  const [newRole, newNote] = await Promise.all([
    review.nth(0).inputValue(),
    review.nth(1).inputValue(),
  ])
  assert.match(newNote, /Cedar/i)
  const db = new DatabaseSync(join(profile, 'packs', id, 'state.sqlite'), {
    readOnly: true,
  })
  try {
    const saved = () =>
      db.prepare('select role,memory from agents where id=?').get(member)!
    assert.equal(saved().role, role)
    assert.equal(saved().memory, '')
    await button('Apply changes').click()
    await expect(dialog).toHaveCount(0)
    assert.equal(saved().role, newRole)
    assert.equal(saved().memory, newNote)
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await button('Chat with Rivet').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Agent details' }).click()
    await tab('Edit').click()
    await expect(
      page.getByRole('textbox', { name: 'Role', exact: true }),
    ).toHaveValue(newRole)
    await button('Close agent details').click()
    const chat = page
      .getByPlaceholder('Message Rivet…')
      .or(page.getByPlaceholder('Message Rivet...'))
    await chat.fill(
      'In one sentence, which test fixture do I prefer and how will you start an authorized local UI check?',
    )
    await chat.press('Enter')
    await expect
      .poll(
        () =>
          db
            .prepare(
              "select json_extract(body,'$.text') as reply from events where thread=? and author=? and kind='text' order by rowid desc limit 1",
            )
            .get(thread, member)?.reply,
        { timeout: 150000 },
      )
      .toMatch(/Cedar/i)
    console.log(
      'Interview diagnosed the instruction, revised the role and notebook, and the agent used the saved context after restart.',
    )
  } finally {
    db.close()
  }
} finally {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
}
