import assert from 'node:assert/strict'
import test from 'node:test'
import { packOpeningFailure } from '../ui/pack-opening.ts'

test('Pack opening guides recovery without exposing server diagnostics', () => {
  const unreachable = 'Desktop transport unreachable'
  assert.match(packOpeningFailure(unreachable, unreachable), /Check your connection/)
  assert.match(packOpeningFailure('remote_disabled', unreachable), /Remote access is off/)
  assert.match(packOpeningFailure("This device's role (member) cannot run snapshot", unreachable), /Check access with your administrator/)
  const internal = 'Database open failed: /private/fixture/path'
  assert.equal(packOpeningFailure(internal, unreachable), 'The Pack couldn’t load. Try again.')
})
