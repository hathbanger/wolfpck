import assert from 'node:assert/strict'
import test from 'node:test'
import { movePack, orderPacks, readPackOrder, savePackOrder } from '../ui/pack-order.ts'

test('a saved Pack order survives a reload, new Packs and removed Packs', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  }
  assert.deepEqual(readPackOrder(storage), [])
  savePackOrder(movePack(['a', 'b', 'c'], 'c', 'a', false), storage)
  assert.deepEqual(readPackOrder(storage), ['c', 'a', 'b'])
  assert.deepEqual(
    orderPacks(['a', 'b', 'new', 'c'], readPackOrder(storage), (id) => id),
    ['c', 'a', 'b', 'new'],
  )
  assert.deepEqual(
    orderPacks(['b', 'c'], readPackOrder(storage), (id) => id),
    ['c', 'b'],
  )
  values.set('pack-rail-order', '{broken')
  assert.deepEqual(readPackOrder(storage), [])
})

test('moving a Pack places it on either side of its target', () => {
  assert.deepEqual(movePack(['a', 'b', 'c'], 'a', 'b', true), ['b', 'a', 'c'])
  assert.deepEqual(movePack(['a', 'b', 'c'], 'a', 'c', true), ['b', 'c', 'a'])
  assert.deepEqual(movePack(['a', 'b', 'c'], 'c', 'b', false), ['a', 'c', 'b'])
  assert.deepEqual(movePack(['a', 'b'], 'a', 'a', true), ['a', 'b'])
  assert.deepEqual(movePack(['a', 'b'], 'a', 'gone', true), ['a', 'b'])
})
