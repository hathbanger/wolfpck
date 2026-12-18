import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { selectChecks } from '../scripts/ci-selection.mjs'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('dedicated server tests can use the server lane only when test:server runs them', () => {
  const serverCommand = manifest.scripts['test:server'].split(/\s+/)
  for (const path of [
    'tests/server-events.test.ts',
    'tests/server-hardening.test.ts',
    'tests/server-supervision.test.ts',
    'tests/server.test.ts',
  ]) {
    assert.ok(serverCommand.includes(path), `${path} must run in test:server`)
    assert.equal(selectChecks([path], true), 'server')
    assert.equal(selectChecks(['server/main.ts', path], true), 'server')
    assert.equal(selectChecks([path], false), 'full')
  }
})

test('untested, shared and unknown tests still require the full suite', () => {
  for (const path of [
    'tests/cli-operations.test.ts',
    'tests/desktop-connection.test.ts',
    'tests/fixtures/wolfpackd.ts',
    'tests/server-new.test.ts',
    'runtime/service.ts',
  ]) assert.equal(selectChecks(['server/main.ts', 'tests/server.test.ts', path], true), 'full', path)
})
