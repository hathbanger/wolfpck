import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { isWatcher, parseProcesses, planSweep, rememberGroup, seconds, sweepProcesses, trackedGroups, trackProcessGroups } from '../runtime/process-hygiene.ts'
import { runTerminal } from '../runtime/toolkit/terminal.ts'

const pack = '11111111-1111-4111-8111-111111111111', done = '22222222-2222-4222-8222-222222222222', live = '33333333-3333-4333-8333-333333333333'
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

test('ps elapsed times parse to seconds', () => {
  assert.equal(seconds('05'), 5)
  assert.equal(seconds('01:05'), 65)
  assert.equal(seconds('02:01:05'), 7265)
  assert.equal(seconds('01-11:42:13'), 128533)
})

test('a group is stopped only when its task has ended, it is past the grace period and its processes started after it was recorded', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-groups-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  trackProcessGroups(join(dir, 'groups.json'))
  const now = 10 * 3600_000
  rememberGroup(500, { pack, root: done }, now - 2 * 3600_000)
  rememberGroup(600, { pack, root: live }, now - 2 * 3600_000)
  rememberGroup(700, { pack, root: done }, now - 60_000)
  rememberGroup(800, { pack, root: done }, now - 2 * 3600_000)
  rememberGroup(900, { pack, root: done }, now - 2 * 3600_000)
  assert.equal(JSON.parse(readFileSync(join(dir, 'groups.json'), 'utf8')).length, 5)
  const procs = parseProcesses([
    '  501   500 01:50:00 npm test',
    '  601   600 01:50:00 node server.js',
    '  701   700 00:30 npm ci',
    '  901   900 03:00:00 vim notes.md',
    '  104   104 05-20:29:30 /usr/libexec/git-core/git fsmonitor--daemon run --detach --ipc-threads=8',
  ].join('\n'))
  const { keep, stop } = planSweep(procs, (_p, root) => root === live, { now })
  assert.deepEqual(stop.map(g => g.pgid), [500])
  assert.deepEqual(keep.map(g => g.pgid), [600, 700])
  assert.deepEqual(procs.filter(isWatcher).map(p => p.pid), [104])
})

test('agent terminal commands record their process group and keep git fsmonitor off', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-groups-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  trackProcessGroups(join(dir, 'groups.json'))
  const reply = await runTerminal({ command: '/bin/sh', args: ['-c', 'git config core.fsmonitor'] }, new AbortController().signal, undefined, { pack, root: done })
  assert.equal(reply.outcome === 'ok' && reply.stdout.trim(), 'false')
  assert.deepEqual(trackedGroups().map(g => [g.pack, g.root]), [[pack, done]])
})

test('a background process outliving its finished task is stopped, and one from a running task is kept', { skip: process.platform === 'win32' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-groups-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  trackProcessGroups(join(dir, 'groups.json'))
  const pid = async (root: string) => {
    const reply = await runTerminal({ command: '/bin/sh', args: ['-c', 'nohup /bin/sleep 300 >/dev/null 2>&1 & echo $!'] }, new AbortController().signal, undefined, { pack, root })
    return Number(reply.outcome === 'ok' && reply.stdout.trim())
  }
  const stray = await pid(done), kept = await pid(live)
  t.after(() => { for (const p of [stray, kept]) try { process.kill(p, 'SIGKILL') } catch { /* gone */ } })
  assert.doesNotThrow(() => process.kill(stray, 0))
  const swept = await sweepProcesses((_p, root) => root === live, { minAge: 0 })
  assert.deepEqual(swept.groups.map(g => g.root), [done])
  await sleep(300)
  assert.throws(() => process.kill(stray, 0))
  assert.doesNotThrow(() => process.kill(kept, 0))
  assert.deepEqual(trackedGroups().map(g => g.root), [live])
})
