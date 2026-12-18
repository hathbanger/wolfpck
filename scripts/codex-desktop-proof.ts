// Real packaged/dev UI, synthetic account prompts, fresh Wolfpack profile.
import { _electron } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-account-ui-'))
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
      ...(process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}),
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_NODE: process.execPath,
    },
  })
let app = await launch()
try {
  let page = await app.firstWindow()
  await page.getByRole('button', { name: 'Create Pack', exact: true }).click()
  await page.getByLabel('Name', { exact: true }).fill('Account proof')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create Pack' })
    .click()
  await page.getByRole('heading', { name: 'Chat with DATBOI' }).waitFor()
  const pack = await page.locator('#pack-toggle').getAttribute('data-pack').then(id=>id!)
  await page.getByRole('button', { name: 'Chat actions' }).click()
  await page.getByRole('button', { name: 'Propose note', exact: true }).click()
  await page.getByLabel('Title', { exact: true }).fill('Earlier task')
  await page.getByLabel('Markdown', { exact: true }).fill('Draft note')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Save', exact: true })
    .click()
  await page.getByRole('button', { name: 'Deny', exact: true }).click()
  await page
    .getByRole('status')
    .filter({ hasText: 'Last task blocked' })
    .waitFor()
  const header = () =>
    page.locator('header.titlebar').getByRole('button', { name: / · / })
  await header().click()
  const picker = () => page.getByRole('dialog', { name: 'Choose a model' })
  await picker()
    .getByRole('button', { name: 'Codex account', exact: true })
    .click()
  const opt = picker().getByRole('radio').first()
  await opt.waitFor()
  const model = await opt.getAttribute('aria-label')
  await opt.check()
  await picker().getByRole('button', { name: 'Use model' }).click()
  await picker().waitFor({ state: 'hidden' })
  assert.equal(
    await header().getAttribute('aria-label'),
    'codex-account · ' + model,
  )
  const marker = 'Larch-' + randomUUID().slice(0, 8)
  async function turn(prompt: string, count: number) {
    await page.getByPlaceholder('Message DATBOI…').fill(prompt)
    await page.getByPlaceholder('Message DATBOI…').press('Enter')
    const deadline = Date.now() + 135000
    while (Date.now() < deadline) {
      const snap = await page.evaluate(
        (pack) => window.wolfpack.command('snapshot', { pack }),
        pack,
      )
      const error = snap.events.find((e: any) => e.kind === 'error')
      if (error) throw Error(error.body.text)
      if (
        snap.events.filter(
          (e: any) =>
            e.kind === 'text' &&
            e.author !== 'owner' &&
            e.body.text.includes(marker),
        ).length === count
      )
        return
      await new Promise((ok) => setTimeout(ok, 350))
    }
    throw Error('Timed out waiting for signed-in Codex reply ' + count)
  }
  await turn(
    'Remember the studio code ' + marker + '. Reply with only the code.',
    1,
  )
  await page.locator('.work-status').waitFor({ state: 'hidden' })
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await page.getByPlaceholder('Message DATBOI…').waitFor()
  await page.locator('.work-status').waitFor({ state: 'hidden' })
  assert.equal(
    await header().getAttribute('aria-label'),
    'codex-account · ' + model,
  )
  await turn('What was the studio code? Reply with only the code.', 2)
  await page.locator('.work-status').waitFor({ state: 'hidden' })
  const db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'), {
    readOnly: true,
  })
  try {
    const segments = db
      .prepare(
        "select native from segments where json_extract(binding,'$.provider')='codex-account' order by rowid",
      )
      .all()
    assert.equal(segments.length, 2)
    assert.equal(segments[0].native, segments[1].native)
    assert.equal(
      db.prepare('select sum(native_turns) as n from roots').get()!.n,
      2,
    )
    assert.equal(db.prepare('select count(*) as n from grants').get()!.n, 0)
    assert.equal(
      db.prepare("select count(*) as n from tasks where state='blocked'").get()!
        .n,
      1,
    )
    console.log(
      'PASS composer cleared the earlier blocked status after a successful turn and restart, preserving the blocked task',
    )
  } finally {
    db.close()
  }
  await page.getByRole('button', { name: 'Chat with Vox', exact: true }).click()
  assert.equal(
    await header().getAttribute('aria-label'),
    'ollama · llama3.2:3b',
  )
  console.log(
    'PASS live native conversation persisted and resumed after app restart',
  )
  writeFileSync(
    join(profile, 'packs', pack, '.env'),
    'OPENAI_API_KEY=sk-wolfpack-deliberately-invalid\nUNRELATED_TOKEN=hidden-fixture\n',
    { mode: 0o600 },
  )
  await header().click()
  await picker().getByRole('button', { name: 'OpenAI', exact: true }).click()
  await picker().getByRole('radio').first().check()
  await picker().getByRole('button', { name: 'Connect OpenAI' }).click()
  await page.getByText('OPENAI_API_KEY', { exact: true }).waitFor()
  await page.getByText('Unchecked', { exact: true }).waitFor()
  assert.equal(
    await page.getByText('UNRELATED_TOKEN', { exact: true }).count(),
    0,
  )
  await page.getByRole('button', { name: 'Check key', exact: true }).click()
  await page.getByText('Rejected', { exact: true }).waitFor({ timeout: 16000 })
  assert.equal(
    await page
      .getByRole('button', { name: 'Save OPENAI_API_KEY securely' })
      .count(),
    0,
  )
  console.log(
    'PASS explicit .env consent and live OpenAI rejection of an intentionally invalid fixture',
  )
  console.log(
    'PASS Codex account selected in the real picker, two replies across Electron restart, one native thread, two charged turns, zero vault grants, Vox binding preserved',
  )
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
  rmSync(profile + '.codex-work', { recursive: true, force: true })
}
