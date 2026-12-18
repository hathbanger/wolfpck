import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { devices } from '../server/devices.ts'
import { exited, launch } from './fixtures/wolfpackd.ts'

test('a share capability outlasts access without rotating or extending the saved session', () => {
  let now = 100_000
  const db = devices(':memory:', () => now, { accessTtl: 10, refreshIdle: 100, refreshAbsolute: 150, shareTtl: 200 })
  try {
    const phone = db.signIn('Fixture phone', 'member', 'fixture-passkey')
    const share = db.issueShare(phone.id)!
    assert.equal(share.expires, now + 100)
    now += 11
    assert.deepEqual(db.check(phone.access), { expired: true })
    assert.equal(db.checkShare(share.token)?.id, phone.id)
    assert.equal(db.check(share.token), null)
    assert.deepEqual(db.refresh(share.token), { error: 'refresh_invalid' })
    assert.ok('access' in db.refresh(phone.refresh))
    assert.equal(db.checkShare(share.token)?.id, phone.id)
    now += 89
    assert.equal(db.checkShare(share.token), null)
    const renewed = db.issueShare(phone.id)!
    assert.ok(db.checkShare(renewed.token))
    db.setRole(phone.id, 'viewer')
    assert.equal(db.checkShare(renewed.token), null)
    assert.equal(db.issueShare(phone.id), null)
    db.setRole(phone.id, 'operator')
    const revoked = db.issueShare(phone.id)!
    db.revoke(phone.id)
    assert.equal(db.checkShare(revoked.token), null)
  } finally { db.close() }
})

test('share routes deliver to canonical chats once, including Chief and accepted files', { timeout: 25_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-ios-share-'))
  const packs = ['First Pack', 'Unvisited Pack'].map(name => {
    const pack = new Pack(join(root, 'packs'), randomUUID(), name)
    const thread = pack.agent('Same display name', 'Fixture', 'F', { provider: 'ollama', model: 'fixture' })
    const member = pack.one('select owner from threads where id=?', thread).owner as string
    pack.run('update pack set paused=1')
    pack.db.close()
    return { pack: pack.id, thread, member }
  })
  const server = launch(root)
  t.after(async () => {
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root, { force: true, recursive: true })
  })
  const { port } = await server.listening
  const url = `http://127.0.0.1:${port}`
  const control = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  async function req(path: string, credential?: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(url + path, { method, headers: {
      ...(credential ? { authorization: 'Bearer ' + credential } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, body: await response.json() as any }
  }
  async function pair(role: string) {
    const code = await req('/v1/pairing-codes', control, { role })
    assert.equal(code.status, 200)
    const phone = await req('/v1/pair', undefined, { code: code.body.code, name: 'Share fixture' })
    assert.equal(phone.status, 200)
    return phone.body
  }
  async function command(action: string, args: unknown) {
    const response = await req('/v1/command', control, { action, args })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body.result
  }
  const chief = await command('commandCenterSetup', {})
  await command('pause', { pack: chief.pack, paused: true })
  const viewer = await pair('viewer')
  assert.equal((await req('/v1/device/share', viewer.access, {})).status, 403)
  const member = await pair('member')
  const memberGrant = await req('/v1/device/share', member.access, {})
  assert.equal(memberGrant.status, 200, JSON.stringify(memberGrant.body))
  const memberToken = memberGrant.body.token as string
  assert.deepEqual(new Set(memberGrant.body.recipients.map((row: any) => row.pack)), new Set(packs.map(p => p.pack)))
  assert.equal((await req('/v1/command', memberToken, { action: 'packs' })).status, 401)
  assert.equal((await req('/v1/session', memberToken)).status, 401)
  assert.equal((await req('/v1/device/share', memberToken, {})).status, 401)
  assert.equal((await req('/v1/command', member.access, { action: 'iosShareCatalog', args: { chief: true } })).status, 403)
  assert.deepEqual((await req('/v1/share', memberToken)).body.recipients, memberGrant.body.recipients)
  const target = packs[1]
  const text = { ...target, device: member.id, key: randomUUID(), text: 'https://example.test/disposable-share', files: [] }
  assert.equal((await req('/v1/share', memberToken, { ...text, device: viewer.id })).status, 400)
  assert.equal((await req('/v1/share', memberToken, { ...text, member: packs[0].member })).status, 400)
  assert.equal((await req('/v1/share', memberToken, { ...text, connectedOwner: true })).status, 400)
  const accepted = await req('/v1/share', memberToken, text)
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body))
  assert.equal((await req('/v1/share', member.access, text)).body.result, accepted.body.result)
  const file = { ...text, key: randomUUID(), text: 'Optional note', files: [
    { name: 'Example.txt', bytes: Buffer.from('Example document content').toString('base64') },
    { name: 'Image.png', bytes: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2kAAAAASUVORK5CYII=' },
  ] }
  const uploaded = await req('/v1/share', memberToken, file)
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body))
  assert.equal((await req('/v1/share', member.access, file)).body.result, uploaded.body.result)
  const snapshot = await command('snapshot', { pack: target.pack })
  const hits = snapshot.events.filter((e: any) => e.body?.text === text.text)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].thread, target.thread)
  assert.equal(snapshot.events.filter((e: any) => e.kind === 'upload' && e.id === uploaded.body.result).length, 1)
  assert.equal((await command('snapshot', { pack: packs[0].pack })).events.some((e: any) => e.body?.text === text.text), false)
  const admin = await pair('admin')
  const adminGrant = await req('/v1/device/share', admin.access, {})
  assert.equal(adminGrant.status, 200)
  const chiefTarget = adminGrant.body.recipients.find((row: any) => row.chief)
  assert.equal(chiefTarget.thread, chief.thread)
  const toChief = { ...text, pack: chiefTarget.pack, thread: chiefTarget.thread, member: chiefTarget.member,
    device: admin.id, key: randomUUID(), text: 'Disposable note to Chief' }
  assert.equal((await req('/v1/share', memberToken, { ...toChief, device: member.id })).status, 400)
  const chiefSend = await req('/v1/share', adminGrant.body.token, toChief)
  assert.equal(chiefSend.status, 200, JSON.stringify(chiefSend.body))
  assert.equal((await req('/v1/share', admin.access, toChief)).body.result, chiefSend.body.result)
  const chiefFiles = await req('/v1/share', adminGrant.body.token, { ...toChief, key: randomUUID(), files: file.files })
  assert.equal(chiefFiles.status, 200, JSON.stringify(chiefFiles.body))
  const revoked = await req('/v1/device/share', member.access, undefined, 'DELETE')
  assert.equal(revoked.status, 200)
  assert.equal((await req('/v1/share', memberToken, { ...text, key: randomUUID() })).status, 401)
  assert.equal((await req('/v1/session', member.access)).status, 200)
})
