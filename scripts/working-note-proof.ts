// Real desktop, fresh Pack, synthetic notes. The optional account leg uses Codex's existing login.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { accountModels } from '../runtime/codex-account.ts'
const provider = process.argv.includes('--account')
  ? 'codex-account'
  : process.argv.includes('--codex-local')
    ? 'codex-local'
    : 'ollama'
if (provider === 'codex-account')
  process.env.WOLFPACK_CODEX_ACCOUNT_HOME ??=
    process.env.CODEX_HOME || join(homedir(), '.codex')
const model =
  provider === 'codex-account'
    ? (await accountModels())[0].id
    : provider === 'ollama'
      ? 'qwen2.5:14b'
      : 'llama3.2:3b'
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-working-note-'))
const exportFolder = mkdtempSync(join(tmpdir(), 'wolfpack-working-export-'))
const p = new Pack(join(profile, 'packs'), randomUUID(), 'Field team')
const chat = p.agent('Vox', 'Research', 'V', { provider, model })
const member = p.one('select owner from threads where id=?', chat).owner
p.agent('DATBOI', 'Engineering', 'D', { provider, model })
const dbPath = join(p.dir, 'state.sqlite'),
  folder = p.knowledgeDir()
p.db.close()
const marker = 'MINT-' + randomUUID().slice(0, 8),
  replacement = 'PLUM-' + randomUUID().slice(0, 8)
const bundle = process.env.WOLFPACK_APP
const launch = () =>
  _electron.launch({
    ...(bundle
      ? {
          executablePath: join(resolve(bundle), 'Contents/MacOS/Electron'),
          args: [],
        }
      : { args: [resolve('.')] }),
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      ...(process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}),
      ...(bundle ? {} : { WOLFPACK_NODE: process.execPath }),
    },
  })
let app = await launch()
const db = new DatabaseSync(dbPath, { readOnly: true })
try {
  let page = await app.firstWindow()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const work = () =>
    page.getByRole('region', { name: 'Working note', exact: true })
  const msg = () => page.getByRole('textbox', { name: 'Message', exact: true })
  async function openDetails() {
    if (!(await work().isVisible())) {
      await button('Chat with Vox').click()
      const details = button('Agent details for Vox')
      if ((await details.getAttribute('aria-expanded')) !== 'true') await details.click()
      await page.getByRole('tab', { name: 'Setup' }).click()
    }
    await work().waitFor()
  }
  async function send(text: string) {
    const before = Number(
      db.prepare('select coalesce(max(rowid),0) n from events').get()!.n,
    )
    await msg().fill(text)
    await msg().press('Enter')
    let reply = ''
    await expect
      .poll(
        () => {
          const e = db
            .prepare(
              "select kind,json_extract(body,'$.text') text from events where thread=? and rowid>? and ((kind='text' and author=?) or kind='error') order by rowid desc limit 1",
            )
            .get(chat, before, member)
          if (e?.kind === 'error') throw Error(String(e.text))
          reply = String(e?.text ?? '')
          return !!reply
        },
        { timeout: 150000, intervals: [500, 1000] },
      )
      .toBe(true)
    return reply
  }
  await button('Chat with Vox').waitFor()
  if (provider === 'ollama') {
    await send(
      'Call save_working_note to privately save this next step: Verify the dispatch label ' +
        marker +
        ' on Friday. Then confirm briefly.',
    )
  } else {
    await button('Chat actions').click()
    await button('Update working note').click()
    await expect(msg()).toHaveValue('/note ')
    const reply = await send(
      '/note Keep this next step in one short sentence: Verify the dispatch label ' +
        marker +
        ' on Friday.',
    )
    assert.equal(reply, 'Updated my working note.')
  }
  await openDetails()
  const body = work().locator('.notebook-text')
  await expect(body).toContainText(marker)
  await expect(work().locator('.notebook-credit')).toContainText('Vox')
  const original = await body.innerText()
  assert.equal(db.prepare('select count(*) n from knowledge_docs').get()!.n, 0)
  assert.equal(db.prepare('select count(*) n from working_writes').get()!.n, 1)
  await work().getByRole('button', { name: 'Share a copy…' }).click()
  await work().getByLabel('Shared note title').fill('Dispatch')
  await work().getByRole('button', { name: 'Create shared copy' }).click()
  await expect(work().getByRole('status')).toContainText('Shared Dispatch.md')
  assert.equal(readFileSync(join(folder, 'Dispatch.md'), 'utf8'), original)
  await work().getByRole('button', { name: 'Edit working note' }).click()
  await work()
    .getByRole('textbox', { name: 'Working note', exact: true })
    .fill('Current dispatch label: ' + replacement + '.')
  await work().getByRole('button', { name: 'Save working note' }).click()
  await expect(body).toContainText(replacement)
  await work().getByRole('button', { name: 'Working note history' }).click()
  const first = db.prepare('select revision from working_writes').get()!
    .revision
  await work().getByLabel('Working note version').selectOption(String(first))
  await expect(body).toContainText(marker)
  const insideProfile = join(folder, 'Export.md')
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
  }, insideProfile)
  await work().getByRole('button', { name: 'Export…' }).click()
  await expect(work().getByRole('alert')).toContainText('outside Wolfpack')
  assert(!existsSync(insideProfile))
  const exported = join(exportFolder, 'Selected revision.md')
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
  }, exported)
  await work().getByRole('button', { name: 'Export…' }).click()
  await expect(work().getByRole('status')).toHaveText('Exported Markdown')
  assert.equal(readFileSync(exported, 'utf8'), original)
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await button('Chat with Vox').waitFor()
  await button('Chat actions').click()
  await page.getByLabel('Start a new task', { exact: true }).check()
  await msg().click()
  const reply = await send(
    'From your current private working note, give just the exact current dispatch label. Plain text only.',
  )
  assert(
    reply.includes(replacement) && !reply.includes(marker),
    'Current-note answer: ' + reply,
  )
  assert.equal(
    db.prepare('select count(distinct root) n from tasks').get()!.n,
    2,
  )
  assert.equal(db.prepare('select count(*) n from outbox').get()!.n, 0)
  assert.equal(
    db
      .prepare('select count(distinct native) n from segments where thread=?')
      .get(chat)!.n,
    2,
  )
  assert.equal(readFileSync(join(folder, 'Dispatch.md'), 'utf8'), original)
  console.log(
    'Passed packaged working-note flow with',
    provider,
    model,
    '— agent write, owner inspection, version history, explicit pinned Markdown publication, owner edit, restart and fresh-task recall.',
  )
} finally {
  db.close()
  await app.close()
  rmSync(profile, { recursive: true, force: true })
  rmSync(exportFolder, { recursive: true, force: true })
  rmSync(profile + '.codex-work', { recursive: true, force: true })
}
