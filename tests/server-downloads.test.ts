import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { downloadPath, readDownload } from '../runtime/file-downloads.ts'
import { apiRoutes } from '../server/api.ts'
import { backups } from '../server/backup.ts'
import { devices } from '../server/devices.ts'
import { eventHub } from '../server/events.ts'
import { router } from '../server/http.ts'
import { interviewStore } from '../server/interviews/store.ts'
import { desktopRelay } from '../server/relay.ts'

test('paired downloads authorize each request and keep filenames, bytes and revision errors intact', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-download-route-'))
  const registry = devices(':memory:')
  t.after(() => {
    registry.close()
    rmSync(root, { recursive: true, force: true })
  })
  const control = registry.add('control')
  const browser = registry.add('browser')
  const attachment = { pack: randomUUID(), thread: randomUUID(), event: randomUUID(), hash: 'a'.repeat(64) }
  const note = { pack: attachment.pack, id: randomUUID(), version: 'b'.repeat(32) }
  const name = "Équipe's report.csv"
  const text = 'day,value\nMonday,7\n'
  let reads = 0
  const serve = router(apiRoutes({
    version: 'test', started: 0, backup: backups(root), devices: registry, controlDeviceId: control.id,
    events: eventHub(), relay: desktopRelay(() => undefined), interviews: interviewStore(root),
    resume: () => {}, publicUrl: () => undefined, health: () => 'ready',
    async command(action, args) {
      reads++
      if (args.pack !== attachment.pack) throw Error('Internal file location')
      if (action === 'readAttachment') {
        assert.deepEqual(args, attachment)
        return { name, bytes: Buffer.from(text).toString('base64') }
      }
      assert.equal(action, 'readMemory')
      assert.equal(args.id, note.id)
      return { text, stale: args.working === true && args.version !== note.version }
    },
  }))
  async function get(path: string, token?: string) {
    const req = new IncomingMessage(new Socket())
    req.url = path
    req.method = 'GET'
    req.headers = token ? { authorization: 'Bearer ' + token } : {}
    const res = new ServerResponse(req)
    const headers = new Headers()
    res.writeHead = ((status: number, fields: Record<string, string | number>) => {
      res.statusCode = status
      for (const [name, value] of Object.entries(fields)) headers.set(name, String(value))
      return res
    }) as typeof res.writeHead
    let body: Uint8Array<ArrayBuffer> | string | undefined
    res.end = ((data?: Buffer | string) => {
      body = Buffer.isBuffer(data) ? Uint8Array.from(data) : data
      return res
    }) as typeof res.end
    await serve(req, res)
    return new Response(body, { status: res.statusCode, headers })
  }

  const file = downloadPath('saveAttachment', attachment)
  assert.equal((await get(file)).status, 401)
  assert.equal(reads, 0)
  const response = await get(file, browser.token)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('content-type'), 'text/csv')
  const saved = await readDownload(response)
  assert.equal(saved.name, name)
  assert.equal(new TextDecoder().decode(saved.bytes), text)

  for (const [working, filename] of [[false, 'Private note.md'], [true, 'Working note.md']] as const) {
    const exported = await readDownload(await get(downloadPath('exportMemory', { ...note, working }), browser.token))
    assert.equal(exported.name, filename)
    assert.equal(exported.type, 'text/markdown; charset=utf-8')
    assert.equal(new TextDecoder().decode(exported.bytes), text)
  }

  const missing = await get(downloadPath('saveAttachment', { ...attachment, pack: randomUUID() }), browser.token)
  assert.equal(missing.status, 404)
  assert.deepEqual(await missing.json(), { error: 'File not found in this Pack.' })
  const stale = await get(downloadPath('exportMemory', { ...note, version: 'c'.repeat(32), working: true }), browser.token)
  assert.equal(stale.status, 409)
  assert.match((await stale.json()).error, /A source changed/)
  assert.equal(reads, 5)
  assert.ok(registry.revoke(browser.id))
  assert.equal((await get(file, browser.token)).status, 401)
  assert.equal(reads, 5)
})
