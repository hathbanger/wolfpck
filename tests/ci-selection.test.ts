import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { selectChecks, verifyChecks } from '../scripts/ci-selection.mjs'

test('CI selects the smallest applicable suite and defaults to full coverage', () => {
  assert.equal(selectChecks(['README.md', 'docs/ops/backups.md'], true), 'docs')
  assert.equal(selectChecks(['ui/LiveMessage.tsx', 'docs/ops/backups.md'], true), 'renderer')
  assert.equal(selectChecks(['index.html'], false), 'renderer')
  assert.equal(selectChecks(['server/main.ts'], true), 'server')
  assert.equal(selectChecks(['server/main.ts'], false), 'full')
  for (const paths of [
    [],
    ['runtime/service.ts'],
    ['desktop/main.cjs'],
    ['runtime/peer-transport.ts'],
    ['scripts/build-codex-guard.mjs'],
    ['package-lock.json'],
    ['.github/workflows/ci.yml'],
    ['scripts/ci-selection.mjs'],
    ['new-tool/entry.ts'],
    ['ui/LiveMessage.tsx', 'server/main.ts'],
    ['docs/ops/backups.md', 'vite.config.ts'],
  ]) assert.equal(selectChecks(paths, true), 'full', paths.join(', '))
})

test('the stable CI check passes only when the applicable work succeeds', () => {
  assert.doesNotThrow(() => verifyChecks('docs', 'success', 'skipped'))
  for (const scope of ['renderer', 'server', 'full']) {
    assert.doesNotThrow(() => verifyChecks(scope, 'success', 'success'))
    for (const result of ['skipped', 'failure', 'cancelled'])
      assert.throws(() => verifyChecks(scope, 'success', result), /required/)
  }
  assert.throws(() => verifyChecks('', 'success', 'skipped'), /required/)
  assert.throws(() => verifyChecks('docs', 'success', 'failure'), /required/)
  assert.throws(() => verifyChecks('docs', 'failure', 'skipped'), /select/)
})

test('the CI entry point reads the proposed merge from a symlinked checkout path', (t) => {
  const checkout = mkdtempSync(join(tmpdir(), 'wolfpack-ci-selection-'))
  t.after(() => rmSync(checkout, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, stdio: 'pipe' })
  git('init', '-b', 'main')
  git('config', 'user.name', 'CI fixture')
  git('config', 'user.email', 'fixture@example.test')
  git('config', 'commit.gpgsign', 'false')
  writeFileSync(join(checkout, 'package.json'), '{}')
  writeFileSync(join(checkout, 'README.md'), 'Original')
  git('add', 'package.json', 'README.md')
  git('commit', '-m', 'Base')
  git('switch', '-c', 'docs')
  writeFileSync(join(checkout, 'README.md'), 'Updated')
  git('commit', '-am', 'Update documentation')
  git('switch', 'main')
  git('merge', '--no-ff', '-m', 'Proposed merge', 'docs')
  const script = join(checkout, 'select.mjs')
  symlinkSync(fileURLToPath(new URL('../scripts/ci-selection.mjs', import.meta.url)), script)
  const select = (event: string) => execFileSync(process.execPath, [script, 'select'], {
    cwd: checkout,
    env: { ...process.env, GITHUB_EVENT_NAME: event },
    encoding: 'utf8',
  }).trim()
  assert.equal(select('pull_request'), 'docs')
  assert.equal(select('workflow_dispatch'), 'full')
})
