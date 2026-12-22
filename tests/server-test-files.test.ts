import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { serverTestFiles } from '../scripts/server-test-files.ts'

test('server planner lists every manifest test in order without executing it', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  const expected = manifest.scripts['test:server'].split(' --test ')[1].trim().split(/\s+/)
  assert.deepEqual(
    execFileSync(process.execPath, ['scripts/server-test-files.ts'], { encoding: 'utf8' }).trim().split(' '),
    expected,
  )
  assert.deepEqual(serverTestFiles(manifest), expected)
})

test('server planner rejects changed commands, duplicates, empty suites and non-test arguments', () => {
  const prefix =
    'node --test-global-setup=./tests/fixtures/pack-template-setup.ts --import ./tests/fixtures/use-pack-template.ts --test '
  for (const command of [
    'npm test',
    prefix,
    prefix + 'tests/a.test.ts tests/a.test.ts',
    prefix + '../tests/a.test.ts',
    prefix + 'tests/a.test.ts && true',
  ])
    assert.throws(() => serverTestFiles({ scripts: { 'test:server': command } }))
})
