// Run explicitly under the offline PR runner; ordinary npm test excludes this script.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { unlinkSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { dirname, join } from 'node:path'
import test from 'node:test'

test('the exact APNs fixture reports an IPv4 loopback listen denial', () => {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  delete env.NODE_TEST_WORKER_ID
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'tests/apns.test.ts'], {
    encoding: 'utf8', env, timeout: 12_000,
  })
  assert.ifError(run.error)
  assert.equal(run.status, 1, run.stdout + run.stderr)
  assert.match(run.stdout, /^  error: 'listen EPERM: operation not permitted 127\.0\.0\.1(?::\d+)?'$/m, run.stdout + run.stderr)
})

const denied = (syscall: string) => (error: NodeJS.ErrnoException) =>
  (error.code === 'EPERM' || error.code === 'EACCES') && error.syscall === syscall

test('the offline runner denies direct TCP to TEST-NET-1 before any response', async () => {
  const socket = connect({ host: '192.0.2.1', port: 443 })
  socket.setTimeout(1_000, () => socket.destroy(new Error('external probe timed out')))
  try { await assert.rejects(once(socket, 'connect'), denied('connect')) }
  finally { socket.destroy() }
})

test('the offline runner denies creating a file beside its disposable checkout', () => {
  const path = join(dirname(process.cwd()), 'wp-apns-denied-' + randomUUID())
  assert.throws(() => {
    writeFileSync(path, '', { flag: 'wx' })
    unlinkSync(path)
  }, denied('open'))
})
