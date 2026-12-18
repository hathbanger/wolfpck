import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

const { desktopRequestStatus } = createRequire(import.meta.url)('../desktop/desktop-request.cjs')

test('forgetting Mac window access ends both Chief and Pack requests', () => {
  for (const chiefOnly of [true, false]) {
    const scope = { pack: 'pack', thread: 'thread', app: 'window-pilot' }
    const original = { ...scope, chiefOnly, desktopAccessEpoch: 0, expires: 200 }
    const fresh = { ...original, desktopAccessEpoch: 1 }
    const messages = new Map([['origin', original], ['answer', fresh], ['fresh', fresh]])
    const status = (request: { origin?: string; resume?: string; pack?: string; thread?: string }, epoch: number) => desktopRequestStatus(messages, { ...scope, ...request }, epoch, 100)
    assert.equal(status({ origin: 'origin' }, 0), 'allowed')
    assert.equal(status({ origin: 'origin' }, 1), 'forgotten')
    assert.equal(status({ origin: 'origin', resume: 'answer' }, 1), 'forgotten')
    assert.equal(status({ origin: 'fresh', resume: 'origin' }, 1), 'forgotten')
    assert.equal(status({ origin: 'fresh' }, 1), 'allowed')
    assert.equal(status({ origin: 'fresh', thread: 'other' }, 1), 'denied')
    assert.equal(status({ origin: 'fresh', pack: 'other' }, 1), 'denied')
  }
})

test('Chrome revocation stays scoped to Chrome and expired requests grant no access', () => {
  const scope = { pack: 'pack', thread: 'thread', origin: 'origin' }
  const messages = new Map([['origin', {
    pack: scope.pack, thread: scope.thread, desktopAccessEpoch: 0, expires: 200, chromeRevoked: true,
  }]])
  assert.equal(desktopRequestStatus(messages, { ...scope, app: 'chrome' }, 0, 100), 'denied')
  assert.equal(desktopRequestStatus(messages, { ...scope, app: 'window-pilot' }, 0, 100), 'allowed')
  assert.equal(desktopRequestStatus(messages, { ...scope, app: 'window-pilot' }, 0, 200), 'denied')
})
