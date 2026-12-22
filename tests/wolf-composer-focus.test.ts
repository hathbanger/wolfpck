import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { Script } from 'node:vm'

const rail = readFileSync(new URL('../ui/Chrome.tsx', import.meta.url), 'utf8')
const main = readFileSync(new URL('../ui/app/useWolfChat.ts', import.meta.url), 'utf8')

function fixture(personal = 'alice', thread = 'alice') {
  // Exercise the actual rail handler and committed-layout focus logic.
  const click = rail.match(/onClick=\{(\(\) => \{\n[^\n]*\n        \})\}\n        onDoubleClick=/)?.[1]
  const handlers = main.match(/^  function focusWolfComposer\([\s\S]*?(?=^  return \{ openWolfChat)/m)?.[0]
  assert.ok(click, 'find the Wolf button click handler')
  const calls: string[] = []
  const field = {
    dataset: { thread }, isConnected: true, readOnly: false, disabled: false, inert: false,
    matches() { return this.disabled },
    closest() { return this.inert },
    focus({ preventScroll }: FocusOptions) {
      assert.equal(preventScroll, true)
      calls.push(`focus:${this.dataset.thread}`)
    },
  }
  let commit: (() => void) | undefined
  const scope = {
    pack: 'pack-a', page: 'Chats', thread, personal, selected: personal === thread,
    data: { pack: { id: 'pack-a' } }, active: { current: 'pack-a' },
    wolfFocus: { current: undefined }, chatNavigation: { current: 0 },
    composer: { current: field }, modalOpen: false,
    document: { querySelector: (): boolean => scope.modalOpen },
    useLayoutEffect: (effect: () => void) => { commit = effect },
    nav(id: string, event?: string, focus?: boolean) {
      assert.equal(event, undefined)
      assert.equal(focus, false, 'do not also queue legacy focus')
      scope.chatNavigation.current++
      calls.push(`nav:${id}`)
    },
  }
  const run = new Script(stripTypeScriptTypes(`${handlers ?? ''}\n;(${click})()`))
  run.runInNewContext(scope)
  return { calls, field, scope, commit: () => commit?.() }
}

test('reselecting the current Wolf focuses immediately without navigating or scrolling', () => {
  const { calls, commit } = fixture()
  assert.deepEqual(calls, ['focus:alice'])
  commit()
  assert.deepEqual(calls, ['focus:alice'])
})

test('switching focuses only the committed destination and only once', () => {
  const { calls, field, scope, commit } = fixture('bob')
  assert.deepEqual(calls, ['nav:bob'])
  scope.thread = 'bob'
  field.dataset.thread = 'bob'
  commit()
  commit()
  assert.deepEqual(calls, ['nav:bob', 'focus:bob'])
})

test('a stale route, blocked editor, or modal consumes the request without later stealing focus', () => {
  for (const block of ['navigation', 'pack', 'snapshot', 'textarea', 'readOnly', 'disabled', 'inert', 'dialog']) {
    const { calls, field, scope, commit } = fixture('bob')
    scope.thread = 'bob'
    field.dataset.thread = 'bob'
    if (block === 'navigation') scope.chatNavigation.current++
    if (block === 'pack') scope.active.current = 'pack-b'
    if (block === 'snapshot') scope.data.pack.id = 'pack-b'
    if (block === 'textarea') field.dataset.thread = 'alice'
    if (block === 'readOnly') field.readOnly = true
    if (block === 'disabled') field.disabled = true
    if (block === 'inert') field.inert = true
    if (block === 'dialog') scope.modalOpen = true
    commit()
    scope.chatNavigation.current = 1
    scope.active.current = scope.data.pack.id = 'pack-a'
    field.dataset.thread = 'bob'
    field.readOnly = field.disabled = field.inert = scope.modalOpen = false
    commit()
    assert.deepEqual(calls, ['nav:bob'], block)
  }
})
