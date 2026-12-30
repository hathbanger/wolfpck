import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { runTerminal } from '../runtime/toolkit/terminal.ts'
import { tempDir } from './fixtures/pack.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('a command that leaves work running in the background is reported as finished, and that work can still print', async (t) => {
  const done = join(tempDir(t, 'wolfpack-background-'), 'done')
  const script = '(/bin/sleep 2; echo late; echo done > "$0") & printf launched; exit 3'
  const result = await runTerminal({ command: '/bin/sh', args: ['-c', script, done] }, AbortSignal.timeout(20_000))
  assert.ok(result.outcome === 'ok')
  assert.equal(result.exitCode, 3)
  assert.match(result.stdout, /^launched/)
  assert.doesNotMatch(result.stdout, /late/)
  assert.equal(result.truncated, true)
  assert.equal(existsSync(done), false)
  for (let i = 0; i < 100 && !existsSync(done); i++) await sleep(100)
  assert.equal(existsSync(done), true)
})

test('a command still running at the timeout stays unconfirmed', async () => {
  const result = await runTerminal({ command: '/bin/sleep', args: ['10'] }, AbortSignal.timeout(100))
  assert.equal(result.outcome, 'unknown')
})

test('a process that left its group cannot hold up a command that was stopped', async (t) => {
  const file = join(tempDir(t, 'wolfpack-left-'), 'pid')
  const script = `const child = require('node:child_process').spawn('/bin/sleep', ['20'], { detached: true, stdio: 'inherit' })
    require('node:fs').writeFileSync(${JSON.stringify(file)}, String(child.pid)); setInterval(() => {}, 1000)`
  const stop = new AbortController()
  const running = runTerminal({ command: process.execPath, args: ['-e', script] }, stop.signal)
  while (!existsSync(file) || !readFileSync(file, 'utf8')) await sleep(50)
  const left = Number(readFileSync(file, 'utf8'))
  t.after(() => process.kill(left, 'SIGKILL'))
  const at = Date.now()
  stop.abort()
  assert.equal((await running).outcome, 'unknown')
  assert.ok(Date.now() - at < 5000, `${Date.now() - at} ms`)
})
