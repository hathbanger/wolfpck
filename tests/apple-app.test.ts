import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { wolfpackd } from './fixtures/wolfpackd.ts'

test('the public site serves the iOS app association only once apple-app.json names a valid app ID', async (t) => {
  const s = await wolfpackd(t)
  const path = s.publicUrl + '/.well-known/apple-app-site-association'
  assert.equal((await fetch(path)).status, 404)
  writeFileSync(join(s.root, 'server/apple-app.json'), JSON.stringify({ apps: ['A1B2C3D4E5.dev.wolfpck.app', 'not an id', 7] }))
  const res = await fetch(path, { redirect: 'manual' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/json')
  assert.deepEqual(await res.json(), { webcredentials: { apps: ['A1B2C3D4E5.dev.wolfpck.app'] } })
})
