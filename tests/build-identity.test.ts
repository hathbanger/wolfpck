import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { rendererIdentityFile, requireMatchingRenderer, sourceBuildIdentity, sourceInputPaths } from '../scripts/build-identity.ts'
import { sameBuild } from '../ui/version.ts'

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-build-identity-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  for (const path of sourceInputPaths) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    cpSync(new URL('../' + path, import.meta.url), join(root, path), { recursive: true })
  }
  mkdirSync(join(root, 'dist'))
  return root
}

test('rejects a stale renderer after a source edit on the same dirty checkout', (t) => {
  const override = process.env.WOLFPACK_COMMIT
  delete process.env.WOLFPACK_COMMIT
  t.after(() => { if (override !== undefined) process.env.WOLFPACK_COMMIT = override })
  const root = fixture(t)
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' })
  git('init', '-q')
  git('add', 'ui/version.ts')
  git('-c', 'user.name=Build Test', '-c', 'user.email=build-test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')
  const changed = join(root, 'ui/version.ts')
  writeFileSync(changed, 'export const copy = "first dirty renderer"\n')
  const first = sourceBuildIdentity(root)
  const manifest = join(root, 'dist', rendererIdentityFile)
  writeFileSync(manifest, JSON.stringify(first))
  assert.deepEqual(requireMatchingRenderer(root), first)

  writeFileSync(changed, 'export const copy = "second dirty renderer"\n')
  const second = sourceBuildIdentity(root)
  assert.ok(first.commit)
  assert.equal(first.commit, second.commit)
  assert.equal(first.dirty, true)
  assert.equal(second.dirty, true)
  assert.equal(sameBuild(first, second), false)
  assert.throws(() => requireMatchingRenderer(root), /renderer was built from different source inputs/)

  writeFileSync(manifest, JSON.stringify(second))
  assert.deepEqual(requireMatchingRenderer(root), second)
  writeFileSync(join(root, 'brand/wolfpack-product.svg'), '<svg/>')
  assert.throws(() => requireMatchingRenderer(root), /renderer was built from different source inputs/)
  writeFileSync(manifest, JSON.stringify(sourceBuildIdentity(root)))
  writeFileSync(join(root, 'runtime/new-input.ts'), 'export const value = 42\n')
  assert.throws(() => requireMatchingRenderer(root), /renderer was built from different source inputs/)
})

test('a packaged runtime reports the stamped source identity without Git or a matching environment', (t) => {
  const root = fixture(t)
  const identity = sourceBuildIdentity(root)
  const manifest = join(root, 'dist', rendererIdentityFile)
  assert.throws(() => requireMatchingRenderer(root), /Cannot read the renderer build identity/)
  writeFileSync(manifest, JSON.stringify({ ...identity, sourceFingerprint: 'bad' }))
  assert.throws(() => requireMatchingRenderer(root), /Cannot read the renderer build identity/)
  writeFileSync(manifest, JSON.stringify(identity))
  writeFileSync(join(root, 'build-info.json'), JSON.stringify(requireMatchingRenderer(root)))
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', `import { buildInfo } from './runtime/version.ts'; console.log(JSON.stringify(buildInfo()))`], {
    cwd: root,
    env: { ...process.env, WOLFPACK_COMMIT: 'different' },
    encoding: 'utf8',
  })
  const { started, ...actual } = JSON.parse(output)
  assert.ok(started > 0)
  assert.deepEqual(actual, identity)
})
