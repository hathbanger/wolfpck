import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { handoff } from './fixtures/handoff.ts'
import { commandPermissionHint } from '../runtime/toolkit/command-permission-hint.ts'

test('failed local operations give bounded guidance without exposing the diagnostic', () => {
  for (const [error, hint] of [
    ["EPERM: operation not permitted, open '/example/.npmrc'", /credential-free/],
    ['spawn /example/Electron.app EPERM', /desktop.verify if offered/],
    ['xcrun: could not write /example/cache: Permission denied', /authorized Simulator runner/],
    ['Error: connect EPERM /example/service.sock', /localhost port/],
    ['connection to server on socket "/example/.s.PGSQL.5432" failed: Operation not permitted', /localhost port/],
    ['dial unix /example/run: connect: operation not permitted', /localhost port/],
    ['Error: connect EPERM 192.0.2.1:443', /which operation failed/],
    [
      'sysmon request failed with error: sysmond service not found\npgrep: Cannot get process list',
      /Start and stop it in one command/,
    ],
    ['EACCES /example/output', /which operation failed/],
  ] as const) {
    assert.match(commandPermissionHint(error), hint)
    assert.doesNotMatch(commandPermissionHint(error), /example/)
  }
  assert.equal(commandPermissionHint('fixture assertion failed'), '')
})

test(
  'a disposable assignment receives socket guidance from the real command failure',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { run } = await handoff(t)
    const socket = '/tmp/wp-fixture-' + randomUUID() + '.sock'
    const result = await run('node', [
      '-e',
      `const s = require('node:net').createServer(); s.listen(${JSON.stringify(socket)},()=>s.close())`,
    ])
    const child = result.data as { exitCode?: number; stderr?: string } | null
    if (child?.exitCode === 71 && child.stderr?.trim() === 'sandbox-exec: sandbox_apply: Operation not permitted')
      return t.skip('This host cannot nest a sandbox.')
    assert.equal(result.outcome, 'failed', result.summary)
    assert.match(result.summary, /socket file there or in \$TMPDIR/)
    assert.ok(!result.summary.includes(socket))
  },
)
