import assert from 'node:assert/strict'
import test from 'node:test'
import { takeTurn } from '../runtime/toolkit/issue-update.ts'

const signal = new AbortController().signal
const settle = () => new Promise((done) => setTimeout(done, 5))

test('updates to one item take turns in order, and other items do not wait', async () => {
  const order: string[] = []
  const first = await takeTurn('a/1', signal)
  const second = takeTurn('a/1', signal).then((release) => (order.push('second'), release))
  const third = takeTurn('a/1', signal).then((release) => (order.push('third'), release))
  ;(await takeTurn('a/2', signal))()
  await settle()
  assert.deepEqual(order, [])
  first()
  const release = await second
  await settle()
  assert.deepEqual(order, ['second'])
  release()
  ;(await third)()
  assert.deepEqual(order, ['second', 'third'])
})

test('giving up or being stopped leaves the line, without letting the next one jump it', async () => {
  const first = await takeTurn('b/1', signal)
  await assert.rejects(takeTurn('b/1', signal, 5), /Another update is in progress/)
  const stopped = new AbortController()
  const waiting = takeTurn('b/1', stopped.signal)
  stopped.abort(new Error('stopped'))
  await assert.rejects(waiting, /stopped/)
  let ran = false
  const last = takeTurn('b/1', signal).then((release) => ((ran = true), release))
  await settle()
  assert.equal(ran, false)
  first()
  ;(await last)()
})
