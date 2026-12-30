import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleAppSettingsShortcut } from '../ui/app/useCommandShortcut.ts'

function key(overrides: KeyboardEventInit = {}) {
  return Object.assign(new Event('keydown', { cancelable: true }), {
    key: ',',
    metaKey: true,
    ...overrides,
  }) as KeyboardEvent
}

test('Command+, opens Settings once and leaves the current Settings view in place', () => {
  let page = 'Chats'
  let opens = 0
  const open = () => {
    opens++
    page = 'Settings'
  }
  const first = key()
  handleAppSettingsShortcut(first, page, open)
  assert.equal(first.defaultPrevented, true)
  assert.equal(page, 'Settings')
  handleAppSettingsShortcut(key(), page, open)
  assert.equal(opens, 1)
})

test('Settings shortcut leaves composition, held keys, and other modifiers alone', () => {
  const open = () => assert.fail('Unexpected Settings navigation')
  const ignored = [
    key({ isComposing: true }),
    key({ repeat: true }),
    key({ ctrlKey: true }),
    key({ altKey: true }),
    key({ shiftKey: true }),
    key({ metaKey: false }),
    key({ key: 'k' }),
  ]
  for (const event of ignored) {
    handleAppSettingsShortcut(event, 'Chats', open)
    assert.equal(event.defaultPrevented, false)
  }
})

test('Command+, works while the message box or another field has the cursor', () => {
  for (const field of [{ matches: () => true }, { isContentEditable: true }]) {
    let opens = 0
    const event = Object.assign(key(), { composedPath: () => [field] })
    handleAppSettingsShortcut(event, 'Chats', () => opens++)
    assert.equal(opens, 1)
    assert.equal(event.defaultPrevented, true)
  }
})
