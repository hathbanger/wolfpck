import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { devices } from '../server/devices.ts'
import { exited, launch } from './fixtures/wolfpackd.ts'

test('a widget credential is separate from sharing and ends with the device or its role', () => {
  let now = 100_000
  const db = devices(':memory:', () => now, { accessTtl: 10, refreshIdle: 100, refreshAbsolute: 150, shareTtl: 200 })
  try {
    const phone = db.signIn('Fixture phone', 'operator', 'fixture-passkey')
    const widget = db.issueWidget(phone.id)!
    const share = db.issueShare(phone.id)!
    assert.equal(widget.expires, now + 100)
    assert.equal(db.checkWidget(widget.token)?.id, phone.id)
    assert.equal(db.checkShare(widget.token), null)
    assert.equal(db.checkWidget(share.token), null)
    assert.equal(db.check(widget.token), null)
    now += 100
    assert.equal(db.checkWidget(widget.token), null)
    const other = db.signIn('Other phone', 'operator', 'other-passkey')
    const demoted = db.issueWidget(other.id)!
    db.setRole(other.id, 'member')
    assert.equal(db.checkWidget(demoted.token), null)
    assert.equal(db.issueWidget(other.id), null)
    db.setRole(other.id, 'operator')
    const revoked = db.issueWidget(other.id)!
    db.revoke(other.id)
    assert.equal(db.checkWidget(revoked.token), null)
  } finally {
    db.close()
  }
})

test(
  'the widget route returns names and titles without message text and nothing else accepts its token',
  { timeout: 25_000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wolfpack-ios-widgets-'))
    const pack = new Pack(join(root, 'packs'), randomUUID(), 'Studio')
    const thread = pack.agent('Moss', 'Fixture', 'F', { provider: 'ollama', model: 'fixture' })
    pack.run('update pack set paused=1')
    pack.db.close()
    const server = launch(root)
    t.after(async () => {
      server.child.kill('SIGTERM')
      await exited(server.child)
      rmSync(root, { force: true, recursive: true })
    })
    const { port } = await server.listening
    const control = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
    async function req(
      path: string,
      credential?: string,
      body?: unknown,
      method = body === undefined ? 'GET' : 'POST',
    ) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: {
          ...(credential ? { authorization: 'Bearer ' + credential } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: response.status, body: (await response.json()) as any }
    }
    async function pair(role: string) {
      const code = await req('/v1/pairing-codes', control, { role })
      return (await req('/v1/pair', undefined, { code: code.body.code, name: 'Widget fixture' })).body
    }
    const secret = 'fixture message that must stay off the Home Screen'
    const sent = await req('/v1/command', control, {
      action: 'message',
      args: { pack: pack.id, thread, key: randomUUID(), text: secret },
    })
    assert.equal(sent.status, 200, JSON.stringify(sent.body))

    const member = await pair('member')
    assert.equal((await req('/v1/device/widget', member.access, {})).status, 403)
    const phone = await pair('operator')
    const grant = await req('/v1/device/widget', phone.access, {})
    assert.equal(grant.status, 200, JSON.stringify(grant.body))
    const token = grant.body.token as string
    const summary = await req('/v1/widget', token)
    assert.equal(summary.status, 200, JSON.stringify(summary.body))
    assert.deepEqual(
      summary.body.packs.map((p: any) => [p.name, p.paused, p.thread]),
      [['Studio', true, thread]],
    )
    assert.deepEqual(
      summary.body.chats.map((c: any) => [c.title, c.thread]),
      [['Moss', thread]],
    )
    for (const chat of summary.body.chats) assert.equal('preview' in chat, false)

    for (const credential of [undefined, phone.access, control])
      assert.equal((await req('/v1/widget', credential)).status, 401)
    for (const path of ['/v1/session', '/v1/share']) assert.equal((await req(path, token)).status, 401)
    assert.equal((await req('/v1/command', token, { action: 'packs' })).status, 401)
    assert.equal((await req('/v1/command', phone.access, { action: 'iosWidgetSummary', args: {} })).status, 403)

    assert.equal((await req('/v1/device/widget', phone.access, undefined, 'DELETE')).status, 200)
    assert.equal((await req('/v1/widget', token)).status, 401)
  },
)
