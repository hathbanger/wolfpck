import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { createGardenScanner, scanGarden } from '../runtime/garden-scan.ts'

test('queued and running duplicates share a scan; Runbooks finishes while Garden is gated', async () => {
  const gate = Promise.withResolvers<void>()
  const started: string[] = []
  const scan = createGardenScanner(async (kind, root) => {
    started.push(`${kind}:${root}`)
    if (kind === 'code' && root === 'a') await gate.promise
    return undefined as never
  })
  const garden = scan('code', 'a')
  const queued = scan('code', 'b')
  assert.equal(scan('code', 'b'), queued)
  try {
    await setImmediate()
    assert.deepEqual(started, ['code:a'])
    assert.equal(scan('code', 'a'), garden)
    const runbooks = scan('runbooks', 'a')
    assert.equal(scan('runbooks', 'a'), runbooks)
    let completed = false
    void runbooks.then(() => { completed = true })
    await setImmediate()
    assert.equal(completed, true, 'Runbooks must finish before the Garden gate opens')
    assert.deepEqual(started, ['code:a', 'runbooks:a'])
  } finally {
    gate.resolve()
    await Promise.all([garden, queued])
  }
  assert.deepEqual(started, ['code:a', 'runbooks:a', 'code:b'])
  await scan('code', 'a')
  assert.equal(started.at(-1), 'code:a')
})

test('a failed scan releases its lane and can be retried', async () => {
  let fail = true
  const started: string[] = []
  const scan = createGardenScanner(async (_kind, root) => {
    started.push(root)
    if (root === 'a' && fail) throw Error('fixture scan failed')
    return undefined as never
  })
  const failing = scan('runbooks', 'a')
  assert.equal(scan('runbooks', 'a'), failing)
  const queued = scan('runbooks', 'b')
  await assert.rejects(failing, /fixture scan failed/)
  await queued
  fail = false
  await scan('runbooks', 'a')
  assert.deepEqual(started, ['a', 'b', 'a'])
})

test('real workers recover after a missing homebase and read fresh edits', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wp-garden-worker-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'home')
  await assert.rejects(scanGarden('code', root), { code: 'ENOENT' })
  await assert.rejects(scanGarden('runbooks', root), { code: 'ENOENT' })
  await mkdir(join(root, 'runbooks'), { recursive: true })
  const doc = join(root, 'runbooks/deploy.md')
  await writeFile(doc, '# Original\n\n1. Open the ledger.\n')
  await writeFile(join(root, 'initial.ts'), 'export const original = 1\n')
  const [garden, runbooks] = await Promise.all([scanGarden('code', root), scanGarden('runbooks', root)])
  assert.equal(garden.modules, 1)
  assert.equal(runbooks.runbooks[0]?.title, 'Original')
  await writeFile(doc, '# Updated\n\n1. Open the ledger.\n')
  await writeFile(join(root, 'added.ts'), 'export const added = 2\n')
  const [freshGarden, freshRunbooks] = await Promise.all([scanGarden('code', root), scanGarden('runbooks', root)])
  assert.equal(freshGarden.modules, 2)
  assert.equal(freshRunbooks.runbooks[0]?.title, 'Updated')
})
