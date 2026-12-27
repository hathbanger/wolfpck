import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { eventHub } from '../server/events.ts'
import type { Res } from '../server/http.ts'
import { readSnapshotSections, restoreSnapshotSections, type SectionSnapshotReply } from '../ui/snapshot-sections.ts'
import { readSnapshotTranscript, restoreSnapshotTranscript } from '../ui/snapshot-transcript.ts'
import { wolfpackd } from './fixtures/wolfpackd.ts'

function client() {
  const out: { id?: string; event: any }[] = []
  const res = Object.assign(new EventEmitter(), {
    writeHead() { return res },
    flushHeaders() {},
    end() { res.emit('close') },
    write(chunk: string) {
      const id = /^id: (.+)$/m.exec(chunk)?.[1]
      const data = /^data: (.+)$/m.exec(chunk)![1]
      out.push({ id, event: JSON.parse(data) })
      return true
    },
  })
  return { res: res as unknown as Res, out, notices: () => out.filter((m) => m.event.type === 'notice').map((m) => m.event.notice) }
}

test('a client that reconnects with Last-Event-ID receives the notices it missed, once', () => {
  const hub = eventHub(60_000)
  const a = client()
  hub.subscribe(a.res, { deviceId: 'desktop' })
  hub.notice({ type: 'notice', notice: 1 })
  const seen = a.out.at(-1)!.id
  a.res.end()

  hub.notice({ type: 'notice', notice: 2 })
  hub.notice({ type: 'notice', notice: 3 })
  hub.publish({ type: 'changed', pack: 'p', rev: 2 })

  const b = client()
  hub.subscribe(b.res, { deviceId: 'desktop', lastEventId: seen })
  assert.equal(b.out[0].event.type, 'hello')
  assert.deepEqual(b.notices(), [2, 3], 'only notices after the last seen one are replayed')
  assert.ok(!b.out.some((m) => m.event.type === 'changed'), 'changed is not replayed; hello triggers a resync instead')

  const c = client()
  hub.subscribe(c.res, { deviceId: 'desktop', lastEventId: b.out.at(-1)!.id })
  assert.deepEqual(c.notices(), [], 'a client that is up to date gets nothing again')
  hub.close()
})

test('notice replay ignores another server boot, a missing ID and expired notices', async () => {
  const hub = eventHub(60_000, { count: 2, ms: 50 })
  const a = client()
  hub.subscribe(a.res, { deviceId: 'desktop' })
  const start = a.out[0].id!
  for (const n of [1, 2, 3]) hub.notice({ type: 'notice', notice: n })

  const fresh = client()
  hub.subscribe(fresh.res, { deviceId: 'desktop' })
  assert.deepEqual(fresh.notices(), [], 'a first connection never announces history')

  const other = client()
  hub.subscribe(other.res, { deviceId: 'desktop', lastEventId: 'feedfacecafe.0' })
  assert.deepEqual(other.notices(), [], 'IDs from an earlier server are not replayed')

  const capped = client()
  hub.subscribe(capped.res, { deviceId: 'desktop', lastEventId: start })
  assert.deepEqual(capped.notices(), [2, 3], 'the buffer keeps only the newest notices')

  await new Promise((r) => setTimeout(r, 80))
  const late = client()
  hub.subscribe(late.res, { deviceId: 'desktop', lastEventId: start })
  assert.deepEqual(late.notices(), [], 'expired notices are not replayed')
  hub.close()
})

test('the Packs rail can read the directory with its counts while existing clients keep the flat response', { timeout: 30_000 }, async (t) => {
  const s = await wolfpackd(t)
  const id = await s.command<string>('createPack', { name: 'Before' })
  const loadRail = () => s.command('packNotificationCounts', { includeDirectory: true })
  assert.deepEqual(await s.command('packNotificationCounts'), { [id]: 0 })
  const before = await loadRail()
  assert.deepEqual(before, { counts: { [id]: 0 }, packs: await s.command('packs') })
  assert.equal(before.packs[0].name, 'Before')

  await s.command('editPack', { pack: id, edits: { name: { base: 'Before', value: 'After' } } })
  const after = await loadRail()
  assert.deepEqual(after, { counts: { [id]: 0 }, packs: await s.command('packs') })
  assert.equal(after.packs[0].name, 'After')
})

test('the event stream refuses unauthenticated clients and labels hello for resume', { timeout: 30_000 }, async (t) => {
  const s = await wolfpackd(t)
  assert.equal((await fetch(s.url + '/v1/events')).status, 401)
  assert.equal((await fetch(s.url + '/v1/events', { headers: { authorization: 'Bearer wrong' } })).status, 401)
  assert.equal((await fetch(s.url + '/v1/events', { headers: { 'last-event-id': 'x.1' } })).status, 401)

  const read = async (headers: Record<string, string> = {}) => {
    const res = await fetch(s.url + '/v1/events', { headers: { authorization: 'Bearer ' + s.token, ...headers } })
    assert.equal(res.status, 200)
    const reader = res.body!.getReader()
    const text = new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()
    return text
  }
  const hello = await read()
  const id = /^id: ([0-9a-f]{12}\.\d+)$/m.exec(hello)?.[1]
  assert.ok(id, 'hello carries an event ID the client can resume from')
  assert.match(hello, /"type":"hello"/)
  assert.match(await read({ 'last-event-id': id }), /"type":"hello"/)
})

test('a disconnect after reconnect hello does not acknowledge unreceived notices', t => {
  const hub = eventHub(60_000)
  t.after(() => hub.close())
  const first = client()
  hub.subscribe(first.res, { deviceId: 'desktop' })
  const lastEventId = first.out[0].id
  first.res.end()
  hub.notice({ type: 'notice', notice: 1 })
  hub.notice({ type: 'notice', notice: 2 })
  const interrupted = client()
  hub.subscribe(interrupted.res, { deviceId: 'desktop', lastEventId })
  assert.equal(interrupted.out[0].event.type, 'hello')
  const helloOnly = interrupted.out[0].id
  interrupted.res.end()
  const retried = client()
  hub.subscribe(retried.res, { deviceId: 'desktop', lastEventId: helloOnly })
  assert.deepEqual(retried.notices(), [1, 2])
})

test('Chief notices replay only on the current owner Desktop, without changing ordinary notices', t => {
  const hub = eventHub(60_000)
  t.after(() => hub.close())
  let owner = true
  const desktop = client(), shared = client(), downgraded = client()
  hub.subscribe(desktop.res, { deviceId: 'owner', desktop: true, chief: () => owner })
  const start = desktop.out[0].id
  hub.subscribe(shared.res, { deviceId: 'owner' })
  const chief = { type: 'chiefNotice', target: { pack: 'chief-pack', thread: 'chief-chat', event: 'reply' } }
  hub.chiefNotice(chief)
  hub.notice({ type: 'notice', notice: 'Anvil' })
  assert.deepEqual(desktop.out.filter(x=>x.event.type==='chiefNotice').map(x=>x.event), [chief])
  assert.deepEqual(shared.notices(), ['Anvil'])
  assert.ok(!shared.out.some(x=>x.event.type==='chiefNotice'))
  owner = false
  hub.subscribe(downgraded.res, { deviceId: 'owner', desktop: true, chief: () => owner, lastEventId: start })
  hub.chiefNotice(chief)
  assert.equal(desktop.out.filter(x=>x.event.type==='chiefNotice').length,1)
  assert.ok(!downgraded.out.some(x=>x.event.type==='chiefNotice'))
  assert.deepEqual(downgraded.notices(), ['Anvil'])
  owner = true
  const replay = client()
  hub.subscribe(replay.res, { deviceId: 'owner', desktop: true, chief: () => owner, lastEventId: desktop.out[1].id })
  assert.deepEqual(replay.out.slice(1).map(x=>x.event.type), ['notice', 'chiefNotice'])
})

test('external conversation changes only reach opted-in current admins and never replay guest activity', t => {
  const hub = eventHub()
  t.after(() => hub.close())
  const admin = client(), ordinary = client(), unauthorized = client()
  let allowed = true
  hub.subscribe(admin.res, { deviceId: 'owner', external: () => allowed })
  hub.subscribe(ordinary.res, { deviceId: 'desktop' })
  hub.subscribe(unauthorized.res, { deviceId: 'reader', external: () => false })
  const marker = { type: 'externalConversations' }
  assert.deepEqual(admin.out[1].event, marker)
  hub.externalChanged()
  assert.deepEqual(admin.out[2].event, marker)
  allowed = false
  hub.externalChanged()
  assert.equal(admin.out.length, 3)
  assert.equal(ordinary.out.length, 1)
  assert.equal(unauthorized.out.length, 1)
  const reconnect = client()
  hub.subscribe(reconnect.res, { deviceId: 'owner', external: () => true, lastEventId: admin.out[0].id })
  assert.deepEqual(reconnect.out.map(m => m.event), [{ type: 'hello' }, marker])
})

test('only an opted-in admin receives the external message stream handshake', { timeout: 30_000 }, async t => {
  const s = await wolfpackd(t)
  async function post(route: string, input: object, token?: string) {
    const response = await fetch(s.url + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
      body: JSON.stringify(input),
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  async function read(role: string, optIn: boolean) {
    const { code } = await post('/v1/pairing-codes', { role }, s.token)
    const { access } = await post('/v1/pair', { code, name: 'Chat energy fixture' })
    const response = await fetch(s.url + '/v1/events?presence=1' + (optIn ? '&external=1' : ''), {
      headers: { authorization: 'Bearer ' + access },
    })
    assert.equal(response.status, 200)
    const reader = response.body!.getReader()
    let text = ''
    while (!text.includes('desktopPresence')) {
      const part = await reader.read()
      if (part.done) break
      text += new TextDecoder().decode(part.value)
    }
    await reader.cancel()
    return text.includes('"type":"externalConversations"')
  }
  assert.equal(await read('viewer', true), false)
  assert.equal(await read('admin', false), false)
  assert.equal(await read('admin', true), true)
})

test('hiding a linked message invalidates external history after the command succeeds', { timeout: 30_000 }, async t => {
  const s = await wolfpackd(t)
  const pack = await s.command('createPack', { name: 'External history' })
  const { threads } = await s.command('snapshot', { pack })
  const thread = threads[0].id
  await s.command('message', { pack, thread, key: crypto.randomUUID(), text: 'History fixture' })
  const snapshot = await s.command('snapshot', { pack })
  const event = snapshot.events.find((row: { thread: string; kind: string; author: string }) =>
    row.thread === thread && row.kind === 'text' && row.author === 'owner')
  assert.ok(event)
  const stream = await fetch(s.url + '/v1/events?external=1', {
    headers: { authorization: 'Bearer ' + s.token }, signal: AbortSignal.timeout(10_000),
  })
  const reader = stream.body!.getReader()
  try {
    await s.command('messageVisibility', { pack, thread, id: event.id, visible: false })
    let text = ''
    while (!text.includes('"type":"externalHistory"')) {
      const part = await reader.read()
      assert.equal(part.done, false)
      text += new TextDecoder().decode(part.value)
    }
    const after = await s.command('snapshot', { pack })
    assert.equal(after.events.find((e: { id: string }) => e.id === event.id)?.hidden, 1)
  } finally { await reader.cancel() }
})


test('shipped clients stay current and opted-in windows recover from a missed update', { timeout: 30_000 }, async (t) => {
  const s = await wolfpackd(t)
  const pack = await s.command<string>('createPack', { name: 'Before' })
  const desktopHeaders = { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }
  const issue = await fetch(s.url + '/v1/pairing-codes', { method: 'POST', headers: desktopHeaders, body: '{}' })
  assert.equal(issue.status, 200)
  const { code } = await issue.json()
  const pairing = await fetch(s.url + '/v1/pair', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Fixture iPhone' }),
  })
  assert.equal(pairing.status, 200)
  const phone = await pairing.json()
  // Replay the request from the pre-change renderer and the Swift client's
  // normal window request (the path it also uses when /sync needs a refresh).
  const window = { pack, history: 'window' }
  const desktop = (extra: object) => s.command<SectionSnapshotReply>('snapshot', { ...window, ...extra })
  const ios = async (extra: object) => {
    const response = await fetch(s.url + '/v1/command', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${phone.token}`, 'user-agent': 'Wolfpack/1 CFNetwork/1' },
      body: JSON.stringify({ action: 'snapshot', args: { ...window, ...extra } }),
    })
    assert.equal(response.status, 200)
    return (await response.json()).result as SectionSnapshotReply
  }
  const oldDesktop = await desktop({ transcriptVersion: null })
  const transcript = readSnapshotTranscript(oldDesktop)!
  const oldPhone = await ios({})
  assert.ok(transcript)
  assert.equal(oldPhone.pack.name, 'Before')
  assert.equal(oldDesktop.pack.name, 'Before')
  assert.equal(oldPhone.sectionVersion, undefined)

  const first = await desktop({ sectionVersion: null })
  const base = readSnapshotSections(first, pack)!
  assert.ok(base)
  const rename = (before: string, value: string) => s.command('editPack', { pack, edits: { name: { base: before, value } } })
  await rename('Before', 'After')
  const desktopUpdate = await desktop({ rev: oldDesktop.rev, transcriptVersion: transcript.version })
  assert.equal(desktopUpdate.sectionPatch, undefined)
  assert.equal(restoreSnapshotTranscript(desktopUpdate, transcript)?.pack.name, 'After')
  const phoneUpdate = await ios({ rev: oldPhone.rev })
  assert.equal(phoneUpdate.sectionPatch, undefined)
  assert.equal(phoneUpdate.pack.name, 'After')

  const next = await desktop({ sectionVersion: base.version, rev: first.rev })
  assert.equal(next.sectionPatch?.base, base.version)
  assert.equal(Object.hasOwn(next.sectionPatch!.set, 'agents'), false, 'the unchanged roster is not retransmitted')
  assert.equal(restoreSnapshotSections(next, pack, base)?.pack.name, 'After')
  assert.equal(restoreSnapshotSections(next, pack), undefined, 'a client without the base cannot apply the patch')
  // Another device cannot borrow an otherwise valid base.
  const other = await ios({ sectionVersion: base.version, rev: first.rev })
  assert.equal(other.sectionPatch, undefined)
  assert.equal(other.pack.name, 'After')
  // This client does not get the next three windows; the server forgets its base.
  let previous = 'After'
  for (const value of ['Three', 'Four', 'Five']) {
    await rename(previous, value)
    await desktop({ sectionVersion: null })
    previous = value
  }
  const recovered = await desktop({ sectionVersion: base.version, rev: first.rev })
  assert.equal(recovered.sectionPatch, undefined)
  assert.equal(restoreSnapshotSections(recovered, pack)?.pack.name, 'Five')
  assert.ok(readSnapshotSections(recovered, pack))
})
