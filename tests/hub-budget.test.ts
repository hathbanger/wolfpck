import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const budget: Record<string, { lines: number; instead: string }> = JSON.parse(readFileSync(new URL('./fixtures/hub-budget.json', import.meta.url), 'utf8'))

test('the hub files stay within their line budget', () => {
  const over = Object.entries(budget).flatMap(([path, { lines, instead }]) => {
    const actual = readFileSync(new URL('../' + path, import.meta.url), 'utf8').split('\n').length - 1
    return actual > lines ? [`${path} has ${actual} lines; its budget is ${lines}. Put new code in ${instead}.`] : []
  })
  assert.deepEqual(over, [], 'See "Hub files have a line budget" in CONTRIBUTING.md.')
})
