import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

test('CI uses fresh Fly measurements only for ordering, runs every selected file and propagates failures', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'wp-ci-plan-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(join(cwd, 'tests/fixtures'), { recursive: true })
  mkdirSync(join(cwd, '.wolfpack'))
  const order = join(cwd, 'order')
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: cwd }
  delete env.NODE_TEST_CONTEXT
  const preload = join(cwd, 'tests/fixtures/use-pack-template.ts')
  writeFileSync(preload, "process.env.PRELOADED='yes'")
  const files = ['first', 'slow', 'last'].map((name) => 'tests/' + name + '.test.ts')
  for (const file of files)
    writeFileSync(
      join(cwd, file),
      `
    import {appendFileSync,existsSync} from 'node:fs'
    import test from 'node:test'
    import assert from 'node:assert/strict'
    test('fixture',()=>{
      assert.equal(process.env.PRELOADED,'yes')
      assert.ok(existsSync(process.env.WOLFPACK_TEST_PACK_TEMPLATE))
      appendFileSync('order', '${file}\\n')
      if (process.env.FAIL_FILE==='${file}') throw Error('intentional test failure')
    })
  `,
    )
  const invoke = (at: number, fail = '', name = files[1]) => {
    writeFileSync(order, '')
    writeFileSync(
      join(cwd, '.wolfpack/ci-test-times.json'),
      JSON.stringify({
        v: 1,
        sha: 'a'.repeat(40),
        at,
        timings: [
          { file: name, ms: 60000 },
          { file: 'tests/absent.test.ts', ms: 90000 },
        ],
      }),
      { mode: 0o600 },
    )
    const result = spawnSync(process.execPath, [resolve('scripts/ci-tests.mjs'), '1', ...files], {
      cwd,
      env: { ...env, FAIL_FILE: fail },
      encoding: 'utf8',
      timeout: 30000,
    })
    assert.equal(result.status, fail ? 1 : 0, result.stderr + result.stdout)
    return readFileSync(order, 'utf8').trim().split('\n')
  }
  assert.deepEqual(invoke(Date.now()), [files[1], files[0], files[2]])
  assert.deepEqual(invoke(Date.now(), files[1]), [files[1], files[0], files[2]])
  assert.deepEqual(invoke(0), files)
  assert.deepEqual(invoke(Date.now(), '', '../bad.test.ts'), files)
})
