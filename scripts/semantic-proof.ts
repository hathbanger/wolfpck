// Real local embedding + managed Pi via the desktop. Uses only a disposable Pack.
import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Pack } from '../runtime/store.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-semantic-proof-'))
const pack = new Pack(join(profile, 'packs'), randomUUID(), 'Dispatch')
const model = process.env.WOLFPACK_PROOF_KNOWLEDGE_MODEL || 'qwen2.5:14b'
const marker = 'FROST-' + randomUUID().slice(0, 8)
const query = 'How do we keep medication cold during shipping?'
const source =
  'Insulated parcels carry temperature-sensitive pharmaceuticals in transit. Line each container with frozen gel packs. The dispatch label is ' +
  marker +
  '.'
const file = join(pack.knowledgeDir(), 'Field guide.md')
writeFileSync(file, source)
writeFileSync(
  join(pack.knowledgeDir(), 'Workshop.md'),
  'Tune violin strings in perfect fifths before the orchestra rehearsal.',
)
writeFileSync(
  join(pack.knowledgeDir(), 'Ledger.md'),
  'Invoices are reconciled by the finance team on Fridays.',
)
const dbPath = join(pack.dir, 'state.sqlite')
const id = pack.id
const thread = pack.agent('Vox', 'Research', 'V', { provider: 'ollama', model })
assert.equal(pack.knowledge.search(query).length, 0)
pack.db.close()
const bundle = process.env.WOLFPACK_APP
const launch = () =>
  _electron.launch({
    ...(bundle
      ? { executablePath: join(bundle, 'Contents/MacOS/Electron'), args: [] }
      : { args: [resolve('.')] }),
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      ...(bundle ? {} : { WOLFPACK_NODE: process.execPath }),
    },
  })
let app = await launch()
try {
  let page = await app.firstWindow()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  async function knowledge() {
    page.setDefaultTimeout(12000)
    await button('Chat with Vox').waitFor()
    await button('Workspace tools').click()
    await button('Knowledge').click()
    await page.getByLabel('Search shared notes').waitFor()
  }
  await knowledge()
  await page.getByLabel('Search shared notes').fill(query)
  await expect(page.getByText('No matches', { exact: true })).toBeVisible()
  await button('Search settings').click()
  await page
    .getByLabel('Search mode', { exact: true })
    .selectOption('nomic-embed-text:latest')
  await expect(page.getByText('3 notes indexed locally')).toBeVisible({
    timeout: 60000,
  })
  const result = () =>
    page
      .getByRole('navigation', { name: 'Shared notes' })
      .getByRole('button', { name: /Field guide/ })
  await expect(result()).toContainText(marker)
  await result().click()
  await expect(page.locator('.kb-preview')).toContainText(marker)
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await knowledge()
  await page.getByLabel('Search shared notes').fill(query)
  await expect(result()).toContainText(marker)
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    assert.equal(db.prepare('select count(*) n from tasks').get()!.n, 0)
    assert.equal(db.prepare('select count(*) n from segments').get()!.n, 0)
    const revision = db
      .prepare(
        "select d.id,d.head,v.hash from knowledge_docs d join knowledge_versions v on d.head=v.id where d.name='Field guide.md' and d.active=1",
      )
      .get()!
    const generation = db
      .prepare(
        'select g.model,g.dimensions,g.digest from search_settings s join search_generations g on g.id=s.published where s.target=s.published',
      )
      .get()!
    assert.equal(generation.dimensions, 768)
    console.log(
      'Packaged local search survived restart. Zero chat runs while indexing and browsing.',
      generation,
    )
    await button('Chat with Vox').click()
    const message = page.getByRole('textbox', { name: 'Message', exact: true })
    await message.fill(
      'Use knowledge_search with this exact query: "' +
        query +
        '". From the matching passage, give me the exact dispatch label.',
    )
    await message.press('Enter')
    await expect(
      page.locator('.entry-text .markdown').filter({ hasText: marker }).first(),
    ).toBeVisible({ timeout: 150000 })
    const citations = db
      .prepare('select manifest from segments')
      .all()
      .flatMap((s) => JSON.parse(String(s.manifest)).knowledge ?? [])
    assert(
      citations.some(
        (c) =>
          c.id === revision.id &&
          c.version === revision.head &&
          c.hash === revision.hash &&
          c.start === 0 &&
          c.end === source.length,
      ),
    )
    console.log(
      'Managed Pi / ' +
        model +
        ' returned the random label. Its segment recorded the current document, version, hash and semantic passage offsets.',
    )
    const resume = process.argv.includes('--resume')
    const updated = 'ICE-' + randomUUID().slice(0, 8)
    const lastSegment = () =>
      db
        .prepare(
          'select native,manifest from segments where thread=? order by rowid desc limit 1',
        )
        .get(thread)!
    const original = lastSegment().native
    async function followup() {
      const before = Number(
        db.prepare('select max(rowid) n from events').get()!.n,
      )
      await message.fill(
        'What is the exact current dispatch label from that shared note? If the source is no longer available, reply UNAVAILABLE. Plain text only.',
      )
      await message.press('Enter')
      const answer = () =>
        db
          .prepare(
            "select kind,json_extract(body,'$.text') text from events where rowid>? and thread=? and ((author not in ('owner','system') and kind='text') or kind='error') order by rowid desc limit 1",
          )
          .get(before, thread)
      await expect
        .poll(() => !!answer(), { timeout: 150000, intervals: [350, 700] })
        .toBe(true)
      const result = answer()!
      assert.equal(result.kind, 'text', String(result.text))
      return String(result.text)
    }
    writeFileSync(
      file,
      resume
        ? 'The current dispatch label is ' +
            updated +
            '. It replaces the earlier label.'
        : 'Ensembles rehearse overtures on Tuesdays.',
    )
    if (resume) {
      await button('Notes consulted').first().click()
      await expect(
        page.getByText('Field guide.md · Updated since this reply'),
      ).toBeVisible()
      const correction = await followup()
      assert(
        correction.includes(updated) && !correction.includes(marker),
        'Pi corrected label: ' + correction,
      )
      assert.notEqual(lastSegment().native, original)
      const currentRev = db
        .prepare('select head from knowledge_docs where id=?')
        .get(revision.id)!
      assert(
        JSON.parse(String(lastSegment().manifest)).knowledge.some(
          (s: { version: string }) => s.version === currentRev.head,
        ),
      )
      console.log(
        'Edited note: Pi started a fresh session, cited the new revision, and returned the replacement label.',
      )
      await page.evaluate(
        ({ pack, thread }) =>
          window.wolfpack.command('bind', {
            pack,
            thread,
            binding: { provider: 'codex-local', model: 'llama3.2:3b' },
          }),
        { pack: id, thread },
      )
      const continued = await followup()
      assert(
        continued.includes(updated) && !continued.includes(marker),
        'Codex continuation: ' + continued,
      )
    }
    const beforeRemoval = lastSegment().native
    const search = () =>
      page.evaluate(
        async ({ pack, query }) =>
          (window as any).wolfpack.command('knowledgeSearch', { pack, query }),
        { pack: id, query },
      )
    assert(
      !(await search()).some((v: { text: string }) => v.text.includes(marker)),
    )
    unlinkSync(file)
    assert(!(await search()).some((v: { id: string }) => v.id === revision.id))
    if (resume) {
      await expect(
        page.getByText('Field guide.md · No longer available').first(),
      ).toBeVisible({ timeout: 10000 })
      const answer = await followup()
      assert(
        /unavailable/i.test(answer) &&
          !answer.includes(updated) &&
          !answer.includes(marker),
        'Codex after deletion: ' + answer,
      )
      assert.notEqual(lastSegment().native, beforeRemoval)
      console.log(
        'Codex resumed the conversation with the corrected label, then started a clean session after deletion and reported UNAVAILABLE.',
      )
    }
    console.log(
      'External edit and deletion removed the original passage from live lookup.',
    )
  } finally {
    db.close()
  }
} catch (e) {
  console.error(
    (await (await app.firstWindow()).locator('main').ariaSnapshot()).slice(
      -2500,
    ),
  )
  throw e
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
