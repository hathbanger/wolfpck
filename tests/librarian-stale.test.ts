import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { enableCleanup, staleSignals } from '../runtime/library-cleanup.ts'
import { librarianAsk, librarianQuestions, topics } from '../runtime/librarian.ts'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'

test('stale signals find links and code paths to missing files and documents nothing links to', () => {
  const disk = new Set(['runtime', 'runtime/engine.ts', 'docs', 'docs/guide.md', 'docs/old.md', 'docs/lonely.md', 'README.md', 'docs/README.md'])
  const files = new Map<string, string>([
    ['README.md', 'See the [guide](docs/guide.md) and the [old notes](docs/old.md).'],
    ['docs/guide.md', [
      'Start in `runtime/engine.ts`, then `runtime/scheduler.ts`.',
      'The build writes `dist/console.html`. Example apps live in `src/app.ts`.',
      'Read the [removed page](removed.md#setup) and [the old notes](old.md).',
      'Link a note with `[design direction](Direction.md)`.',
    ].join('\n')],
    ['docs/old.md', 'Nothing points here except the README.'],
    ['docs/lonely.md', 'Nobody links to me.'],
    ['docs/README.md', 'An index page.'],
  ])
  const s = staleSignals(files, (p) => disk.has(p), (p) => p === 'runtime' || p === 'docs')
  assert.deepEqual(s.deadReferences, [
    { doc: 'docs/guide.md', target: 'docs/removed.md' },
    { doc: 'docs/guide.md', target: 'runtime/scheduler.ts' },
  ])
  assert.deepEqual(s.orphans, ['docs/lonely.md'])
})

test('a cleanup review hands the Librarian verified dead references and weak orphan leads', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-stale-review-'))
  const home = join(dir, 'home'), base = join(dir, 'profile', 'packs')
  mkdirSync(home)
  const p = new Pack(base, randomUUID(), 'Harbor')
  const w = createWorkshop(base, new Set([p]), developmentCheckout)
  t.after(() => {
    w.db.close()
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  p.run('update pack_workspace set homebase=?', home)
  installSkillTables(w)
  enableCleanup(p)
  for (const [path, body] of Object.entries({
    'runtime/engine.ts': 'export {}',
    'README.md': '# Harbor\n\nRead the [runbook](docs/runbook.md).',
    'docs/runbook.md': '# Runbook\n\nThe scheduler lives in `runtime/scheduler.ts` next to `runtime/engine.ts`.',
    'docs/forgotten.md': '# Forgotten\n\nA page from an earlier design.',
  })) {
    mkdirSync(dirname(join(home, path)), { recursive: true })
    writeFileSync(join(home, path), body)
  }
  let prompt: any, system = ''
  await librarianAsk(p, { id: randomUUID(), question: 'What is stale?', cleanup: true }, async (input) => {
    prompt = JSON.parse(input.prompt)
    system = input.system
    return { id: randomUUID(), text: JSON.stringify({ answer: '1. **Point the runbook at the real scheduler.**', sources: [] }), draft: undefined }
  })
  assert.deepEqual(prompt.staleSignals.deadReferences, [{ doc: 'docs/runbook.md', target: 'runtime/scheduler.ts' }])
  assert.deepEqual(prompt.staleSignals.orphans, ['docs/forgotten.md'])
  assert.match(system, /deadReferences/)
  assert.match(prompt.documentationReview, /no longer exists/)
  const plain = await librarianAsk(p, { id: randomUUID(), question: 'Where does the scheduler live?' }, async (input) => {
    assert.equal(JSON.parse(input.prompt).staleSignals, undefined)
    return { id: randomUUID(), text: JSON.stringify({ answer: 'Nowhere you can open.', sources: [] }), draft: undefined }
  })
  assert.equal(plain.at(-1)!.answer, 'Nowhere you can open.')
})

test('the question deck includes lateral hunches across areas of the project', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-hunches-'))
  const home = join(dir, 'home')
  mkdirSync(join(home, 'docs'), { recursive: true })
  mkdirSync(join(home, 'ios'), { recursive: true })
  writeFileSync(join(home, 'docs', 'relay.md'), '# Relay\n\nPeers retry delivery with backoff and record a receipt.')
  writeFileSync(join(home, 'ios', 'README.md'), '# iPhone\n\nThe app refreshes tokens and retries a request once.')
  const p = new Pack(join(dir, 'profile', 'packs'), randomUUID(), 'Harbor')
  p.run('update pack_workspace set homebase=?', home)
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.ok((topics as readonly string[]).includes('Hunches'))
  const deck = await librarianQuestions(p, async (input) => {
    assert.match(input.system, /For Hunches, think laterally/)
    const data = JSON.parse(input.prompt)
    assert.deepEqual([...new Set(data.sources.map((s: { area: string }) => s.area))].sort(), ['docs', 'ios'])
    return { id: randomUUID(), text: JSON.stringify({ questions: [
      { text: 'Do Relay and the iPhone retry for the same reason?', topic: 'Hunches', sources: [0, 1] },
      { text: 'How does a Relay receipt get recorded?', topic: 'How it works', sources: [0] },
    ] }), draft: undefined }
  })
  assert.equal(deck[0].topic, 'Hunches')
})
