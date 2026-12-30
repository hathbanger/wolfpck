import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

const project = join(import.meta.dirname, '..')
const messy = 'const a   =  1;\n'
const tidy = 'const a = 1\n'

/** A clone-like repository: main with one unformatted file of its own, and a branch from it. */
function repository(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-format-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Git settings and hooks of the person running the tests must not reach this repository.
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  for (const key of ['GITHUB_ACTIONS', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key]
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim()
  const commit = (file: string, body: string) => {
    writeFileSync(join(dir, file), body)
    git('add', file)
    git('commit', '-qm', file)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  symlinkSync(join(project, 'node_modules'), join(dir, 'node_modules'))
  writeFileSync(join(dir, '.git/info/exclude'), 'node_modules\n')
  commit('.prettierrc.json', '{ "semi": false, "singleQuote": true }\n')
  const main = commit('old.ts', messy)
  git('update-ref', 'refs/remotes/origin/main', main)
  git('switch', '-qc', 'work')
  const check = (args: string[] = [], ci = false) => {
    const run = spawnSync(process.execPath, [join(project, 'scripts/format-check-changed.mjs'), ...args], {
      cwd: dir,
      env: { ...env, ...(ci && { GITHUB_ACTIONS: 'true' }) },
      encoding: 'utf8',
    })
    return { code: run.status, said: run.stdout + run.stderr }
  }
  return { git, commit, check, main }
}

test('an unformatted file in an older commit of the branch fails, and the base is named', (t) => {
  const f = repository(t)
  f.commit('first.ts', messy)
  f.commit('second.ts', tidy)
  const { code, said } = f.check()
  assert.equal(code, 1, said)
  assert.match(said, /first\.ts/)
  assert.doesNotMatch(said, /old\.ts/, 'a file only main holds is not this branch’s')
  assert.ok(said.includes(`2 changed files since ${f.main.slice(0, 9)} (the merge base with origin/main)`), said)
  f.commit('first.ts', tidy)
  assert.equal(f.check().code, 0)
})

test('a merge made on the branch still counts everything since main', (t) => {
  const f = repository(t)
  f.commit('first.ts', tidy)
  f.git('switch', '-qc', 'other', f.main)
  f.commit('other.ts', tidy)
  f.git('switch', '-q', 'work')
  f.commit('second.ts', messy)
  f.git('merge', '-q', '--no-ff', '-m', 'Combine', 'other')
  const { code, said } = f.check()
  assert.equal(code, 1, said)
  assert.match(said, /second\.ts/)
})

test('CI compares its merge commit with main, wherever origin/main is', (t) => {
  const f = repository(t)
  f.commit('first.ts', messy)
  f.commit('second.ts', tidy)
  f.git('switch', '-q', 'main')
  const main = f.commit('newer.ts', messy)
  f.git('merge', '-q', '--no-ff', '-m', 'Pull request', 'work')
  const { code, said } = f.check([], true)
  assert.equal(code, 1, said)
  assert.match(said, /first\.ts/)
  assert.doesNotMatch(said, /newer\.ts|old\.ts/)
  assert.ok(said.includes(`since ${main.slice(0, 9)} (the first parent of the merge commit)`), said)
})

test('an explicit base wins, and an unknown one fails', (t) => {
  const f = repository(t)
  const first = f.commit('first.ts', messy)
  f.commit('second.ts', tidy)
  const { code, said } = f.check([first])
  assert.equal(code, 0, said)
  assert.ok(said.includes(`1 changed file since ${first.slice(0, 9)} (${first})`), said)
  for (const ci of [false, true]) assert.equal(f.check(['no-such-commit'], ci).code, 1)
})

test('without a base nothing passes outside CI', (t) => {
  const f = repository(t)
  f.commit('first.ts', messy)
  f.git('update-ref', '-d', 'refs/remotes/origin/main')
  const { code, said } = f.check()
  assert.equal(code, 1)
  assert.match(said, /Nothing was checked: no base commit found for origin\/main/)
  // A run started by hand in CI has no main either. It checks the last commit and says so.
  const started = f.check([], true)
  assert.equal(started.code, 1)
  assert.match(started.said, /the previous commit only/)
})
