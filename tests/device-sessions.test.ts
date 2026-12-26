import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { devices } from '../server/devices.ts'

const minute = 60_000,
  day = 24 * 60 * minute

function clock(t: import('node:test').TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-devices-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let at = Date.UTC(2026, 11, 26)
  const store = devices(join(root, 'server.sqlite'), () => at)
  const pair = (name: string) => {
    const paired = store.pair(store.pairingCode('admin').code, name)
    assert.ok(paired && 'refresh' in paired)
    return paired
  }
  return {
    store,
    pair,
    wait: (ms: number) => {
      at += ms
    },
  }
}

test('a spent login is told to renew, even after this or another device has renewed', (t) => {
  const { store, pair, wait } = clock(t)
  const phone = pair('iPhone'),
    browser = pair('Browser')
  wait(2 * day)

  assert.ok('access' in store.refresh(browser.refresh))
  assert.deepEqual(store.check(phone.access), { expired: true })

  const renewed = store.refresh(phone.refresh)
  assert.ok('access' in renewed)
  assert.deepEqual(store.check(phone.access), { expired: true })
  assert.ok('device' in store.check(renewed.access)!)
})

test('a removed device is refused, not told to renew', (t) => {
  const { store, pair, wait } = clock(t)
  const phone = pair('iPhone')
  wait(day)
  const [row] = store.list()
  store.revoke(row.id)
  assert.equal(store.check(phone.access), null)
})
