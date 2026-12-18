import assert from 'node:assert/strict'
import test from 'node:test'
import { sidebarFileThread, sidebarFileTargetAfterLeave } from '../ui/sidebar-file-drop.ts'

function target(thread?: string): EventTarget {
  return Object.assign(new EventTarget(), {
    closest(selector: string) {
      assert.equal(selector, '.rail-agent[data-file-thread]')
      return thread ? { dataset: { fileThread: thread } } : null
    },
  })
}
const alice = target('alice-thread'), bob = target('bob-thread'), background = target()

test('resolve the recipient from the drop target, not from previous hover state', () => {
  assert.equal(sidebarFileThread(alice), 'alice-thread')
  assert.equal(sidebarFileThread(bob), 'bob-thread')
  assert.equal(sidebarFileThread(background), undefined)
  assert.equal(sidebarFileThread(null), undefined)
})

test('keep the highlight on nested faces and new wolves, clearing it on exit', () => {
  assert.equal(sidebarFileTargetAfterLeave('alice-thread', alice, background), undefined)
  assert.equal(sidebarFileTargetAfterLeave('alice-thread', alice, null), undefined)
  assert.equal(sidebarFileTargetAfterLeave('alice-thread', alice, target('alice-thread')), 'alice-thread')
  assert.equal(sidebarFileTargetAfterLeave('bob-thread', alice, bob), 'bob-thread')
})
