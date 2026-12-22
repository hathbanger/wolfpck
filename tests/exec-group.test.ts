import assert from 'node:assert/strict'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { execGroup } from '../runtime/exec-group.ts'
import { runSelectedTests } from '../runtime/toolkit/pull-request.ts'
import { tempDir } from './fixtures/pack.ts'

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function gone(pids: number[]) {
  for (let i = 0; i < 100 && pids.some(alive); i++) await delay(50)
  return !pids.some(alive)
}
const options = (cwd: string, more = {}) => ({
  cwd,
  env: { PATH: '/usr/bin:/bin' },
  signal: new AbortController().signal,
  timeout: 15_000,
  maxBuffer: 1000,
  ...more,
})
const helper = (
  then: string,
) => `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  require('node:fs').writeFileSync('pids', process.pid + ' ' + c.pid); ${then}`
const pids = (dir: string) => readFileSync(join(dir, 'pids'), 'utf8').split(' ').map(Number)

test('a command and everything it started stop together, however it ends', async (t) => {
  const run = (name: string, code: string, more = {}) => {
    const dir = tempDir(t, 'wp-group-')
    return { name, dir, done: execGroup(process.execPath, ['-e', code], options(dir, more)) }
  }
  const forever = helper('setInterval(() => {}, 1000)')
  const stop = new AbortController()
  const slow = run('timeout', forever, { timeout: 1500 })
  const cancelled = run('abort', forever, { signal: stop.signal })
  const failed = run('failure', helper("console.log('out'); console.error('err'); process.exitCode = 3; c.unref()"))
  const passed = run('success', helper("console.log('fine'); c.unref()"))
  const loud = run('output', helper("process.stdout.write('x'.repeat(5000)); setInterval(() => {}, 1000)"))
  const settled = Promise.all([
    assert.rejects(slow.done, { killed: true }),
    assert.rejects(cancelled.done, { name: 'AbortError', killed: true }),
    assert.rejects(failed.done, { killed: false, code: 3, stdout: 'out\n', stderr: 'err\n' }),
    assert.rejects(loud.done, { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout: 'x'.repeat(1000) }),
    passed.done.then((r) => assert.equal(r.stdout, 'fine\n')),
  ])
  for (let i = 0; i < 200 && !existsSync(join(cancelled.dir, 'pids')); i++) await delay(25)
  await delay(50)
  stop.abort()
  await settled
  for (const { name, dir } of [slow, cancelled, failed, passed, loud]) assert.equal(await gone(pids(dir)), true, name)
  await assert.rejects(execGroup('/no/such/command', [], options(slow.dir)), { code: 'ENOENT', killed: false })
})

test(
  'a cancelled pull request check leaves no test file or helper running',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const dir = realpathSync(tempDir(t, 'wp-check-'))
    writeFileSync(
      join(dir, 'hang.test.mjs'),
      `import test from 'node:test'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
test('hangs', async () => {
  const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  writeFileSync('pids', process.pid + ' ' + c.pid)
  await new Promise(() => setInterval(() => {}, 1000))
})
`,
    )
    const stop = new AbortController()
    const check = assert.rejects(runSelectedTests(dir, ['hang.test.mjs'], stop.signal))
    for (let i = 0; i < 400 && !existsSync(join(dir, 'pids')); i++) await delay(25)
    assert.ok(existsSync(join(dir, 'pids')), 'the check started')
    await delay(50)
    const started = pids(dir)
    assert.equal(started.every(alive), true)
    stop.abort()
    await check
    assert.equal(await gone(started), true)
  },
)
