import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { workshopAutoMergeHold } from '../runtime/apps/pr-finish.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { tempDir, tempPack } from './fixtures/pack.ts'

const repo = 'acme/shops'
const watch = { repository: repo, number: 1603 }
const baseCandidate = {
  slipId: 'slip-1',
  draft: false,
  ciPassed: true,
  reproPassed: true,
  report: 'Reproduced in a disposable Pack and verified the clarified refusal copy through the original entry point.',
}

function makePack(t: TestContext, enabled: boolean) {
  const f = tempPack(t)
  const homebase = join(tempDir(t), 'repo')
  mkdirSync(homebase)
  const resolved = resolveWorkspace({ homebase }, f.dir).settings
  saveWorkspace(f.p, 'Test Pack', resolved)
  if (enabled) f.p.run('insert into pr_finish_policy values(1,?,?,?)', randomUUID(), repo, resolved.homebase)
  return f.p
}

test('holds when finishPolicy is disabled even if candidate is clean', async (t) => {
  const p = makePack(t, false)
  const result = await workshopAutoMergeHold(
    p,
    watch,
    { ...baseCandidate, files: [{ path: 'runtime/workshop/repeat-blocks.ts', added: 4, deleted: 2 }] },
    async () => {
      throw Error('should not call GitHub API when policy is off')
    },
  )
  assert.equal(result.allowed, false)
  assert.equal(result.hold, 'Finishing pull requests automatically is off')
})

test('allows a narrow non-sensitive fix PR when finishPolicy is enabled', async (t) => {
  const p = makePack(t, true)
  const result = await workshopAutoMergeHold(p, watch, baseCandidate, async (path) => {
    assert.equal(path, 'pulls/1603/files?per_page=100&page=1')
    return [
      { filename: 'runtime/workshop/repeat-blocks.ts', additions: 6, deletions: 2, status: 'modified' },
      { filename: 'tests/workshop-home.test.ts', additions: 14, deletions: 0, status: 'modified' },
    ]
  })
  assert.deepEqual(result, { allowed: true, reasons: [] })
})

test('holds when a PR renames a sensitive file or touches canonical sensitiveFiles()', async (t) => {
  const p = makePack(t, true)
  const renamed = await workshopAutoMergeHold(p, watch, baseCandidate, async () => [
    {
      filename: 'runtime/workshop/repeat-blocks.ts',
      previous_filename: 'runtime/authority/merge.ts',
      additions: 2,
      deletions: 1,
      status: 'renamed',
    },
  ])
  assert.equal(renamed.allowed, false)
  assert.match(renamed.reasons.join('; '), /runtime\/authority\/merge\.ts/)

  const deletedTest = await workshopAutoMergeHold(p, watch, baseCandidate, async () => [
    { filename: 'tests/workshop-home.test.ts', additions: 0, deletions: 20, status: 'removed' },
  ])
  assert.equal(deletedTest.allowed, false)
  assert.match(deletedTest.reasons.join('; '), /deletes tests/)
})

test('holds when a test is moved out of the test suite', async (t) => {
  const p = makePack(t, true)
  const moved = await workshopAutoMergeHold(p, watch, baseCandidate, async () => [
    {
      filename: 'runtime/workshop/example.ts',
      previous_filename: 'tests/example.test.ts',
      additions: 0,
      deletions: 0,
      status: 'renamed',
    },
  ])
  assert.equal(moved.allowed, false)
  assert.match(moved.reasons.join(', '), /deletes tests/)
})

test('holds when the change size cannot be verified', async (t) => {
  const p = makePack(t, true)
  for (const additions of ['unknown', -1, 0.1, null, undefined]) {
    const result = await workshopAutoMergeHold(p, watch, baseCandidate, async () => [
      { filename: 'runtime/workshop/example.ts', additions, deletions: 81, status: 'modified' },
    ])
    assert.equal(result.allowed, false)
    assert.match(result.reasons.join(', '), /invalid line counts/)
  }
})
