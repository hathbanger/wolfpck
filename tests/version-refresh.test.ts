import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Build } from '../ui/version.ts'
import { versionRefresh } from '../ui/version-refresh.ts'

const oldBuild = { version: '0.1.0', commit: 'e656992', dirty: false }
const newBuild = { ...oldBuild, commit: '9f00dad' }

function fixture() {
  const builds: PromiseWithResolvers<Build>[] = []
  const updates: PromiseWithResolvers<string>[] = []
  const seenBuilds: Build[] = []
  const seenUpdates: string[] = []
  const refresh = versionRefresh({
    readBuild: () => {
      const next = Promise.withResolvers<Build>()
      builds.push(next)
      return next.promise
    },
    readUpdate: () => {
      const next = Promise.withResolvers<string>()
      updates.push(next)
      return next.promise
    },
    setBuild: build => { seenBuilds.push(build) },
    setUpdate: update => { seenUpdates.push(update) },
  })
  return { ...refresh, builds, updates, seenBuilds, seenUpdates }
}

test('overlapping opens and polls share pending reads; delayed status does not block the build', async () => {
  const f = fixture()
  for (let i = 0; i < 10; i++) f.refresh()
  assert.equal(f.builds.length, 1)
  assert.equal(f.updates.length, 1)
  f.builds[0].resolve(oldBuild)
  await setImmediate()
  f.refresh()
  assert.equal(f.builds.length, 2)
  assert.equal(f.updates.length, 1)
  f.builds[1].resolve(newBuild)
  await setImmediate()
  assert.deepEqual(f.seenBuilds, [oldBuild, newBuild])
})

test('a transient unavailable read retains the last facts and can be retried', async () => {
  const f = fixture()
  f.refresh()
  f.builds[0].resolve(oldBuild)
  f.updates[0].resolve('idle')
  await setImmediate()
  f.refresh()
  f.builds[1].reject(Error('unavailable'))
  f.updates[1].reject(Error('unavailable'))
  await setImmediate()
  assert.deepEqual(f.seenBuilds, [oldBuild])
  assert.deepEqual(f.seenUpdates, ['idle'])
  f.refresh()
  f.builds[2].resolve(newBuild)
  f.updates[2].resolve('new status')
  await setImmediate()
  assert.deepEqual(f.seenBuilds, [oldBuild, newBuild])
  assert.deepEqual(f.seenUpdates, ['idle', 'new status'])
})

for (const result of ['manual check result', 'update running']) {
  test(`late passive status cannot replace ${result}; progress can still refresh`, async () => {
    const f = fixture()
    f.refresh()
    const manual = Promise.withResolvers<string>()
    const changing = f.changeUpdate(() => manual.promise)
    f.refresh()
    assert.equal(f.updates.length, 1)
    manual.resolve(result)
    await changing
    f.updates[0].resolve('old idle')
    await setImmediate()
    assert.deepEqual(f.seenUpdates, [result])
    f.refresh()
    f.updates[1].resolve('building')
    await setImmediate()
    assert.deepEqual(f.seenUpdates, [result, 'building'])
  })
}

test('a disposed menu does not publish late reads', async () => {
  const f = fixture()
  f.refresh()
  f.dispose()
  f.builds[0].resolve(oldBuild)
  f.updates[0].resolve('old idle')
  await setImmediate()
  f.refresh()
  assert.equal(f.builds.length, 1)
  assert.equal(f.updates.length, 1)
  assert.deepEqual(f.seenBuilds, [])
  assert.deepEqual(f.seenUpdates, [])
})
