import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './fixtures/pack.ts'
import { inspectPath } from '../runtime/toolkit/github-repository.ts'
import { applyEdits, runSelectedTests } from '../runtime/toolkit/pull-request.ts'
import { editableFileLimit } from '../runtime/toolkit/sources.ts'

const oid = (n: number) => String(n).repeat(40)
const file = (path: string) => ({ path, mode: '100644', type: 'blob', sha: oid(9), size: 10 })
const folder = (path: string, sha: string) => ({ path, mode: '040000', type: 'tree', sha })

test('a guessed folder comes back with where the file really is', async () => {
  const trees: Record<string, object[]> = {
    [oid(1)]: [folder('apps', oid(2))],
    [oid(2)]: [folder('docs', oid(3))],
    [oid(3)]: [folder('src', oid(4))],
    [oid(1) + '?recursive=1']: [
      file('apps/web/layout.tsx'),
      file('apps/docs/src/app/layout.tsx'),
      file('.env/layout.tsx'),
    ],
  }
  const read = (path: string, all = trees) =>
    inspectPath(
      async (route) => {
        const tree = all[route.replace('git/trees/', '')]
        if (!tree) throw Error('unavailable')
        return { tree }
      },
      oid(1),
      path,
      0,
      new AbortController().signal,
    )
  await assert.rejects(
    read('apps/docs/app/layout.tsx'),
    /Same name elsewhere: apps\/docs\/src\/app\/layout\.tsx, apps\/web\/layout\.tsx\.$/,
  )
  await assert.rejects(read('apps/docs/app/missing.tsx'), /does not exist.*List apps\/docs/)
  const { [oid(1) + '?recursive=1']: _, ...listed } = trees
  await assert.rejects(read('apps/docs/app/layout.tsx', listed), /does not exist.*List apps\/docs/)
})

test('a large file can be edited, and one past the limit is named with its size', async (t) => {
  const dir = realpathSync(tempDir(t, 'wolf-limits-'))
  writeFileSync(join(dir, 'large.ts'), 'const start = 1\n' + '// line\n'.repeat(100_000))
  const edit = (path: string) => applyEdits(dir, [{ path, before: 'const start = 1', after: 'const start = 2' }])
  await edit('large.ts')
  assert.match(readFileSync(join(dir, 'large.ts'), 'utf8').slice(0, 20), /start = 2/)
  writeFileSync(join(dir, 'huge.ts'), 'const start = 1\n' + ' '.repeat(editableFileLimit))
  await assert.rejects(edit('huge.ts'), /huge\.ts is 2049 KB\. The limit here is 2048 KB/)
})

test(
  'an isolated run accepts a test file as large as the ones agents can edit',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const scratch = realpathSync(tempDir(t))
    writeFileSync(
      join(scratch, 'large.test.mjs'),
      "import test from 'node:test'\ntest('runs',()=>{})\n" + ('//' + 'x'.repeat(98) + '\n').repeat(3500),
    )
    assert.deepEqual(await runSelectedTests(scratch, ['large.test.mjs'], AbortSignal.timeout(30_000)), [
      'Passed large.test.mjs',
    ])
  },
)
