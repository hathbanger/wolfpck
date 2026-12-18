import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { apiRoutes } from '../server/api.ts'
import { router, type Req, type Res } from '../server/http.ts'
import { messageReactionRows, messageReactionSchema, setMessageReaction } from '../runtime/message-reactions.ts'

const emoji = '👍'

test('chat reactions survive reopen, are retry-safe and are scoped to the authenticated device', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-reactions-'))
  const path = join(dir, 'pack.sqlite')
  let db = new DatabaseSync(path)
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  db.exec(`create table active_threads(id text, peer text);
    create table hidden_messages(event text);
    create table issue_build_chat(task text);
    create table issue_build_tasks(task text);
    create table events(id text primary key, thread text, task text, kind text, body text);
    insert into active_threads values('thread', null), ('other', null);
    insert into events values ('message','thread',null,'text','{"text":"Hello"}'),
      ('hidden','thread',null,'text','{"text":"Hidden"}'), ('task','thread',null,'status','{}');
    insert into hidden_messages values ('hidden');
    ${messageReactionSchema}`)
  const args = { pack: 'pack', thread: 'thread', event: 'message', emoji, present: true }
  assert.throws(() => setMessageReaction(db, { ...args, device: 'a' }), /Invalid message reaction/)

  let eventHidden = 0
  const api = router(apiRoutes({
    controlDeviceId: 'control',
    devices: {
      check: (id: string) => ['a', 'b', 'viewer'].includes(id)
        ? { device: { id, role: id === 'viewer' ? 'viewer' : 'member' } } : undefined,
      settings: () => ({ remote: false, lockdown: false }),
    },
    command: async (action: string, input: Record<string, unknown>) => {
      await Promise.resolve()
      if (action === 'setMessageReaction') return setMessageReaction(db, input)
      if (input.rev === 1) return { rev: 1, unchanged: true }
      return { pack: { id: 'pack' }, events: [{ id: 'message', hidden: eventHidden }, { id: 'older', hidden: 0 }],
        messageReactions: messageReactionRows(db) }
    },
  } as unknown as Parameters<typeof apiRoutes>[0]))
  const command = async (device: string, action: string, input: Record<string, unknown>) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ action, args: input }))]), {
      url: '/v1/command', method: 'POST', headers: { authorization: 'Bearer ' + device, 'content-type': 'application/json' },
    }) as unknown as Req
    let status = 0, body: any
    const res = { writeHead: (code: number) => { status = code }, end: (json: string) => { body = JSON.parse(json) } } as unknown as Res
    await api(req, res)
    return { status, body }
  }
  const write = (device: string, overrides: Record<string, unknown> = {}) => command(device, 'setMessageReaction', { ...args, ...overrides })
  const read = async (device: string) => (await command(device, 'snapshot', { pack: 'pack' })).body.result.messageReactions
  assert.equal((await write('viewer')).status, 403)
  assert.equal((await write('a', { thread: 'other' })).status, 400)
  assert.equal((await write('a', { event: 'hidden' })).status, 400)
  assert.equal((await write('a', { event: 'task' })).status, 400)
  assert.equal((await write('a', { emoji: 'bogus' })).status, 400)
  assert.equal((await write('a', { device: 'b' })).status, 200)
  assert.equal((await write('a')).status, 200)
  assert.deepEqual(await read('a'), [{ event: 'message', emoji, count: 1, mine: true }])
  assert.deepEqual(await read('b'), [{ event: 'message', emoji, count: 1, mine: false }])
  assert.equal((await write('b')).status, 200)
  db.close()
  db = new DatabaseSync(path)
  assert.deepEqual(await read('a'), [{ event: 'message', emoji, count: 2, mine: true }])
  assert.equal((await write('a', { present: false, device: 'b' })).status, 200)
  assert.equal((await write('a', { present: false })).status, 200)
  assert.deepEqual(await read('a'), [{ event: 'message', emoji, count: 1, mine: false }])
  assert.deepEqual(await read('b'), [{ event: 'message', emoji, count: 1, mine: true }])
  assert.deepEqual((await command('b', 'snapshot', { pack: 'pack', rev: 1 })).body.result, { rev: 1, unchanged: true })
  const baseline = (await command('b', 'snapshot', { pack: 'pack', transcriptVersion: null })).body.result
  assert.deepEqual(baseline.messageReactions, [{ event: 'message', emoji, count: 1, mine: true }])
  const base = { pack: 'pack', transcriptVersion: baseline.transcriptVersion }
  const viewer = (await command('a', 'snapshot', base)).body.result
  assert.equal(viewer.events, undefined)
  assert.deepEqual(viewer.messageReactions, [{ event: 'message', emoji, count: 1, mine: false }])
  eventHidden = 1
  const hidden = (await command('b', 'snapshot', base)).body.result
  assert.equal(hidden.events, undefined)
  assert.deepEqual(hidden.transcriptPatch.events, [{ id: 'message', hidden: 1 }])
  assert.deepEqual(hidden.messageReactions, [])
  const legacy = (await command('b', 'snapshot', { pack: 'pack' })).body.result
  assert.deepEqual(legacy.events, [{ id: 'message', hidden: 1 }, { id: 'older', hidden: 0 }])
  assert.equal(legacy.transcriptVersion, undefined)
})
