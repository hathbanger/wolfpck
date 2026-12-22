import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { watchStalls, type Stall } from '../server/stalls.ts'

function spinForever(ms: number) {
  const end = performance.now() + ms
  while (performance.now() < end) Math.sqrt(end)
}
function waitOnShell() {
  execFileSync('sleep', ['1'])
}

async function observed(block: () => void) {
  const stalls: Stall[] = []
  const stop = watchStalls((stall) => stalls.push(stall), 300)
  try {
    await wait(600)
    block()
    for (let i = 0; i < 100 && !stalls.length; i++) await wait(50)
    return stalls[0]
  } finally {
    stop()
  }
}

test('a busy loop is reported with the function that blocked the server', async () => {
  const stall = await observed(() => spinForever(1200))
  assert.ok(stall && stall.ms >= 800, JSON.stringify(stall))
  assert.ok(
    stall.samples.some((s) => s.stack.some((frame) => /^spinForever tests\/stalls\.test\.ts:\d+$/.test(frame))),
    JSON.stringify(stall),
  )
})

test('waiting on a child process shows the caller and little CPU', async () => {
  const stall = await observed(waitOnShell)
  assert.ok(stall && stall.cpu < stall.ms / 2, JSON.stringify(stall))
  assert.ok(
    stall.samples.some((s) => s.stack.some((frame) => frame.startsWith('waitOnShell '))),
    JSON.stringify(stall),
  )
})

test('a responsive server reports nothing and a stall does not hold up exit', async () => {
  const quiet: Stall[] = []
  const stop = watchStalls((stall) => quiet.push(stall), 2000)
  await wait(500)
  stop()
  assert.deepEqual(quiet, [])
  const code = `import { watchStalls } from './server/stalls.ts'
watchStalls(() => {}, 200)
setInterval(() => {}, 1000)
setTimeout(() => { const end = Date.now() + 900; while (Date.now() < end); process.exit(7) }, 500)`
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { timeout: 20_000, encoding: 'utf8' })
  assert.equal(run.status, 7, run.stderr)
  assert.doesNotMatch(run.stderr, /Waiting for the debugger/)
})
