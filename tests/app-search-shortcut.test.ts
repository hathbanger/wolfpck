import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleAppSearchShortcut } from '../ui/app/useCommandShortcut.ts'

function key(overrides: KeyboardEventInit = {}) {
  return Object.assign(new Event('keydown', { cancelable: true }), {
    key: 'F',
    metaKey: true,
    shiftKey: true,
    ...overrides,
  }) as KeyboardEvent
}

test('Command+Shift+F opens app search even when an editor has focus', () => {
  const editor = { isContentEditable: true }
  for (const letter of ['F', 'f']) {
    const event = Object.assign(key({ key: letter }), { composedPath: () => [editor] })
    let opens = 0
    handleAppSearchShortcut(event, () => opens++)
    assert.equal(opens, 1)
    assert.equal(event.defaultPrevented, true)
  }
})

test('App search leaves conversation Find and other shortcuts alone', () => {
  const ignored = [
    key({ key: 'f', shiftKey: false }),
    key({ key: 'k' }),
    key({ metaKey: false, ctrlKey: true }),
    key({ ctrlKey: true }),
    key({ altKey: true }),
    key({ isComposing: true }),
    key({ repeat: true }),
  ]
  const open = () => assert.fail('Unexpected app search')
  for (const event of ignored) {
    handleAppSearchShortcut(event, open)
    assert.equal(event.defaultPrevented, false)
  }
  const consumed = key()
  consumed.preventDefault()
  handleAppSearchShortcut(consumed, open)
})
