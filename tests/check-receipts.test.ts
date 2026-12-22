import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { checksPrompt, isCheck, projectFiles } from '../runtime/toolkit/check-receipts.ts'
import { handoff, passing, project } from './fixtures/handoff.ts'
import { tempDir } from './fixtures/pack.ts'

const mac = { skip: process.platform !== 'darwin' && 'The homebase sandbox requires macOS.' }

test('only a command whose exit code is the verdict counts as a check', () => {
  for (const line of [
    'node --test tests/a.test.ts',
    'npm test',
    'npm run check',
    'npm run test:unit',
    'npx tsc --noEmit',
    'pnpm exec vitest run',
    'python3 -m pytest -q',
    'cargo test',
    'go vet ./...',
    'eslint src',
  ])
    assert.equal(isCheck(line.split(' ')[0], line.split(' ').slice(1)), true, line)
  for (const line of [
    'npm install',
    'npm run dev',
    'node server.js',
    'git status',
    'cat pytest',
    'eslint --fix src',
    'vitest --watch',
    'npx prettier --write .',
    'npm test --if-present',
    'pytest --collect-only',
    'jest --passWithNoTests',
    'cargo run',
  ])
    assert.equal(isCheck(line.split(' ')[0], line.split(' ').slice(1)), false, line)
  assert.equal(isCheck('sh', ['-c', 'npm test | tail']), false)
})

test('the project fingerprint follows file contents and leaves the repository alone', mac, async (t) => {
  const { root, git } = project(t)
  const read = () => projectFiles({ root, excluded: [] }, new AbortController().signal)
  const first = await read()
  assert.match(first!, /^[0-9a-f]{40}$/)
  mkdirSync(join(root, 'dist'))
  writeFileSync(join(root, 'dist', 'out.js'), 'built')
  assert.equal(await read(), first)
  writeFileSync(join(root, 'new.ts'), 'export {}\n')
  const index = readFileSync(join(root, '.git', 'index')),
    objects = git('count-objects')
  const edited = await read()
  assert.notEqual(edited, first)
  assert.deepEqual(readFileSync(join(root, '.git', 'index')), index)
  assert.equal(git('count-objects'), objects)
  git('add', '.')
  git('commit', '-qm', 'same files')
  assert.equal(await read(), edited)
  assert.equal(await projectFiles({ root: tempDir(t), excluded: [] }, new AbortController().signal), undefined)
})

test('a teammate’s passing check reaches the lead with the state of the files', mac, async (t) => {
  const f = await handoff(t)
  assert.equal((await f.run('node', ['--test', 'check.test.mjs'])).outcome, 'ok')
  await f.run('node', ['--test', 'missing.test.mjs'])
  await f.run('ls', [])
  assert.deepEqual(
    f.p.rows('select command,result from check_receipts order by rowid').map((row) => ({ ...row })),
    [
      { command: 'node --test check.test.mjs', result: 'passed' },
      { command: 'node --test missing.test.mjs', result: 'failed' },
    ],
  )
  const prompt = await f.finish()
  assert.match(
    prompt,
    /"command":"node --test check\.test\.mjs","result":"passed","by":"Worker","at":"[^"]+","files":"unchanged"/,
  )
  assert.match(prompt, /"command":"node --test missing\.test\.mjs","result":"failed"/)
  assert.match(prompt, /rely on it instead of running it again/)
})

test('a check goes stale when files change, and proves nothing when it edits or skips them', mac, async (t) => {
  const f = await handoff(t)
  await f.run('node', ['--test', 'check.test.mjs'])
  writeFileSync(
    join(f.root, 'edits.test.mjs'),
    "import { writeFileSync } from 'node:fs'\nwriteFileSync('made-by-test.txt', String(Date.now()))\n" + passing,
  )
  await f.run('node', ['--test', 'edits.test.mjs'])
  assert.equal(f.p.one("select result from check_receipts where command like '%edits%'").result, 'unverified')
  const prompt = await f.finish()
  assert.match(prompt, /check\.test\.mjs","result":"passed","by":"Worker","at":"[^"]+","files":"changed since"/)
})

test('a lead without command access is not shown a teammate’s checks', mac, async (t) => {
  const f = await handoff(t)
  await f.run('node', ['--test', 'check.test.mjs'])
  f.p.run("insert into kit_denials(member,resource) values(?,'computer.run')", f.lead.id)
  assert.doesNotMatch(await f.finish(), /Checks Wolfpack recorded/)
  assert.equal(checksPrompt([]), '')
})
