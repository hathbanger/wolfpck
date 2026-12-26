import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { librarianAsk, librarianHistory } from '../runtime/librarian.ts'
import { destinations } from '../runtime/library-trips.ts'
import { roomReader } from '../runtime/watering-queue.ts'
import { pageRevision } from '../runtime/page-identity.ts'
import { Pack } from '../runtime/store.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { apiRoutes } from '../server/api.ts'
import { backups } from '../server/backup.ts'
import { devices } from '../server/devices.ts'
import { eventHub } from '../server/events.ts'
import { router } from '../server/http.ts'
import { interviewStore } from '../server/interviews/store.ts'
import { desktopRelay } from '../server/relay.ts'
import { fixtureBinding, tempDir } from './fixtures/pack.ts'

const errand =
  'Will you please go to the tide pool watering hole and see what you could learn and what we could bring back here.'

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-librarian-trips-'))
  const packs: Pack[] = []
  t.after(() => {
    for (const p of packs) p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const pack = (name: string, files: Record<string, string>) => {
    const home = join(dir, name.replaceAll(' ', '-'))
    mkdirSync(home)
    for (const [path, text] of Object.entries(files)) writeFileSync(join(home, path), text)
    const p = new Pack(join(dir, 'profile', 'packs'), randomUUID(), name)
    packs.push(p)
    p.run('update pack_workspace set homebase=?', home)
    p.run(
      "insert into kit_sources(id,kind,label,location,state,revision,indexed) values('repo','disk','Library',?,'ready','r1',1)",
      home,
    )
    return p
  }
  return { pack }
}

function remember(p: Pack, author: string, visibility: 'shared' | 'private', title: string, body: string) {
  const id = randomUUID()
  p.run('insert into kit_memory(id,author,visibility,head) values(?,?,?,1)', id, author, visibility)
  const columns = p.rows('pragma table_info(kit_versions)')
  const row: Record<string, unknown> = {
    memory: id,
    version: 1,
    title,
    body,
    kind: 'decision',
    state: 'active',
    at: Date.now(),
    author,
  }
  const used = columns.filter((c) => c.name in row || (c.notnull && c.dflt_value === null))
  p.run(
    `insert into kit_versions(${used.map((c) => c.name)}) values(${used.map(() => '?')})`,
    ...used.map((c) => (row[c.name] ?? (c.type === 'INTEGER' ? 0 : '')) as string | number),
  )
}

function room(p: Pack, posts: [string, string][]) {
  const thread = p.agent('Fermi', 'Alpha', 'F', fixtureBinding)
  const member = p.one('select owner from threads where id=?', thread).owner
  const { page } = wateringHoleCommand(p, { action: 'open' }, 'device') as { page: string }
  const revision = pageRevision(JSON.parse(p.one('select body from pages where token=?', page).body), member)
  for (const [question, answer] of posts) {
    const request = randomUUID()
    p.run(
      'insert into page_dialogue(page,reader,request,member,question,answer,started) values(?,?,?,?,?,?,?)',
      page,
      roomReader,
      request,
      member,
      question,
      answer,
      Date.now(),
    )
    p.run(
      'insert into page_turns(page,reader,request,revision,speaker) values(?,?,?,?,?)',
      page,
      roomReader,
      request,
      revision,
      'Guest',
    )
  }
  return { member, page }
}

type Asked = {
  question: string
  thisPack?: string
  visited?: unknown[]
  sources: { id: number; title: string; evidence: string }[]
}
const answering =
  (seen: Asked[], cite: (asked: Asked) => number[]) => async (input: { prompt: string; system: string }) => {
    const asked = JSON.parse(input.prompt) as Asked
    seen.push(asked)
    return {
      id: randomUUID(),
      text: JSON.stringify({ answer: 'I went.', notes: '', next: [], sources: cite(asked) }),
      draft: undefined,
    }
  }

test('the owner can send the Librarian to another Pack’s room, memories and documents', async (t) => {
  const { pack } = fixture(t)
  const home = pack('Harbor', { 'README.md': '# Harbor\n\nLoad boats from the terminal.' })
  const tidePool = pack('Tide Pool', { 'README.md': '# Tide Pool\n\nSmash two ideas together and keep the sparks.' })
  const { member } = room(tidePool, [['What works?', 'Two reviewers argue opposite sides before a vote.']])
  remember(tidePool, member, 'shared', 'Opposing reviewers', 'Pair a skeptic with a believer.')
  remember(tidePool, member, 'private', 'Private worry', 'Nobody should carry this home.')

  const seen: Asked[] = []
  const all = (asked: Asked) => asked.sources.map((s) => s.id)
  const [exchange] = await librarianAsk(
    home,
    { id: randomUUID(), question: errand },
    answering(seen, all),
    undefined,
    undefined,
    [tidePool],
  )

  const text = JSON.stringify(seen[0].sources)
  assert.equal(seen[0].thisPack, 'Harbor')
  assert.deepEqual(seen[0].visited, [{ pack: 'Tide Pool', room: 'read', library: 'read' }])
  for (const found of ['argue opposite sides', 'Pair a skeptic', 'keep the sparks', 'Load boats from the terminal'])
    assert.ok(text.includes(found), found)
  assert.ok(!text.includes('Nobody should carry this home'))

  const brought = exchange.sources.filter((s) => s.title.startsWith('Tide Pool: '))
  assert.ok(brought.some((s) => s.title === 'Tide Pool: Watering Hole'))
  assert.ok(brought.every((s) => s.kind === 'connection' && s.paths.length === 0))
  assert.deepEqual(librarianHistory(home)[0].sources, exchange.sources)

  await librarianAsk(
    home,
    { id: randomUUID(), question: 'What else did they say?' },
    answering(seen, () => [0]),
    undefined,
    undefined,
    [tidePool],
  )
  assert.ok(JSON.stringify(seen[1].sources).includes('argue opposite sides'))
})

test('without the owner’s reach the Librarian stays home', async (t) => {
  const { pack } = fixture(t)
  const home = pack('Harbor', { 'README.md': '# Harbor\n\nLoad boats from the terminal.' })
  const tidePool = pack('Tide Pool', { 'README.md': '# Tide Pool\n\nKeep the sparks.' })
  room(tidePool, [['What works?', 'Two reviewers argue opposite sides.']])
  const seen: Asked[] = []
  await librarianAsk(
    home,
    { id: randomUUID(), question: errand },
    answering(seen, () => [0]),
  )
  assert.equal(seen[0].visited, undefined)
  assert.ok(!JSON.stringify(seen[0]).includes('opposite sides'))
})

test('a closed room is reported and the rest of the Pack is still read', async (t) => {
  const { pack } = fixture(t)
  const home = pack('Harbor', { 'README.md': '# Harbor\n\nLoad boats from the terminal.' })
  const tidePool = pack('Tide Pool', { 'README.md': '# Tide Pool\n\nKeep the sparks.' })
  const { page } = room(tidePool, [['What works?', 'Two reviewers argue opposite sides.']])
  wateringHoleCommand(tidePool, { action: 'close', page }, 'device')
  const seen: Asked[] = []
  await librarianAsk(
    home,
    { id: randomUUID(), question: errand },
    answering(seen, () => [0]),
    undefined,
    undefined,
    [tidePool],
  )
  assert.deepEqual(seen[0].visited, [{ pack: 'Tide Pool', room: 'closed', library: 'read' }])
  const text = JSON.stringify(seen[0].sources)
  assert.ok(text.includes('Keep the sparks'))
  assert.ok(!text.includes('opposite sides'))
})

test('only a question about another Pack starts a trip', (t) => {
  const { pack } = fixture(t)
  const tidePool = pack('Tide Pool', {}),
    workshop = pack('Workshop', {})
  const others = [tidePool, workshop]
  const go = (question: string, keys: string[] = [], previous: string[] = []) =>
    destinations(question, others, keys, previous)
  assert.deepEqual(go(errand), [tidePool])
  assert.deepEqual(go('What does tide-pool do about reviews?'), [tidePool])
  assert.deepEqual(go('Go learn from the Workshop pack'), [workshop])
  assert.deepEqual(go('What can we borrow from the other packs?'), others)
  assert.deepEqual(go('Is the workshop flag on by default?'), [])
  assert.deepEqual(go('How do retries work?'), [])
  assert.deepEqual(go('Go deeper on reviewers', [`pack/${tidePool.id}/room`]), [tidePool])
  assert.deepEqual(go('What else did they say?', [], [`pack/${workshop.id}/work`]), [workshop])
  assert.deepEqual(go('How do retries work?', [], [`pack/${workshop.id}/work`]), [])
})

test('the server decides who can send the Librarian, whatever the client claims', async (t) => {
  const root = tempDir(t)
  const registry = devices(':memory:')
  const control = registry.add('control')
  const admin = registry.add('iPhone', 'admin'),
    member = registry.add('Teammate', 'member')
  const travels: unknown[] = []
  const serve = router(
    apiRoutes({
      version: 'test',
      started: 0,
      backup: backups(root),
      devices: registry,
      controlDeviceId: control.id,
      events: eventHub(),
      relay: desktopRelay(() => undefined),
      interviews: interviewStore(join(root, 'interviews')),
      resume: () => {},
      publicUrl: () => 'https://pages.example',
      health: () => 'ready',
      command: async (_action, input) => {
        travels.push((input as Record<string, unknown>).librarianTravels)
        return []
      },
    }),
  )
  const server = createServer(serve).listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  t.after(() => {
    server.close()
    registry.close()
  })
  for (const { token } of [control, admin, member]) {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/command`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'librarianAsk',
        args: { pack: randomUUID(), question: errand, librarianTravels: token === member.token },
      }),
    })
    assert.equal(response.status, 200)
  }
  assert.deepEqual(travels, [true, true, false])
})
