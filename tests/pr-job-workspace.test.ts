import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openPrJobWorkspace, type PrJobBinding } from '../runtime/toolkit/pr-job-workspace.ts'

const job: PrJobBinding = {
  pack: 'pack', repository: 'test/repo', task: 'first', branch: 'wolfpack/first',
  revision: 'a'.repeat(40), publication: true,
}

test('two PR jobs can write and check the same path without touching the owner checkout', async t => {
  const home = mkdtempSync(join(tmpdir(), 'pr-job-test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const pack = join(home, 'pack'), owner = join(home, 'owner')
  mkdirSync(pack)
  mkdirSync(owner)
  writeFileSync(join(owner, 'same.txt'), 'uncommitted owner edit')
  const first = await openPrJobWorkspace(pack, job)
  const second = await openPrJobWorkspace(pack, { ...job, branch: 'wolfpack/second', task: 'second' })
  const review = await openPrJobWorkspace(pack, { ...job, task: 'review', publication: false })
  try {
    assert.notEqual(first.work, review.work)
    await assert.rejects(openPrJobWorkspace(pack, { ...job, task: 'second', revision: 'b'.repeat(40) }), /holds this PR job lease/)
    const ready = Promise.withResolvers<void>()
    let arrivals = 0
    await Promise.all([first, second].map(async (workspace, i) => {
      writeFileSync(join(workspace.work, 'same.txt'), String(i))
      if (++arrivals === 2) ready.resolve()
      await ready.promise
      workspace.assertOwned()
      assert.equal(readFileSync(join(workspace.work, 'same.txt'), 'utf8'), String(i))
    }))
    await first.close()
    assert(!existsSync(first.temp))
    second.assertOwned()
    review.assertOwned()
    assert.equal(readFileSync(join(owner, 'same.txt'), 'utf8'), 'uncommitted owner edit')
  } finally {
    await first.close()
    await second.close()
    await review.close()
  }
  await (await openPrJobWorkspace(pack, job)).close()
})

test('a missing or replaced checkout fails closed, including on retry', async t => {
  const pack = mkdtempSync(join(tmpdir(), 'pr-job-test-'))
  t.after(() => rmSync(pack, { recursive: true, force: true }))
  const workspace = await openPrJobWorkspace(pack, job)
  const original = workspace.work + '-original'
  renameSync(workspace.work, original)
  assert.throws(() => workspace.assertOwned(), /missing or was replaced/)
  mkdirSync(workspace.work)
  writeFileSync(join(workspace.work, 'unrelated.txt'), 'preserve me')
  assert.throws(() => workspace.assertOwned(), /missing or was replaced/)
  await workspace.close()
  await assert.rejects(openPrJobWorkspace(pack, job), /interrupted PR checkout was replaced/)
  assert.equal(readFileSync(join(workspace.work, 'unrelated.txt'), 'utf8'), 'preserve me')
  // After the operator restores the owned checkout, reclaim only that attempt.
  renameSync(workspace.work, join(pack, 'unrelated'))
  renameSync(original, workspace.work)
  const resumed = await openPrJobWorkspace(pack, job)
  try {
    assert(!existsSync(workspace.temp))
    assert.notEqual(resumed.work, workspace.work)
    assert.equal(readFileSync(join(pack, 'unrelated', 'unrelated.txt'), 'utf8'), 'preserve me')
  } finally { await resumed.close() }

  const pause = Promise.withResolvers<void>()
  const failure = new Error('injected removal failure')
  const next = await openPrJobWorkspace(pack, job, async () => {
    await pause.promise
    throw failure
  })
  const closing = next.close()
  const rejected = assert.rejects(closing, error => error === failure)
  try {
    assert.equal(next.close(), closing)
    await assert.rejects(openPrJobWorkspace(pack, job), /holds this PR job lease/)
    assert(existsSync(next.temp))
  } finally { pause.resolve() }
  await rejected
  await (await openPrJobWorkspace(pack, job)).close()
  assert(!existsSync(next.temp))
})
