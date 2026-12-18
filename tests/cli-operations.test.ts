import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { requestSupervisedRestart, supervisorStdout } from '../server/launch-agent.ts'

const cli = (root: string, ...args: string[]) => spawnSync(process.execPath,
  [join(import.meta.dirname, '../server/ctl.ts'), '--root', root, ...args], { encoding: 'utf8', timeout: 5000 })

test('logs print only allowlisted metadata in text and JSON Lines, never the stored payload', t => {
  const root = mkdtempSync(join(tmpdir(), 'wp-cli-log-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.equal(cli(root, 'logs').status, 1)
  mkdirSync(join(root, 'server'))
  const at = '2026-12-11T00:00:00.000Z'
  writeFileSync(supervisorStdout(root), [
    JSON.stringify({ at, event: 'listening', root: 'private-data' }),
    JSON.stringify({ at, event: 'error', message: 'synthetic-secret', path: 'private-command' }),
    JSON.stringify({ at, event: 'auth.failed', status: 401, header: 'synthetic-secret' }),
    JSON.stringify({ at, event: 'command.failed', status: 'synthetic-secret', args: 'private-command' }),
    JSON.stringify({ at, event: 'runtime.child.exit', code: 23, error: 'synthetic-secret' }),
    JSON.stringify({ at, event: 'runtime.child.exit', code: 'synthetic-secret' }),
    JSON.stringify({ at, event: 'synthetic-secret' }),
    JSON.stringify({ at: 'private-message', event: 'listening' }),
    'not JSON',
  ].join('\n'))
  const text = cli(root, 'logs')
  assert.equal(text.status, 0, text.stderr)
  assert.equal(text.stdout, `${at} listening\n${at} error\n${at} auth.failed\n${at} command.failed\n${at} runtime.child.exit\n${at} runtime.child.exit\n`)
  const json = cli(root, 'logs', '--json')
  assert.equal(json.status, 0, json.stderr)
  assert.deepEqual(json.stdout.trim().split('\n').map(line => JSON.parse(line)),
    [
      { at, event: 'listening' }, { at, event: 'error' },
      { at, event: 'auth.failed', status: 401 }, { at, event: 'command.failed' },
      { at, event: 'runtime.child.exit', code: 23 }, { at, event: 'runtime.child.exit' },
    ])
})

test('restart signals only the running launchd job that matches root and pid', () => {
  const service = 'gui/501/com.wolfpack.wolfpackd'
  const root = '/disposable/root with spaces'
  const calls: string[][] = []
  let killOk = true
  const options = { uid: 501, platform: 'darwin' as const, run(args: string[]) {
    calls.push(args)
    return { ok: args[0] === 'print' || killOk, error: '', output: `\n\tstdout path = ${supervisorStdout(root)}\n\tpid = 601\n` }
  } }
  assert.throws(() => requestSupervisedRestart('/other', 601, options), /matches this root/)
  assert.throws(() => requestSupervisedRestart(root, 602, options), /matches this root/)
  assert.deepEqual(calls.splice(0), [['print', service], ['print', service]])
  requestSupervisedRestart(root, 601, options)
  assert.deepEqual(calls.splice(0), [['print', service], ['kill', 'SIGTERM', service]])
  killOk = false
  assert.throws(() => requestSupervisedRestart(root, 601, options), /Could not request/)
})
