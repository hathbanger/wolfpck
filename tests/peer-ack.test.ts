import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import type { PackEnvelope } from '../runtime/pack-envelope.ts'
import { Pack } from '../runtime/store.ts'

const binding = { provider: 'ollama', model: 'peer-ack-fixture' } as const

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-peer-ack-'))
  const p = new Pack(dir, randomUUID(), 'Peer ACK fixture')
  const engine = new Engine(new Set([p]), async () => { throw Error('Unexpected broker call') })
  t.after(async () => {
    for (const peer of engine.peers.values()) (await peer).close()
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const sender = p.agent('Sender', 'Lead', 'S', binding)
  const receiver = p.agent('Receiver', 'Teammate', 'R', binding)
  const member = p.one('select owner from threads where id=?', receiver).owner
  const task = p.tx(() => p.message(sender, 'Read this handoff only once.', false, member))
  const row = (id: string) => p.one('select * from outbox where id=?', id)
  const question = p.one("select id,body from outbox where json_extract(body,'$.task')=?", task)
  const sent = JSON.parse(question.body) as PackEnvelope
  const sends: string[] = []
  for (const id of [sent.from, sent.to]) {
    const peer = await engine.peer(p, id)
    const send = peer.send.bind(peer)
    peer.send = (to, body) => {
      sends.push(body.id)
      return send(to, body)
    }
  }
  const identity = (id: string) => p.one('select peer from agents where id=?', id).peer as string
  const counts = () => ({
    inbox: p.one('select count(*) n from inbox where sender=? and id=?', identity(sent.from), sent.id).n,
    receivingEvents: p.one("select count(*) n from events where task=? and thread=? and json_extract(body,'$.message')=?", task, sent.thread, sent.id).n,
    sends: sends.filter(id => id === sent.id).length,
  })
  await engine.deliver(p, row(sent.id))
  await setImmediate()
  const ack = JSON.parse(p.one("select body from outbox where json_extract(body,'$.parent')=? and json_extract(body,'$.kind')='receipt'", sent.id).body) as PackEnvelope
  return { p, engine, sent, ack, row, identity, counts, sends }
}

test('a delayed peer ACK confirms one saved inbox delivery without replaying it', async t => {
  const { p, engine, sent, ack, row, counts, identity, sends } = await fixture(t)
  assert.deepEqual(counts(), { inbox: 1, receivingEvents: 1, sends: 1 })
  assert.equal(row(sent.id).state, 'awaiting_receipt')
  assert.equal(row(sent.id).confirmed_at, null)
  assert.equal(row(ack.id).state, 'queued')
  await engine.deliver(p, row(sent.id))
  assert.equal(row(sent.id).tries, 1)
  assert.deepEqual(counts(), { inbox: 1, receivingEvents: 1, sends: 1 })

  p.run('create table peer_ack_transitions(id text)')
  p.run(`create trigger count_peer_ack after update of state on outbox
    when old.state!='persisted' and new.state='persisted'
    begin insert into peer_ack_transitions values(new.id); end`)
  t.mock.method(Date, 'now', () => sent.expires + 1)
  await engine.deliver(p, row(sent.id))
  assert.equal(row(sent.id).state, 'expired')
  await engine.deliver(p, row(ack.id))
  await setImmediate()
  const confirmed = row(sent.id)
  assert.equal(confirmed.state, 'persisted')
  assert.ok(confirmed.confirmed_at > 0)
  assert.equal(row(ack.id).state, 'persisted')
  assert.deepEqual(sends, [sent.id, ack.id])

  p.receive(ack.to, identity(ack.from), ack)
  p.receive(ack.to, identity(ack.from), ack)
  assert.deepEqual(row(sent.id), confirmed)
  assert.equal(p.one('select count(*) n from peer_ack_transitions where id=?', sent.id).n, 1)
  assert.deepEqual(counts(), { inbox: 1, receivingEvents: 1, sends: 1 })
})

test('late ACK requires the exact inbox and does not override Pack scope, identity or stop', async t => {
  const { p, engine, sent, ack, row, counts, identity, sends } = await fixture(t)
  t.mock.method(Date, 'now', () => sent.expires + 1)
  const peer = identity(ack.from)
  const receive = () => p.receive(ack.to, peer, ack)
  const unconfirmed = () => {
    assert.equal(row(sent.id).state, 'awaiting_receipt')
    assert.equal(row(sent.id).confirmed_at, null)
  }
  assert.throws(() => p.receive(ack.to, peer, { ...ack, pack: randomUUID() }), /membership/)
  assert.throws(() => p.receive(ack.from, peer, ack), /membership/)
  assert.throws(() => p.receive(ack.to, identity(sent.from), ack), /membership/)
  assert.throws(() => p.receive(ack.to, peer, { ...ack, parent: randomUUID() }), /Unexpected message body/)
  assert.throws(() => p.receive(sent.to, identity(sent.from), sent), /Expired or stopped/)
  unconfirmed()

  p.run('delete from inbox where sender=? and id=?', identity(sent.from), sent.id)
  assert.throws(receive, /Unmatched receipt/)
  p.run('insert into inbox values(?,?)', peer, sent.id)
  assert.throws(receive, /Unmatched receipt/)
  await engine.deliver(p, row(ack.id))
  assert.equal(row(ack.id).state, 'expired')
  assert.deepEqual(sends, [sent.id])
  unconfirmed()

  p.run('insert into inbox values(?,?)', identity(sent.from), sent.id)
  p.run('update roots set cancelled=1 where id=?', sent.root)
  assert.throws(receive, /Expired or stopped/)
  unconfirmed()
  assert.deepEqual(counts(), { inbox: 1, receivingEvents: 1, sends: 1 })
})
