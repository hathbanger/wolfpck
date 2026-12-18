// Exercise the owner's private-chat teaching example and a reversible removal in a disposable Pack.
import { _electron, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-relay-ui-'))
const bundle = process.env.WOLFPACK_APP
const launch = () =>
  _electron.launch({
    args: bundle ? [] : [resolve('.')],
    ...(bundle
      ? { executablePath: join(bundle, 'Contents/MacOS/Electron') }
      : {}),
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_NODE: process.execPath,
      ...(process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}),
    },
  })
let app = await launch()
try {
  let page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  await button('Create Pack').click()
  await page.getByLabel('Name', { exact: true }).fill('Relay studio')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create Pack' })
    .click()
  await page.getByRole('heading', { name: 'Chat with DATBOI' }).waitFor()
  const pack = await page.locator('#pack-toggle').getAttribute('data-pack').then(id=>id!)
  await page.evaluate(async (pack) => {
    const s = await window.wolfpack.command('snapshot', { pack })
    for (const a of s.agents) {
      const name = a.name === 'DATBOI' ? 'Joey' : 'Pablo'
      await window.wolfpack.command('profile', {
        pack,
        id: a.id,
        name,
        avatar: name[0],
        role: 'Studio member',
        memory: '',
      })
    }
  }, pack)
  await button('Chat with Pablo').click()
  await page
    .locator('header.titlebar')
    .getByRole('button', { name: / · / })
    .click()
  const picker = page.getByRole('dialog', { name: 'Choose a model' })
  await picker
    .getByRole('button', { name: 'Codex account', exact: true })
    .click()
  await picker.getByRole('radio', { name: 'gpt-6.2-sol', exact: true }).check()
  await picker.getByRole('button', { name: 'Use model' }).click()
  await picker.waitFor({ state: 'hidden' })
  const phrase = 'hello from the otherside ' + randomUUID().slice(0, 8)
  const send = async (agent: string, text: string) => {
    const field = page.getByPlaceholder('Message ' + agent + '…')
    await field.fill(text)
    await field.press('Enter')
  }
  await send(
    'Pablo',
    'yo pablo, im going to tell you a message. if you\'re asked for it, give the message. the message is:\n\n"' +
      phrase +
      '"',
  )
  await button('Stop sharing').waitFor()
  await send('Pablo', 'Are you here? Reply briefly.')
  await expect
    .poll(
      async () => {
        const s = await page.evaluate(
          (pack) => window.wolfpack.command('snapshot', { pack }),
          pack,
        )
        return (
          s.tasks.some(
            (t: any) =>
              t.input === 'Are you here? Reply briefly.' &&
              t.state === 'completed',
          ) && s.roots.some((r: any) => r.native_turns === 1)
        )
      },
      { timeout: 150000 },
    )
    .toBe(true)
  console.log(
    'PASS the owner taught a new literal in Pablo’s personal chat, and the signed-in native runtime answered a separate chat turn',
  )
  await button('Chat with Joey').click()
  const request = 'please message pablo and ask him for "the message"'
  await send('Joey', request)
  const excerpt = () =>
    page.locator('.entry-text:not(.mine) .markdown').filter({ hasText: phrase })
  await excerpt().waitFor({ timeout: 110000 })
  assert((await excerpt().innerText()).includes(phrase))
  await page.getByRole('button', { name: 'Heard back from Pablo' }).click()
  await page.getByRole('heading', { name: 'Joey & Pablo' }).waitFor()
  await page
    .getByText('Could you share "the message"?', { exact: true })
    .waitFor()
  await page.getByText(phrase, { exact: true }).waitFor()
  assert.equal(await page.locator('.contribution').count(), 0)
  await button('Close chat').click()
  const before = await page.evaluate(
    (pack) => window.wolfpack.command('snapshot', { pack }),
    pack,
  )
  assert.equal(before.outbox.length, 4)
  const id = before.agents.find((a: any) => a.name === 'Pablo').id
  const privateThread = before.threads.find(
    (h: any) => h.owner === id && !h.peer,
  ).id
  console.log(
    'PASS the exact owner-approved words came back over the real peer transport and opened the pair conversation',
  )
  await button('Pack menu').click()
  await page.locator('#workspace-tools').getByRole('button',{name:'Network',exact:true}).click()
  const network=page.getByRole('region',{name:'Network activity'})
  await expect(network.locator('.home-stat').filter({hasText:'Peers online'}).locator('strong')).toHaveText('2')
  await network.getByLabel('Filter delivery history').selectOption('receipt')
  await network.getByRole('button',{name:/Open conversation between/}).first().click()
  await expect(button('Close chat')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(network).toBeVisible()
  await expect(network.getByLabel('Filter delivery history')).toHaveValue('receipt')
  console.log('PASS live peer endpoints, confirmed receipt navigation, and Escape restores the originating network filter')
  async function confirmDialog() {
    await button('Chat with Pablo').click({ button: 'right' })
    await page
      .getByRole('menu', { name: 'Pablo' })
      .getByRole('menuitem', { name: 'Delete…' })
      .click()
    return page.getByRole('dialog', { name: 'Delete Pablo?' })
  }
  await (await confirmDialog()).getByRole('button', { name: 'Cancel' }).click()
  assert(await button('Chat with Pablo').isVisible())
  await (
    await confirmDialog()
  )
    .getByRole('button', { name: 'Delete Pablo' })
    .click()
  await button('Chat with Pablo').waitFor({ state: 'hidden' })
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  await button('Chat with Joey').waitFor()
  assert.equal(await button('Chat with Pablo').count(), 0)
  const db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'), {
    readOnly: true,
  })
  try {
    assert.equal(
      db.prepare('select count(*) n from agents where id=?').get(id)?.n,
      1,
    )
    assert.equal(
      db
        .prepare('select count(*) n from segments where thread=?')
        .get(privateThread)?.n,
      1,
    )
    assert.equal(
      db
        .prepare(
          'select count(*) n from owner_relays where member=? and payload=?',
        )
        .get(id, phrase)?.n,
      1,
    )
  } finally {
    db.close()
  }
  await button('Settings').click()
  await page.getByRole('tab', {name: 'Agents'}).click()
  await page.locator('.agent-archive summary').click()
  await button('Restore').click()
  await button('Chat with Pablo').click()
  await button('Stop sharing').waitFor()
  assert.equal(
    (await page.getByText(phrase, { exact: false }).count()) > 0,
    true,
  )
  await button('Chat with Joey').click()
  await send('Joey', request)
  await excerpt().nth(1).waitFor({ timeout: 110000 })
  assert((await excerpt().nth(1).innerText()).includes(phrase))
  await button('Chat with Pablo').click()
  await button('Stop sharing').click()
  await page
    .getByText('Stopped sharing this saved reply.', { exact: true })
    .waitFor()
  console.log(
    'PASS Cancel kept Pablo, Delete hid him across restart, and Restore recovered his original thread, native segment, and shareable message. A new instruction delivered a second reply.',
  )
} catch (error) {
  const page = await app.firstWindow()
  console.error((await page.locator('main').ariaSnapshot()).slice(-4000))
  throw error
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
  rmSync(profile + '.codex-work', { recursive: true, force: true })
}
