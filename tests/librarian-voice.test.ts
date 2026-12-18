import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { librarianAsk, librarianHistory, nextQuestions, setupLibrarian, type LibraryNext } from '../runtime/librarian.ts'
import { Pack } from '../runtime/store.ts'

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-librarian-voice-'))
  const home = join(dir, 'home')
  mkdirSync(home)
  writeFileSync(join(home, 'handoffs.md'), '# Handoffs\n\nA handoff waits in the outbox until the teammate reconnects, then resumes with the same request id.')
  writeFileSync(join(home, 'relay.md'), '# Relay\n\nPeers retry delivery with backoff and record a receipt when the message lands.')
  const p = new Pack(join(dir, 'profile', 'packs'), randomUUID(), 'Harbor')
  p.run('update pack_workspace set homebase=?', home)
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { p, home }
}

const reply = (body: Record<string, unknown>) => async () => ({ id: randomUUID(), text: JSON.stringify(body), draft: undefined })

test('the Librarian answers short, keeps the receipts in notes and leaves four questions to click', async (t) => {
  const { p } = fixture(t)
  let system = ''
  const next: LibraryNext[] = [
    { kind: 'wild', text: 'Do receipts and request ids rhyme on purpose?' },
    { kind: 'deeper', text: 'What happens if the outbox fills up?' },
    { kind: 'tidy', text: 'Which retry notes contradict each other?' },
    { kind: 'sideways', text: 'How does Relay decide to back off?' },
  ]
  const chat = await librarianAsk(p, { id: randomUUID(), question: 'What happens to a handoff when a teammate goes offline?' }, async (input) => {
    system = input.system
    return reply({
      answer: 'It waits. The outbox is patient in a way people rarely are.',
      notes: '- The handoff stays queued.\n- It resumes with the same request id.',
      next,
      sources: [0],
    })()
  })
  for (const phrase of ['ride-or-die', 'grey', 'cats', 'exactly four `next` questions', '`deeper`', '`sideways`', '`tidy`', '`wild`', 'never in what the sources establish'])
    assert.ok(system.includes(phrase), phrase)
  assert.equal(chat[0].answer, 'It waits. The outbox is patient in a way people rarely are.')
  assert.match(chat[0].notes, /same request id/)
  assert.deepEqual(chat[0].next.map((q) => q.kind), ['deeper', 'sideways', 'tidy', 'wild'])
  assert.deepEqual(librarianHistory(p)[0].next, chat[0].next)
})

test('missing or repeated next questions are filled from the deck without repeating what was asked', async (t) => {
  const { p, home } = fixture(t)
  setupLibrarian(p)
  p.run('insert into librarian_decks values(?,?,?)', home, 'old', JSON.stringify([
    { text: 'What happens to a handoff when a teammate goes offline?', topic: 'How it works', keys: ['doc/handoffs.md'] },
    { text: 'Which handoffs use the old queue?', topic: 'How it works', keys: ['doc/handoffs.md', 'doc/removed.md'] },
    { text: 'How do handoffs and Relay connect?', topic: 'Explore connections', keys: ['doc/handoffs.md', 'doc/relay.md'] },
    { text: 'Where do receipts get recorded?', topic: 'How it works', keys: ['doc/handoffs.md'] },
    { text: 'Do handoff retries share Relay’s assumptions?', topic: 'Hunches', keys: ['doc/handoffs.md', 'doc/relay.md'] },
  ]))
  const chat = await librarianAsk(p, {
    id: randomUUID(), question: 'What happens to a handoff when a teammate goes offline?', keys: ['doc/handoffs.md'],
  }, reply({
    answer: 'It waits.',
    next: [
      { kind: 'deeper', text: 'What happens to a handoff when a teammate goes offline?' },
      { kind: 'tidy', text: 'Which retry notes contradict each other?', sources: [0, 0, 99] },
      { kind: 'unrecognized', text: 'Is this entry still usable?' },
    ],
    sources: [],
  }))
  assert.equal(chat[0].notes, '')
  assert.deepEqual(chat[0].next, [
    { kind: 'deeper', text: 'Where do receipts get recorded?', keys: ['doc/handoffs.md'] },
    { kind: 'sideways', text: 'How do handoffs and Relay connect?', keys: ['doc/handoffs.md', 'doc/relay.md'] },
    { kind: 'tidy', text: 'Which retry notes contradict each other?', keys: ['doc/handoffs.md'] },
    { kind: 'wild', text: 'Do handoff retries share Relay’s assumptions?', keys: ['doc/handoffs.md', 'doc/relay.md'] },
  ])
})

test('a reply without suggestions offers four sourced directions without another model turn', async (t) => {
  const { p } = fixture(t)
  let calls = 0
  const chat = await librarianAsk(p, {
    id: randomUUID(), question: 'What happens to a handoff when a teammate goes offline?',
    keys: ['doc/handoffs.md'],
  }, async () => {
    calls++
    return reply({ answer: 'It waits.', sources: [0] })()
  })

  assert.equal(calls, 1)
  assert.deepEqual(chat[0].next.map((q) => q.kind), ['deeper', 'sideways', 'tidy', 'wild'])
  assert.deepEqual(chat[0].next.map((q) => q.keys), [
    ['doc/handoffs.md'], ['doc/handoffs.md', 'doc/relay.md'],
    ['doc/handoffs.md'], ['doc/handoffs.md', 'doc/relay.md'],
  ])
  assert.deepEqual(librarianHistory(p)[0].next, chat[0].next)
})

test('next questions keep one of each kind first and never exceed four', () => {
  const asked = ['Old question?']
  const picked = nextQuestions([
    { kind: 'wild', text: 'Wild one?' },
    { kind: 'deeper', text: 'Deep one?' },
    { kind: 'deeper', text: 'Deep two?' },
    { kind: 'sideways', text: 'old question' },
    { kind: 'tidy', text: 'Tidy one?' },
    { kind: 'sideways', text: 'Side one?' },
  ], asked, [])
  assert.deepEqual(picked.map((q) => q.text), ['Deep one?', 'Side one?', 'Tidy one?', 'Wild one?'])
  assert.deepEqual(nextQuestions([], asked, [
    { kind: 'deeper', text: 'Deep one?' }, { kind: 'deeper', text: 'Deep two?' },
  ]), [{ kind: 'deeper', text: 'Deep one?' }])
  assert.deepEqual(nextQuestions([], asked, []), [])
})

test('conversations saved before the new voice still load', (t) => {
  const { p, home } = fixture(t)
  p.db.exec(`CREATE TABLE librarian_chat(home TEXT NOT NULL,id TEXT NOT NULL,question TEXT NOT NULL,answer TEXT NOT NULL DEFAULT '',sources TEXT NOT NULL DEFAULT '[]',PRIMARY KEY(home,id))`)
  p.run('insert into librarian_chat(home,id,question,answer) values(?,?,?,?)', home, randomUUID(), 'Old?', 'An older, longer answer.')
  const [old] = librarianHistory(p)
  assert.equal(old.answer, 'An older, longer answer.')
  assert.equal(old.notes, '')
  assert.deepEqual(old.next, [])
})
