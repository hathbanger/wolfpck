import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { tempDir } from './fixtures/pack.ts'

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function until(ready: () => boolean, message: string) {
  for (let i = 0; i < 200; i++) {
    if (ready()) return
    await delay(50)
  }
  assert.fail(message)
}

test('a check GitHub cancelled stops its tests, including helpers in their own process group', async (t) => {
  const dir = tempDir(t, 'wolfpack-ci-abandoned-')
  const pids = join(dir, 'pids'),
    cleaned = join(dir, 'cleaned')
  const watcher = join(import.meta.dirname, '../scripts/ci-abandoned.mjs')
  writeFileSync(
    join(dir, 'tests.mjs'),
    `
    import { spawn } from 'node:child_process'
    import { writeFileSync } from 'node:fs'
    import { stopWhenAbandoned } from ${JSON.stringify(watcher)}
    const helper = spawn('sleep', ['120'], { detached: true, stdio: 'ignore' })
    await stopWhenAbandoned(() => writeFileSync(${JSON.stringify(cleaned)}, ''), 100)
    writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + helper.pid)
    setInterval(() => {}, 1000)
  `,
  )
  writeFileSync(join(dir, 'ci-run.sh'), `"${process.execPath}" "${join(dir, 'tests.mjs')}"\nexit 1\n`)
  writeFileSync(join(dir, 'step.sh'), `bash ${join(dir, 'ci-run.sh')} checks\nexit 1\n`)
  const step = spawn('bash', [join(dir, 'step.sh')], { stdio: 'ignore' })
  let started: number[] = []
  t.after(() => {
    step.kill('SIGKILL')
    for (const pid of started) if (alive(pid)) process.kill(pid, 'SIGKILL')
  })
  await until(() => existsSync(pids) && readFileSync(pids, 'utf8').includes(' '), 'the tests never started')
  started = readFileSync(pids, 'utf8').split(' ').map(Number)
  await delay(500)
  assert.deepEqual(started.map(alive), [true, true], 'a check GitHub still owns keeps running')

  step.kill('SIGTERM')
  await until(() => !started.some(alive), 'the tests kept running after their step ended')
  assert.ok(existsSync(cleaned))
})
