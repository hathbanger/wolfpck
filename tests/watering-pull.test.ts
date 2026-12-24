import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { numberedPatch, wateringPull } from '../runtime/watering-pull.ts'

const patch = '@@ -1,2 +10,3 @@ export\n keep()\n-old()\n+fresh()\n+more()'
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'watering-pull-')),
    home = join(root, 'home')
  execFileSync('git', ['init', '-q', home])
  execFileSync('git', ['-C', home, 'remote', 'add', 'origin', 'git@github.com:Example/project.git'])
  const p = new Pack(join(root, 'packs'), uuid(), 'Studio')
  p.agent('Ash', 'Lead', 'A', { provider: 'ollama', model: 'fixture' })
  p.run('update pack_workspace set homebase=? where id=1', home)
  t.after(() => {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const calls: string[] = []
  const pull = {
    title: 'Fix the gate',
    state: 'open',
    merged: false,
    draft: false,
    changed_files: 3,
    head: { sha: 'a'.repeat(40) },
  }
  const files: Record<string, unknown>[] = [
    {
      filename: 'src/big.ts',
      status: 'modified',
      additions: 1,
      deletions: 0,
      patch: '@@ -1 +1 @@\n+' + 'x'.repeat(40_000),
    },
    { filename: 'src/gate.ts', status: 'modified', additions: 2, deletions: 1, patch },
    {
      filename: 'config/credentials.ts',
      status: 'added',
      additions: 1,
      deletions: 0,
      patch: '@@ -0,0 +1 @@\n+do-not-show',
    },
  ]
  const read = async (endpoint: string) => {
    calls.push(endpoint)
    return endpoint.includes('/files') ? files : structuredClone(pull)
  }
  return { p, calls, pull, files, read }
}

test('a linked pull request brings its change with new-file line numbers, named files first', async (t) => {
  const f = fixture(t)
  const found = JSON.parse(
    (await wateringPull(f.p, 'Review https://github.com/example/project/pull/42, mostly gate.ts', f.read))!,
  )
  assert.equal(found.number, 42)
  assert.equal(found.commit, 'a'.repeat(40))
  assert.equal(found.files[0].path, 'src/gate.ts')
  assert.match(found.files[0].patch, /10\| {2}keep\(\)\n {5}\| -old\(\)\n {3}11\| \+fresh\(\)\n {3}12\| \+more\(\)/)
  assert.equal(found.files.find((file: { path: string }) => file.path === 'src/big.ts').cut, true)
  assert.doesNotMatch(JSON.stringify(found), /do-not-show/)
  assert.equal(
    found.files.find((file: { path: string }) => file.path === 'config/credentials.ts').problem,
    'not available in a room',
  )
})

test('only the homebase repository is read, and only when a pull request is named', async (t) => {
  const f = fixture(t)
  assert.equal(await wateringPull(f.p, 'See https://github.com/other/private/pull/42', f.read), undefined)
  assert.equal(await wateringPull(f.p, 'We shipped 42 things', f.read), undefined)
  assert.equal(f.calls.length, 0)
  assert.equal(JSON.parse((await wateringPull(f.p, 'Is PR #7 safe?', f.read))!).number, 7)
  assert.ok(f.calls.every((call) => call.startsWith('repos/Example/project/pulls/7')))
})

test('a push during the read, a GitHub failure and a very large change are said plainly', async (t) => {
  const f = fixture(t)
  let reads = 0
  const moving = async (endpoint: string) =>
    endpoint.includes('/files') ? f.files : { ...f.pull, head: { sha: String(reads++).repeat(40) } }
  assert.match((await wateringPull(f.p, 'PR #7', moving))!, /changed while it was being read/)
  assert.match(
    (await wateringPull(f.p, 'PR #7', async () => {
      throw Error('offline')
    }))!,
    /could not be read/,
  )
  f.files.splice(
    0,
    3,
    ...Array.from({ length: 12 }, (_, i) => ({
      filename: `src/f${i}.ts`,
      status: 'added',
      additions: 1,
      deletions: 0,
      patch: '@@ -0,0 +1 @@\n+' + 'y'.repeat(12_000),
    })),
  )
  const large = (await wateringPull(f.p, 'PR #7', f.read))!
  assert.ok(large.length < 70_000)
  assert.match(large, /ask for this file by name/)
  assert.match(
    (await wateringPull(f.p, 'PR #7 f11.ts', f.read))!,
    /"path":"src\/f11\.ts","status":"added","added":1,"removed":0,"patch"/,
  )
})

test('line numbers restart at every hunk', () => {
  assert.equal(numberedPatch('@@ -1 +1 @@\n+a\n@@ -9 +20 @@\n b').split('\n').at(-1), '   20|  b')
})
