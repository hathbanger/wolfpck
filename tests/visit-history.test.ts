import assert from 'node:assert/strict'
import test from 'node:test'
import { visitDirection, visitHistory } from '../ui/visit-history.ts'

test('replays Dashboard and chats in visit order, stopping at both ends', () => {
  const history = visitHistory<string>((a, b) => a === b)
  for (const view of ['Dashboard', 'UI Scribe', 'Dispatch']) history.visit(view)
  assert.equal(history.move(-1), 'UI Scribe')
  history.visit('UI Scribe') // Committing the restored view must not branch.
  assert.equal(history.move(-1), 'Dashboard')
  assert.equal(history.move(-1), undefined)
  assert.equal(history.move(1), 'UI Scribe')
  assert.equal(history.move(1), 'Dispatch')
  assert.equal(history.move(1), undefined)
})

test('a different destination after Back discards the old forward path', () => {
  const history = visitHistory<string>((a, b) => a === b)
  for (const view of ['Dashboard', 'UI Scribe', 'Dispatch']) history.visit(view)
  assert.equal(history.move(-1), 'UI Scribe')
  history.visit('Tasks')
  assert.equal(history.move(1), undefined)
  assert.equal(history.move(-1), 'UI Scribe')
  assert.equal(history.move(1), 'Tasks')
})

test('skips a removed chat without getting stuck in history', () => {
  const history = visitHistory<string>((a, b) => a === b)
  for (const view of ['Dashboard', 'Removed chat', 'Dispatch']) history.visit(view)
  assert.equal(history.move(-1, view => view !== 'Removed chat'), 'Dashboard')
  assert.equal(history.move(1, view => view !== 'Removed chat'), 'Dispatch')
})

test('recognizes only the unmodified Command bracket shortcuts', () => {
  const direction = (key: string, flags: Partial<KeyboardEvent> = {}) =>
    visitDirection({ key, metaKey: true, ...flags } as KeyboardEvent)
  assert.equal(direction('['), -1)
  assert.equal(direction(']'), 1)
  assert.equal(direction('k'), undefined)
  for (const flag of ['ctrlKey', 'altKey', 'shiftKey', 'repeat', 'isComposing', 'defaultPrevented'])
    assert.equal(direction('[', { [flag]: true }), undefined, flag)
  assert.equal(direction('[', { metaKey: false, ctrlKey: true }), undefined)
})
