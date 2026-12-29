import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { areaTests, selectChecks, usesAreaTests, verifyChecks, verifyFlyReceipts } from '../scripts/ci-selection.mjs'

test('CI selects the smallest applicable suite and defaults to full coverage', () => {
  assert.equal(selectChecks(['README.md', 'docs/ops/backups.md'], true), 'docs')
  assert.equal(selectChecks(['ui/LiveMessage.tsx', 'docs/ops/backups.md'], true), 'renderer')
  assert.equal(selectChecks(['index.html'], false), 'renderer')
  assert.equal(selectChecks(['ios/WolfpackApp/Sources/WolfpackRootView.swift', 'docs/Guide.md'], true), 'ios')
  assert.equal(selectChecks(['server/main.ts'], true), 'server')
  assert.equal(selectChecks(['server/main.ts'], false), 'full')
  for (const paths of [
    [],
    ['runtime/service.ts'],
    ['docs/Wolfpack_Agent_Prompts.md'],
    ['desktop/main.cjs'],
    ['runtime/peer-transport.ts'],
    ['scripts/build-codex-guard.mjs'],
    ['package-lock.json'],
    ['.github/workflows/ci.yml'],
    ['scripts/ci-selection.mjs'],
    ['new-tool/entry.ts'],
    ['ui/LiveMessage.tsx', 'server/main.ts'],
    ['ui/LiveMessage.tsx', 'ios/WolfpackApp/Sources/WolfpackRootView.swift'],
    ['docs/ops/backups.md', 'vite.config.ts'],
  ]) assert.equal(selectChecks(paths, true), 'full', paths.join(', '))
})

test('the stable CI check passes only when the applicable work succeeds', () => {
  assert.doesNotThrow(() => verifyChecks('docs', 'success', 'skipped'))
  for (const scope of ['renderer', 'ios', 'server', 'full']) {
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

test('a renderer or iOS change runs every test that names that area', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'wolfpack-ci-areas-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const write = (path: string, text: string) => {
    mkdirSync(join(repo, path, '..'), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  write('ui/Button.tsx', 'export const label = "Send"\n')
  write('runtime/plain.ts', 'export const one = 1\n')
  write('tests/fixtures/screens.ts', "export const screen = new URL('../../ui/Button.tsx', import.meta.url)\n")
  write('tests/imports-ui.test.ts', "import { label } from '../ui/Button.tsx'\n")
  write('tests/reads-ui.test.ts', "const dir = join(repo, 'ui')\n")
  write('tests/through-helper.test.ts', "import { screen } from './fixtures/screens.ts'\n")
  write('tests/reads-swift.test.ts', "const view = join(root, 'ios/App', name)\n")
  write('tests/unrelated.test.ts', "import { one } from '../runtime/plain.ts'\nconst gui = 'gui/501'; const client = 'radios'\n")
  assert.deepEqual(areaTests('renderer', repo), ['tests/imports-ui.test.ts', 'tests/reads-ui.test.ts', 'tests/through-helper.test.ts'])
  assert.deepEqual(areaTests('ios', repo), ['tests/reads-swift.test.ts'])
  assert.throws(() => areaTests('server', repo), /No test area/)
  assert.equal(usesAreaTests('renderer') && usesAreaTests('ios'), true)
  assert.equal(usesAreaTests('server') || usesAreaTests('full') || usesAreaTests('docs'), false)
})

test('in this checkout the renderer area still covers the tests CI used to list by hand', () => {
  const selected = new Set(areaTests('renderer', fileURLToPath(new URL('..', import.meta.url))))
  for (const name of ['appearance', 'builders-list', 'other-pack-activity', 'pack-home', 'pack-inbox', 'pasted-message',
    'reply-format', 'sidebar-file-drop', 'stop-reply-icon', 'transcript-scroll', 'visit-history', 'operator-lane-quiet'])
    assert.ok(selected.has(`tests/${name}.test.ts`), name)
})

test('requires independent matching Fly receipts or a successful local fallback', () => {
  const digest = '2'.repeat(64)
  verifyFlyReceipts('0', 'skipped', '', '')
  verifyFlyReceipts('1', 'success', digest, digest)
  verifyFlyReceipts('1', 'success', digest, 'local')
  verifyFlyReceipts('1', 'success', 'local', 'local')
  for (const result of ['failure', 'cancelled', 'skipped'])
    assert.throws(() => verifyFlyReceipts('1', result, digest, 'local'))
  assert.throws(() => verifyFlyReceipts('0', 'success', '', ''))
  assert.throws(() => verifyFlyReceipts('1', 'success', digest, '3'.repeat(64)))
  assert.throws(() => verifyFlyReceipts('1', 'success', 'local', digest))
  assert.throws(() => verifyFlyReceipts('1', 'success', '', ''))
  assert.throws(() => verifyFlyReceipts('1', 'success', '', 'local'))
  assert.throws(() => verifyFlyReceipts('1', 'success', digest, ''))
})

test('only a recorded failure before Fly dispatch permits a complete Mac fallback', () => {
  const digest = '2'.repeat(64)
  verifyFlyReceipts('1', 'failure', '', 'local', '1')
  for (const result of ['cancelled', 'skipped'])
    assert.throws(() => verifyFlyReceipts('1', result, '', 'local', '1'))
  for (const evidence of [undefined, '', '0'])
    assert.throws(() => verifyFlyReceipts('1', 'failure', '', 'local', evidence))
  for (const coverage of ['', digest])
    assert.throws(() => verifyFlyReceipts('1', 'failure', '', coverage, '1'))
  for (const produced of [digest, 'local'])
    assert.throws(() => verifyFlyReceipts('1', 'failure', produced, 'local', '1'))
})
