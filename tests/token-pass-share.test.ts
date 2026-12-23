import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Pack } from '../runtime/store.ts'
import { exited, launch } from './fixtures/wolfpackd.ts'

test(
  'one Token Pass can be shared with the Pack without exposing it or any other key',
  { timeout: 15000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wolfpack-token-pass-'))
    const pack = new Pack(join(root, 'packs'), randomUUID(), 'Pass fixture')
    const binding = { provider: 'ollama', model: 'fixture' } as const
    const [thread] = ['One', 'Two', 'Three'].map((name) => pack.agent(name, 'Synthetic', 'S', binding))
    const packId = pack.id
    pack.db.close()
    const server = launch(root)
    t.after(async () => {
      server.child.kill('SIGTERM')
      await exited(server.child)
      rmSync(root, { recursive: true, force: true })
    })
    const { port } = await server.listening
    const local = readFileSync(join(root, 'server', 'control.token'), 'utf8').trim()
    const call = (path: string, body: unknown, token = local) =>
      fetch('http://127.0.0.1:' + port + path, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const db = new DatabaseSync(join(root, 'packs', packId, 'state.sqlite'))
    t.after(() => db.close())
    const connect = async (scope: string, value: string) => {
      const { result } = await (
        await call('/v1/command', { action: 'form', args: { pack: packId, thread, kind: 'secret', scope } })
      ).json()
      assert.equal((await call('/v1/secrets', { pack: packId, id: result, value })).status, 200)
      db.prepare('update grants set enabled=1 where ref=?').run(result)
      return result as string
    }
    const share = (token?: string) => call('/v1/secrets/share-token-pass', { pack: packId }, token)

    await connect('openrouter', 'pay-per-call-fixture')
    assert.equal((await share()).status, 400)

    const source = await connect('vercel-token-pass', 'pass-fixture')
    const { code } = await (await call('/v1/pairing-codes', { role: 'admin' })).json()
    const remote = await (await call('/v1/pair', { code, name: 'Remote admin' }, '')).json()
    assert.equal((await share(remote.token)).status, 403)
    const forged = { action: 'tokenPassShared', args: { pack: packId, from: source, shares: [] } }
    assert.equal((await call('/v1/command', forged)).status, 403)

    const wolves = Number(db.prepare('select count(*) n from active_agents').get()!.n)
    const first = await (await share()).text()
    assert.deepEqual(JSON.parse(first), { result: { added: wolves - 1 } })
    assert.deepEqual(await (await share()).json(), { result: { added: 0 } })

    const grants = db.prepare("select ref,member from grants where scope='vercel-token-pass' and enabled=1").all()
    assert.equal(new Set(grants.map((row) => row.member)).size, wolves)
    for (const { ref } of grants) {
      const file = join(root, 'sealed', packId, String(ref))
      assert.ok(existsSync(file))
      assert.ok(!readFileSync(file).toString('latin1').includes('pass-fixture'))
    }
    assert.equal(db.prepare("select count(*) n from grants where scope='openrouter'").get()!.n, 1)
  },
)
