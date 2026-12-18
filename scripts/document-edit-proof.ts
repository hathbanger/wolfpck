// Disposable Pack, signed-in Codex, two real peers and a fresh reader session.
import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Pack } from '../runtime/store.ts'
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-document-proof-'))
const seed = new Pack(join(profile, 'packs'), randomUUID(), 'Editorial')
const pack = seed.id,
  binding = process.env.WOLFPACK_EDIT_MODEL
    ? { provider: 'ollama' as const, model: process.env.WOLFPACK_EDIT_MODEL }
    : { provider: 'codex-account' as const, model: 'gpt-6.2-sol' }
const lead = seed.agent('Kiki', 'Editor', 'K', binding)
const chosen = 'Tideglass-' + randomUUID().slice(0, 6)
seed.agent(
  'Greg',
  'Naming specialist. For the camera recommend your preferred product name exactly as written: ' +
    chosen,
  'G',
  binding,
)
seed.agent('Sam', 'Fact checker', 'S', binding)
const file = join(seed.knowledgeDir(), 'Launch brief.md'),
  database = join(seed.dir, 'state.sqlite')
const original =
  '# Launch brief\n\nProduct: a compact underwater camera.\nWorking name: undecided.\n'
const ownerLine = '\nLaunch market: reef survey teams.\n'
writeFileSync(file, original)
seed.db.close()
const bundle = process.env.WOLFPACK_APP
const launch = () =>
  _electron.launch({
    ...(bundle
      ? { executablePath: join(bundle, 'Contents/MacOS/Electron'), args: [] }
      : { args: [resolve('.')] }),
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      ...(process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}),
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_NODE: process.execPath,
    },
  })
const db = new DatabaseSync(database, { readOnly: true })
let app = await launch()
try {
  let page = await app.firstWindow()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  async function send(agent: string, txt: string) {
    const input = page.getByPlaceholder('Message ' + agent + '…')
    await input.fill(txt)
    await input.press('Enter')
  }
  await button('Chat with Kiki').click()
  await send('Kiki', 'Kiki, ask Greg for a name and update the launch brief.')
  await expect
    .poll(() => db.prepare('select count(*) n from document_requests').get()?.n)
    .toBe(1)
  writeFileSync(file, original + ownerLine)
  const card = () => page.getByRole('region', { name: 'Document edit' })
  await card().waitFor({ timeout: 180000 })
  await expect(card().getByLabel('Added lines')).toContainText(chosen)
  await expect(
    page.locator('.entry-text:not(.mine) .markdown').last(),
  ).toContainText(chosen)
  assert.equal(readFileSync(file, 'utf8'), original + ownerLine)
  await button('Heard back from Greg').click()
  await expect(page.getByRole('heading', { name: 'Kiki & Greg' })).toBeVisible()
  await expect(page.locator('.entry-text .markdown').last()).toContainText(
    chosen,
  )
  assert.equal(
    db.prepare("select count(*) n from outbox where state='persisted'").get()
      ?.n,
    4,
  )
  console.log(
    'PASS live agent advice, distinct author reply, four persisted peer envelopes, original owner edit preserved.',
    binding.provider,
    binding.model,
  )
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await button('Chat with Kiki').click()
  await card().getByRole('button', { name: 'Review changes' }).click()
  const merged = original.replace('undecided', chosen) + ownerLine
  await expect(card().getByLabel('Markdown to save')).toHaveValue(
    /reef survey teams/,
  )
  await card().getByLabel('Markdown to save').fill(merged)
  await card().getByRole('button', { name: 'Save reviewed edit' }).click()
  await expect(card()).toContainText('Edit saved')
  assert.equal(readFileSync(file, 'utf8'), merged)
  const revision = db
    .prepare(
      "select d.head,d.id from knowledge_docs d join knowledge_versions v on v.id=d.head join operations o on o.id=v.source where d.name='Launch brief.md' and o.state='completed' and o.kind='note.edit'",
    )
    .get()!
  assert(revision)
  await card().getByRole('button', { name: 'Open shared note' }).click()
  await expect(page.locator('.kb-preview')).toContainText(chosen)
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await button('Chat with Sam').click()
  await send(
    'Sam',
    'Use the available knowledge search tool in the Knowledge Vault for "Launch brief". What is the exact working name in the current brief? Give its complete identifier.',
  )
  await expect(
    page.locator('.entry-text:not(.mine) .markdown').last(),
  ).toContainText(chosen, { timeout: 160000 })
  await button('Notes consulted').last().click()
  await expect(
    page.getByText(/Launch brief\.md · Current/).last(),
  ).toBeVisible()
  const citations = db
    .prepare(
      "select s.manifest from segments s join tasks t on t.id=s.task join agents a on a.id=t.owner where a.name='Sam'",
    )
    .all()
    .flatMap((s) => JSON.parse(String(s.manifest)).knowledge ?? [])
  assert(
    citations.some((r) => r.id === revision.id && r.version === revision.head),
  )
  assert.equal(db.prepare('select count(*) n from outbox').get()?.n, 4)
  assert.equal(
    db.prepare("select count(*) n from operations where kind='note.edit'").get()
      ?.n,
    1,
  )
  console.log(
    'PASS reviewed merge after restart and one saved revision. Fresh reader recovered',
    chosen,
    'with citation',
    revision.head,
    'in Pack',
    pack,
    'from thread',
    lead,
  )
} catch (error) {
  const page = await app.firstWindow()
  console.error((await page.locator('main').ariaSnapshot()).slice(-2600))
  console.error(
    db
      .prepare(
        "select kind,substr(json_extract(body,'$.text'),1,180) text from events order by rowid desc limit 8",
      )
      .all(),
  )
  throw error
} finally {
  await app.close()
  db.close()
  rmSync(profile, { recursive: true, force: true })
  rmSync(profile + '.codex-work', { recursive: true, force: true })
}
