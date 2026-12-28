import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { agentPrincipal, checkCommandSource, checkHostAction, discover } from '../runtime/toolkit/host.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { assignmentLimits } from '../runtime/toolkit/assignment-limits.ts'
import type { Principal } from '../runtime/toolkit/contracts.ts'

const repository = 'example/synthetic-chart'
const url = `https://github.com/${repository}/issues/7`

function fixture(t: { after: (cleanup: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-assignment-limits-'))
  const packs = join(dir, 'profile', 'packs'),
    homebase = join(dir, 'chart')
  mkdirSync(packs, { recursive: true })
  mkdirSync(homebase)
  const p = new Pack(packs, randomUUID(), 'Synthetic chart')
  saveWorkspace(p, 'Synthetic chart', resolveWorkspace({ homebase }, packs).settings)
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Anvil', 'Investigates chart evidence', 'A', { provider: 'ollama', model: 'fixture' })
  p.message(thread, 'Inspect the synthetic chart.')
  const task = p.claim()!
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
  const owner = agentPrincipal(p, task, run)
  // The two scoped shapes: neither has the live homebase.
  const scoped = { ...owner, privateAccess: false, workspaceAssignment: false }
  const consult: Principal = { ...scoped, readOnlyScope: 'task', readOnlyTask: true }
  const build: Principal = { ...scoped, issueBuild: { task: task.id, url, repository, base: 'main' } }
  return { p, owner, consult, build }
}

const workspaceRun = { location: 'workspace', command: 'ls' }
const close = { action: 'close', target: url }

// Makes each call that the offered description invites, and counts the refusals.
async function followOffers(p: Pack, c: Principal) {
  const offered = discover(p, c)
  const description = (id: string) => offered.find((tool) => tool.id === id)!.description
  const kit = accountToolkit(p, c, AbortSignal.timeout(10000))
  let refused = 0
  if (description('computer.run').includes('Use location=workspace'))
    if ((await kit.call('computer.run', workspaceRun)).outcome === 'denied') refused++
  if (c.issueBuild && description('github.issue_update').includes('Close Pack issues'))
    if ((await kit.call('github.issue_update', close)).outcome === 'denied') refused++
  return refused
}

test('scoped jobs are not offered calls that are then refused', async (t) => {
  const { p, owner, consult, build } = fixture(t)
  const counts = { consult: await followOffers(p, consult), build: await followOffers(p, build) }
  t.diagnostic('refusals from following the offered descriptions: ' + JSON.stringify(counts))
  assert.deepEqual(counts, { consult: 0, build: 0 })
  const direct = discover(p, owner).find((tool) => tool.id === 'computer.run')!
  assert.match(direct.description, /Use location=workspace/)
})

test('the same out-of-scope calls are still refused', async (t) => {
  const { p, consult, build } = fixture(t)
  for (const c of [consult, build])
    assert.equal(
      (await accountToolkit(p, c, AbortSignal.timeout(10000)).call('computer.run', workspaceRun)).outcome,
      'denied',
    )
  assert.equal(
    (await accountToolkit(p, build, AbortSignal.timeout(10000)).call('github.issue_update', close)).outcome,
    'denied',
  )
})

test('a homebase check the recipient cannot do is not sent as written', (t) => {
  const { owner, build } = fixture(t)
  const handoff = { focus: 'review', topic: 'Verify the change in the Pack homebase.' }
  assert.throws(() => checkHostAction(build, 'team.consult', { ...handoff }), /location=inputs/)
  assert.throws(
    () => checkHostAction(build, 'team.consult', { topic: url, additional: [{ note: handoff.topic }] }),
    /location=inputs/,
  )
  checkHostAction(owner, 'team.consult', { ...handoff })
  checkHostAction(build, 'team.consult', { focus: 'constraint', topic: url })
  checkHostAction(build, 'team.consult', { topic: url, note: 'Do not run anything in the homebase.' })
})

test('homebase requests are recognized however the sentence is ordered', (t) => {
  const { build } = fixture(t)
  const send = (topic: string) => () => checkHostAction(build, 'team.consult', { topic })
  for (const topic of [
    `Verify https://github.com/${repository}/pull/8 at commit ${'0a1b2c3d'.repeat(5)} in the Pack homebase.`,
    'In the Pack homebase, verify the change.',
    'Execute the tests in the Pack homebase.',
    'Running the tests in the homebase is required.',
    'Use the Pack homebase. Verify the change.',
    'Verify in the homebase that the button is not clipped.',
    'Run a homebase verification.',
  ])
    assert.throws(send(topic), /location=inputs/, topic)
  for (const topic of [
    'Check the docs that describe the homebase setting.',
    'Do not run anything in the homebase.',
    'The change cannot be tested in the homebase.',
    'Verify with location=inputs instead of in the homebase.',
  ])
    assert.doesNotThrow(send(topic), topic)
})

test('a refused homebase read names the tool that can do it', (t) => {
  const { p, consult } = fixture(t)
  const run =
    (command: string, ...args: string[]) =>
    () =>
      checkCommandSource(p, consult, 'computer.run', { location: 'workspace', command, args })
  assert.throws(run('git', 'grep', '-n', 'Share', 'origin/main'), /homebase is unavailable.*knowledge\.search/)
  assert.throws(
    run('git', 'show', 'origin/main:README.md'),
    /homebase is unavailable.*github\.repository with revision and path/,
  )
  assert.throws(run('git', 'ls-remote', 'origin'), /homebase is unavailable.*github\.pull_request with action=inspect/)
  assert.throws(run('xcodebuild', '-version'), /homebase is unavailable.*report it as unverified/)
})

test('turn instructions name only the limits that apply', (t) => {
  const { owner, consult, build } = fixture(t)
  assert.equal(assignmentLimits(owner), '')
  assert.match(assignmentLimits(consult), /location=inputs/)
  assert.doesNotMatch(assignmentLimits(consult), /issues\/7/)
  assert.match(assignmentLimits(build), /comment only on https:\/\/github\.com\/example\/synthetic-chart\/issues\/7/)
})
