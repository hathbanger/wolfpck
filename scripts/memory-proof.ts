// Drives the real inspector in a disposable Pack. The optional model proof uses local Ollama.
import { _electron, expect } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { Pack } from '../runtime/store.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-memory-proof-'))
const exported = mkdtempSync(join(tmpdir(), 'wolfpack-memory-export-'))
const provider = process.env.WOLFPACK_MEMORY_PROVIDER
if (
  provider !== undefined &&
  provider !== 'ollama' &&
  provider !== 'codex-local'
)
  throw Error('Choose ollama or codex-local for this local proof')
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
      ...(bundle ? {} : { WOLFPACK_NODE: process.execPath }),
    },
  })
const id = randomUUID(),
  p = new Pack(join(profile, 'packs'), id, 'Studio')
const binding = {
  provider: provider ?? 'ollama',
  model: process.env.WOLFPACK_MEMORY_MODEL || 'llama3.2:3b',
} as const
const chat = p.agent('Alice', 'Lead', 'A', binding),
  bob = p.agent('Bob', 'Research', 'B', binding)
const member = p.one('select owner from threads where id=?', chat).owner
const directory = p.knowledgeDir(),
  dbPath = join(p.dir, 'state.sqlite')
p.db.close()
let app = await launch()
try {
  let page = await app.firstWindow()
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  const region = () => page.getByRole('region', { name: 'Private notebook' })
  const scan = (query: string) =>
    page.evaluate(
      async ({ id, query }) =>
        window.wolfpack.command('knowledgeSearch', { pack: id, query }),
      { id, query },
    )
  const snapshot = () =>
    page.evaluate((id) => window.wolfpack.command('snapshot', { pack: id }), id)
  async function details() {
    if (!(await region().isVisible())) {
      await btn('Chat with Alice').click()
      if (!(await region().isVisible())) await btn('Chat with Alice').click()
    }
    await region().waitFor()
  }
  async function turn() {
    await btn('Close agent details').click()
    const tx = page.getByRole('textbox', { name: 'Message', exact: true })
    const prior = (await snapshot()).events.length
    await tx.fill(
      'Read the exact current dispatch code from your private notebook. If the notebook is empty, reply EMPTY. Plain text only.',
    )
    await tx.press('Enter')
    let answer = ''
    await expect
      .poll(
        async () => {
          const newEvents = (await snapshot()).events.slice(prior)
          const error = newEvents.find((e: any) => e.kind === 'error')
          if (error) throw Error(error.body.text)
          answer =
            newEvents.find((e: any) => e.author === member && e.kind === 'text')
              ?.body.text ?? ''
          return !!answer
        },
        { timeout: 120000, intervals: [250, 500] },
      )
      .toBeTruthy()
    await details()
    return answer
  }
  await details()
  const old = 'MOSS-' + randomUUID().slice(0, 8),
    newer = 'WREN-' + randomUUID().slice(0, 8)
  await btn('Add private note').click()
  await region()
    .getByRole('textbox', { name: 'Private note', exact: true })
    .fill(old)
  await btn('Save private note').click()
  await expect(region().locator('.notebook-text')).toHaveText(old)
  assert.equal((await scan(old)).length, 0)
  if (provider) {
    const answer = await turn()
    assert(answer.includes(old), 'Initial notebook turn returned ' + answer)
  }
  // A second owner edit wins before this open draft saves.
  await btn('Edit private note').click()
  await region()
    .getByRole('textbox', { name: 'Private note', exact: true })
    .fill(newer)
  await page.evaluate(
    async ({ pack, member }) => {
      const v = await window.wolfpack.command('readMemory', {
        pack,
        id: member,
      })
      await window.wolfpack.command('saveMemory', {
        pack,
        id: member,
        base: v.head,
        text: 'Intervening edit',
      })
    },
    { pack: id, member },
  )
  await btn('Save private note').click()
  await expect(region().getByRole('alert')).toContainText('changed')
  await expect(region().getByRole('textbox')).toHaveValue(newer)
  await btn('Use current version as base').click()
  await btn('Save private note').click()
  await expect(region().locator('.notebook-text')).toHaveText(newer)
  if (provider) {
    const answer = await turn()
    assert(answer.includes(newer), 'Changed notebook turn returned ' + answer)
    assert(!answer.includes(old))
  }
  await region().getByRole('button', { name: 'Share a copy…', exact: true }).click()
  await page.getByLabel('Shared note title').fill('Dispatch')
  assert.equal((await scan(newer)).length, 0)
  await btn('Create shared copy').click()
  await expect(region().getByRole('status')).toContainText('Shared Dispatch.md')
  assert.equal(readFileSync(join(directory, 'Dispatch.md'), 'utf8'), newer)
  const shared = (await scan(newer))[0]
  const doc = await page.evaluate(
    ({ id, doc }) =>
      window.wolfpack.command('knowledgeDetail', { pack: id, id: doc }),
    { id, doc: shared.id },
  )
  assert.equal(doc.sharedFrom.name, 'Alice')
  await btn('Edit private note').click()
  await btn('Clear note').click()
  await btn('Add private note').waitFor()
  if (provider) {
    const answer = await turn()
    assert.match(answer, /empty/i)
    assert(!answer.includes(old) && !answer.includes(newer))
  }
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await details()
  await btn('Add private note').waitFor()
  await btn('Private note history').click()
  const versions = page.getByRole('combobox', { name: 'Private note version' })
  await versions.selectOption({ index: 3 })
  await expect(region().locator('.notebook-text')).toHaveText(old)
  // Stand in only for the operating system's destination picker. The export writes a real file.
  const target = join(exported, 'Archive.md')
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
  }, target)
  await btn('Export…').click()
  await expect(region().getByRole('status')).toHaveText('Exported Markdown')
  assert.equal(readFileSync(target, 'utf8'), old)
  assert.equal((await scan(old)).length, 0)
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const snaps = db
      .prepare(
        'select native,manifest from segments where thread=? order by rowid',
      )
      .all(chat)
    assert.equal(snaps.length, provider ? 3 : 0)
    if (provider) {
      assert.equal(new Set(snaps.map((s) => s.native)).size, 3)
      assert(
        snaps.every(
          (s) =>
            !String(s.manifest).includes(old) &&
            !String(s.manifest).includes(newer),
        ),
      )
      assert.equal(JSON.parse(String(snaps[2].manifest)).privateRevision, null)
    }
    assert.equal(
      db.prepare('select count(*) n from tasks where thread=?').get(bob)!.n,
      0,
    )
    assert.equal(db.prepare('select count(*) n from outbox').get()!.n, 0)
    assert.equal(
      db.prepare('select count(*) n from memory_publications').get()!.n,
      1,
    )
  } finally {
    db.close()
  }
  console.log(
    'Passed: inspector editing, stale-draft comparison, explicit shared copy, clearing, restart, version history and Markdown export.' +
      (provider
        ? ' Three real ' +
          provider +
          ' turns used three distinct native sessions and returned the old code, the new code, then EMPTY.'
        : ' No model turns.'),
  )
  if (provider && process.argv.includes('--team')) {
    const teamMarkers = ['PERS-' + randomUUID(), 'PERS-' + randomUUID()]
    await page.evaluate(
      async ({ pack, markers }) => {
        const { agents } = await window.wolfpack.command('snapshot', { pack })
        for (const [i, a] of agents.entries()) {
          const memory = await window.wolfpack.command('readMemory', {
            pack,
            id: a.id,
          })
          await window.wolfpack.command('saveMemory', {
            pack,
            id: a.id,
            base: memory.head,
            text: markers[i],
          })
        }
      },
      { pack: id, markers: teamMarkers },
    )
    await btn('Close agent details').click()
    const input = page.getByRole('textbox', { name: 'Message', exact: true })
    await input.fill(
      'Ask Bob: Suggest one short name for our linen notebook cover.',
    )
    await input.press('Enter')
    await expect
      .poll(
        async () => {
          const data = await snapshot()
          return data.consultations.some(
            (c: any) =>
              c.answer &&
              data.events.some(
                (e: any) =>
                  e.task === c.continuation &&
                  e.kind === 'text' &&
                  e.author === member,
              ),
          )
        },
        { timeout: 150000, intervals: [400, 750] },
      )
      .toBeTruthy()
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const rows = db.prepare('select body,state from outbox').all()
      assert(rows.length >= 4)
      const peer = db
        .prepare(
          'select s.manifest from segments s join threads h on h.id=s.thread where h.peer is not null',
        )
        .all()
      assert.equal(peer.length, 1)
      assert.equal(JSON.parse(String(peer[0].manifest)).privateRevision, null)
      const pairEvents = db
        .prepare(
          'select e.body from events e join threads h on h.id=e.thread where h.peer is not null',
        )
        .all()
      assert(pairEvents.length > 1)
      for (const marker of teamMarkers)
        assert(!JSON.stringify([rows, pairEvents]).includes(marker))
      assert(Number(db.prepare('select count(*) n from inbox').get()!.n) >= 2)
    } finally {
      db.close()
    }
    console.log(
      'Passed: a real teammate question, recipient reply and initiating-agent follow-up. Neither private marker appeared in the outbox or pair transcript.',
    )
  }
} catch (error) {
  // Report only structural evidence from this synthetic Pack.
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const segments = db
      .prepare(
        'select native,file,manifest from segments where thread=? order by rowid',
      )
      .all(chat)
    for (const s of segments) {
      const revision = JSON.parse(String(s.manifest)).privateRevision
      const record =
        revision &&
        db
          .prepare('select body from private_revisions where id=?')
          .get(revision)
      const messages = s.file
        ? readFileSync(String(s.file), 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l))
            .filter((m) => m.message?.role === 'user')
        : []
      console.error(
        JSON.stringify({
          session: s.native,
          revision,
          promptHasSavedText: record
            ? messages.some((m) => JSON.stringify(m).includes(record.body))
            : null,
          userMessages: messages.length,
        }),
      )
    }
  } finally {
    db.close()
  }
  throw error
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
  rmSync(exported, { recursive: true, force: true })
}
