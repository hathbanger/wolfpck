import assert from 'node:assert/strict'
import test from 'node:test'
import { sidebarRole } from '../ui/sidebar-role.ts'

test('uses each agent’s configured short role, without surrounding space', () => {
  assert.equal(sidebarRole('  Product feedback  '), 'Product feedback')
  assert.equal(sidebarRole('iOS engineering'), 'iOS engineering')
  assert.equal(
    sidebarRole('Accessibility and internationalization engineering'),
    'Accessibility and internationalization engineering',
  )
})

test('keeps name-only rows for missing roles and long or multiline instructions', () => {
  for (const role of [
    undefined,
    null,
    '  ',
    'Engineering\nRun the tests and open a PR.',
    'Use the existing project workflow and preserve the original assignment when you follow up with the owner.',
  ]) {
    assert.equal(sidebarRole(role), undefined)
  }
})
