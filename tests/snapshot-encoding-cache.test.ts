import test from 'node:test'
import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
import { compressedJson, type Req, type Res } from '../server/http.ts'

function exchange(gzip: boolean) {
  const sent: { status?: number; headers?: Record<string, string>; body?: string | Buffer } = {}
  const req = { headers: gzip ? { 'accept-encoding': 'gzip' } : {} } as unknown as Req
  const res = { destroyed: false, headersSent: false, writeHead(status: number, headers: Record<string, string>) { sent.status = status; sent.headers = headers }, end(body?: string | Buffer) { sent.body = body } } as unknown as Res
  return { req, res, sent, text: () => sent.headers?.['content-encoding'] === 'gzip' ? gunzipSync(sent.body as Buffer).toString() : String(sent.body) }
}

test('a full snapshot is encoded once per revision object and device', async () => {
  const owner = { events: Array.from({ length: 4000 }, (_, i) => ({ id: 'e' + i, text: 'message ' + i })) }
  let builds = 0
  const body = (device: string) => () => { builds++; return { result: { ...owner, device } } }
  const first = exchange(true)
  await compressedJson(first.req, first.res, 200, body('a'), { owner, variant: 'a' })
  const again = exchange(true)
  await compressedJson(again.req, again.res, 200, body('a'), { owner, variant: 'a' })
  const plain = exchange(false)
  await compressedJson(plain.req, plain.res, 200, body('a'), { owner, variant: 'a' })
  assert.equal(builds, 1)
  assert.equal(first.sent.headers?.['content-encoding'], 'gzip')
  assert.equal(again.text(), first.text())
  assert.equal(plain.sent.headers?.['content-encoding'], undefined)
  assert.equal(plain.text(), first.text())
  const other = exchange(true)
  await compressedJson(other.req, other.res, 200, body('b'), { owner, variant: 'b' })
  assert.equal(builds, 2)
  assert.equal(JSON.parse(other.text()).result.device, 'b')
  const next = exchange(true)
  await compressedJson(next.req, next.res, 200, body('a'), { owner: { ...owner }, variant: 'a' })
  assert.equal(builds, 3)
  const uncached = exchange(false)
  await compressedJson(uncached.req, uncached.res, 200, { result: 1 })
  assert.equal(uncached.text(), '{"result":1}')
})
