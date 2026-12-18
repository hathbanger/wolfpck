import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { exited, launch } from './fixtures/wolfpackd.ts'

test('attachment recovery reads only the original session and conversation; no receipt is not a rejection', { timeout: 25000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-attachment-receipt-'))
  const pack = crypto.randomUUID(), otherPack = crypto.randomUUID()
  const p = new Pack(join(root, 'packs'), pack, 'Attachment receipt fixture')
  const q = new Pack(join(root, 'packs'), otherPack, 'Other attachment Pack')
  const binding = { provider: 'ollama', model: 'fixture' } as const
  const thread = p.agent('Receiver', 'Synthetic agent', 'R', binding)
  const otherThread = p.agent('Other', 'Other agent', 'O', binding)
  const foreignThread = q.agent('Other Pack', 'Other agent', 'P', binding)
  p.db.close(); q.db.close()
  let server = launch(root)
  async function stop() {
    if (server.child.exitCode !== null || server.child.signalCode !== null) return
    const done = exited(server.child)
    server.child.kill('SIGTERM')
    await done
  }
  t.after(async () => { await stop(); rmSync(root, { recursive: true, force: true }) })
  async function post(path: string, value: unknown, credential?: string) {
    const { port } = await server.listening
    const token = credential ?? readFileSync(join(root, 'server/control.token'), 'utf8').trim()
    return fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST', headers: { authorization: ['Bearer', token].join(' '), 'content-type': 'application/json' },
      body: JSON.stringify(value), signal: AbortSignal.timeout(6000),
    })
  }
  async function result(action: string, args: object, credential?: string, path = '/v1/command') {
    const r = await post(path, { action, args }, credential)
    const data = await r.json()
    assert.equal(r.status, 200, JSON.stringify(data))
    return data.result
  }
  async function pair(role: string) {
    const { code } = await (await post('/v1/pairing-codes', { role })).json()
    const { access, id } = await (await post('/v1/pair', { code, name: role }, '')).json()
    return { access: access as string, id: id as string }
  }
  const sender = await pair('member'), stranger = await pair('member'), viewer = await pair('viewer')
  const scope = { pack, thread, key: crypto.randomUUID() }
  const files = [{ name: 'synthetic.txt', bytes: Buffer.from('exact attachment bytes').toString('base64') }]
  const original = { ...scope, caption: 'Synthetic caption receipt', send: true, composerSendReceipt: true, files }
  const missing = { status: 'unconfirmed' }
  const status = (args: object, token = sender.access) => result('attachmentSendStatus', args, token)
  assert.deepEqual(await status(scope), missing)
  // A retry can reach the host first and fail while the original is still in transit.
  const invalidFiles = [{ ...files[0], name: 'invalid.pdf' }]
  assert.equal((await result('attachFiles', { ...original, files: invalidFiles, attachmentRetry: true }, sender.access)).composerSend, 'rejected-before-acceptance')
  assert.deepEqual(await status(scope), missing)
  assert.equal(await result('attachFiles', original, sender.access), scope.key)
  const committed = { status: 'accepted', key: scope.key }
  assert.deepEqual(await status(scope), committed)
  assert.deepEqual(await status({ ...scope, thread: otherThread }), missing)
  assert.deepEqual(await status({ ...scope, pack: otherPack, thread: foreignThread }), missing)
  assert.ok(sender.id)
  assert.deepEqual(await status({ ...scope, attachmentSession: sender.id }, stranger.access), missing)
  assert.equal((await post('/v1/command', { action: 'attachmentSendStatus', args: scope }, viewer.access)).status, 403)
  const rejected = { ...scope, key: crypto.randomUUID() }
  const failed = await result('attachFiles', { ...original, ...rejected, files: invalidFiles }, sender.access)
  assert.equal(failed.composerSend, 'rejected-before-acceptance')
  assert.deepEqual(await status(rejected), { status: 'rejected', message: failed.message })
  assert.deepEqual(await result('attachFiles', { ...original, ...rejected, attachmentRetry: true }, sender.access), failed)
  await stop()
  server = launch(root)
  await result('deploymentDrain', { mode: 'begin' }, undefined, '/v1/desktop/command')
  assert.deepEqual(await status(scope), committed)
  assert.deepEqual(await status(rejected), { status: 'rejected', message: failed.message })
  const { port } = await server.listening
  const control = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const revoked = await fetch(`http://127.0.0.1:${port}/v1/devices/${sender.id}`, {
    method: 'DELETE', headers: { authorization: ['Bearer', control].join(' ') }, signal: AbortSignal.timeout(6000),
  })
  assert.equal(revoked.status, 200)
  assert.equal((await post('/v1/command', { action: 'attachmentSendStatus', args: scope }, sender.access)).status, 401)
  const receiver = new DatabaseSync(join(root, 'packs', pack, 'state.sqlite'), { readOnly: true })
  try {
    const upload = receiver.prepare('select task, body from events where id=? and thread=? and kind=\'upload\'').get(scope.key, thread)!
    const body = JSON.parse(String(upload.body))
    assert.equal(receiver.prepare("select json_extract(body,'$.text') as text from events where id=? and task=? and thread=?").get(body.captionEvent, upload.task, thread)?.text, original.caption)
    assert.equal(receiver.prepare("select count(*) as count from events where thread=? and author='owner' and kind in ('text','upload')").get(thread)?.count, 2)
    assert.equal(receiver.prepare('select count(*) as count from tasks where thread=?').get(thread)?.count, 1)
    assert.equal(Buffer.from(receiver.prepare('select bytes from chat_file_bytes where hash=?').get(body.files[0].hash)?.bytes as Uint8Array).toString('base64'), files[0].bytes)
    assert.equal(receiver.prepare('select 1 from events where id=?').get(rejected.key), undefined)
  } finally { receiver.close() }
})
