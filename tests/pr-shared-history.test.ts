import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { historiesSettled, readSharedHistory, sharedHistory } from '../runtime/toolkit/pr-shared-history.ts'
import { commandPolicy, packageTestPolicy, testPolicy } from '../runtime/sandbox.ts'
import { tempDir } from './fixtures/pack.ts'

const env = {
  PATH: '/usr/bin:/bin',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
}
const at =
  (cwd: string, extra = {}) =>
  (...args: string[]) =>
    execFileSync('/usr/bin/git', args, { cwd, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
      .toString()
      .trim()

/** GitHub with a long history, a homebase that follows it, and the folder where a Pack keeps its checkouts. */
function setup(t: TestContext, ...options: string[]) {
  const dir = realpathSync(tempDir(t, 'pr-shared-history-'))
  const [github, home, jobs] = ['github', 'home', 'pr-jobs'].map((name) => join(dir, name))
  at(dir)('init', '-qb', 'main', github)
  const commit = (repo: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(repo, path), text)
    at(repo)('add', '.')
    at(repo)('commit', '-qm', 'change')
    return at(repo)('rev-parse', 'HEAD')
  }
  for (let i = 0; i < 30; i++)
    commit(github, { ['file' + i]: i + '\n', 'mine.txt': 'start\n', 'theirs.txt': 'start\n' })
  at(dir)('clone', '-q', ...options, 'file://' + github, home)
  at(home)('remote', 'set-url', 'origin', 'https://github.com/org/repo.git')
  mkdirSync(jobs, { mode: 0o700 })
  const history = (branch = 'main', root = jobs, from = sharedHistory) =>
    from(root, 'Org/Repo', home, branch, AbortSignal.timeout(60_000))
  /** The first job asks for a copy and does not wait for it. */
  const copied = async () => {
    assert.equal(await history(), undefined)
    await historiesSettled()
    const [name] = copies()
    assert.ok(name, 'there is a copy')
    return join(jobs, name)
  }
  const copies = () => readdirSync(jobs).filter((name) => name.startsWith('history-'))
  /** The pull request and its target each gain a commit on GitHub. */
  const advance = () => {
    at(github)('checkout', '-qB', 'feature')
    const head = commit(github, { 'mine.txt': 'mine\n' })
    at(github)('checkout', '-q', 'main')
    return { head, base: commit(github, { 'theirs.txt': 'theirs\n' }) }
  }
  const checkout = async (name: string) => {
    const work = join(dir, name)
    mkdirSync(work)
    const git = at(work, { GIT_TRACE_PACKET: join(dir, name + '.packets') })
    git('init', '-q')
    git('remote', 'add', 'origin', 'file://' + github)
    const shared = await history()
    assert.ok(shared, 'the Pack has the history')
    await readSharedHistory(async (...args) => git(...args), work, shared)
    return {
      work,
      git,
      fetch: () =>
        git('fetch', '-q', '--no-tags', 'origin', 'refs/heads/feature:refs/w/head', 'refs/heads/main:refs/w/base'),
      merge({ head, base }: { head: string; base: string }) {
        git('checkout', '-q', '--detach', head)
        git('merge', '-q', '--no-edit', base)
        assert.deepEqual(
          ['mine.txt', 'theirs.txt'].map((path) => readFileSync(join(work, path), 'utf8')),
          ['mine\n', 'theirs\n'],
        )
      },
      told: () => readFileSync(join(dir, name + '.packets'), 'utf8'),
    }
  }
  return { dir, github, home, jobs, commit, history, copied, copies, advance, checkout }
}

/** Every file of a folder with its size and time. */
const files = (root: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => `${path} ${statSync(path).size} ${statSync(path).mtimeMs}`)
const names = (root: string) => files(root).map((line) => line.split(' ')[0])

for (const [what, ...options] of [['whole'], ['cut-off', '--depth=20']])
  test(`a job reads a ${what} history, fetches only what is new and leaves the homebase as it was`, async (t) => {
    const f = setup(t, ...options)
    const before = files(f.home)
    await f.copied()
    const tips = f.advance()
    const job = await f.checkout('job')
    const copy = names(f.jobs)
    job.fetch()
    job.merge(tips)
    // Two commits, each with a folder and a file. The merge adds a commit and a folder.
    job.git('repack', '-qadl')
    assert.match(job.git('count-objects', '-v'), /in-pack: 8\n/)
    assert.deepEqual(files(f.home), before)
    assert.deepEqual(names(f.jobs), copy, 'and the Pack’s copy gains and loses nothing')
  })

test('a homebase that drops the branch and prunes everything does not break a running job', async (t) => {
  const f = setup(t)
  await f.copied()
  const tips = f.advance()
  const job = await f.checkout('job')
  job.fetch()
  const home = at(f.home)
  home('checkout', '-q', '--orphan', 'empty')
  home('rm', '-rqf', '.')
  f.commit(f.home, { 'other.txt': 'other\n' })
  home('branch', '-qD', 'main')
  for (const ref of home('for-each-ref', '--format=%(refname)', 'refs/remotes').split('\n'))
    home('update-ref', '--no-deref', '-d', ref)
  home('reflog', 'expire', '--expire=now', '--all')
  home('gc', '-q', '--prune=now')
  assert.throws(() => home('cat-file', '-e', tips.base + '~1'), 'the homebase has lost the history')
  job.merge(tips)
  job.git('fsck', '--connectivity-only')
  assert.ok(await f.history(), 'and later jobs still have it')
})

test('GitHub hears only of commits it gave to the homebase', async (t) => {
  const f = setup(t)
  const pushed = at(f.home)('rev-parse', 'HEAD')
  at(f.home)('checkout', '-qb', 'private')
  const secret = f.commit(f.home, { 'secret.txt': 'not pushed\n' })
  at(f.home)('branch', '-f', 'main', secret)
  await f.copied()
  f.advance()
  const job = await f.checkout('job')
  job.fetch()
  assert.match(job.told(), new RegExp('fetch> have ' + pushed))
  assert.ok(!job.told().includes(secret))
  assert.throws(() => job.git('cat-file', '-e', secret), 'and the job cannot read the others')
})

test('the copy follows the homebase, and works on when the homebase cannot be read', async (t) => {
  const f = setup(t)
  await f.copied()
  const { base } = f.advance()
  at(f.home)('fetch', '-q', 'file://' + f.github, '+refs/heads/main:refs/remotes/origin/main')
  const lists = await Promise.all([f.history(), f.history(), f.history()])
  assert.deepEqual(
    lists.map((shared) => shared?.commits),
    [[base], [base], [base]],
  )
  assert.deepEqual((await f.history('unknown'))?.commits, [base])
  writeFileSync(join(f.home, '.git', 'HEAD'), 'broken')
  assert.deepEqual((await f.history())?.commits, [base])
})

/** The same code in a new process: it remembers nothing. */
const restarted = async (): Promise<typeof import('../runtime/toolkit/pr-shared-history.ts')> =>
  import('../runtime/toolkit/pr-shared-history.ts?' + Math.random())

test('jobs that start together make one copy, and Packs take turns', async (t) => {
  const f = setup(t)
  const other = join(f.dir, 'other-jobs')
  mkdirSync(other)
  const both = () => [f.copies().length, readdirSync(other).length]
  // Everyone asks at once. Asking one after the other lets a quick first copy finish before the second Pack asks.
  const asked = await Promise.all([f.history(), f.history(), f.history(), f.history('main', other)])
  assert.deepEqual(asked, [undefined, undefined, undefined, undefined])
  await historiesSettled()
  assert.deepEqual(both().sort(), [0, 1], 'one copy, and one Pack had to wait')
  await Promise.all([f.history(), f.history('main', other)])
  await historiesSettled()
  assert.deepEqual(both(), [1, 1])
})

test('after a restart a finished copy is used again, and an unfinished one never is', async (t) => {
  const f = setup(t)
  const path = await f.copied()
  writeFileSync(join(path, 'shallow.lock'), '')
  const half = path.replace(/-[0-9a-f]{8}\.git$/, '-00000000.git')
  at(f.dir)('clone', '-q', '--bare', '--depth=1', 'file://' + f.github, half)
  const next = await restarted()
  const shared = await f.history('main', f.jobs, next.sharedHistory)
  await next.historiesSettled()
  assert.equal(shared?.objects, join(path, 'objects'))
  assert.equal(existsSync(half), false)
  assert.equal(existsSync(join(path, 'shallow.lock')), false)

  // This time the only one there is was left half-made.
  renameSync(join(path, 'complete.json'), join(path, 'gone'))
  const last = await restarted()
  assert.equal(await f.history('main', f.jobs, last.sharedHistory), undefined)
  await last.historiesSettled()
  assert.equal(existsSync(path), false)
  assert.equal(f.copies().length, 1, 'a new one is made')
})

test('a damaged copy is not used, and goes away once the last job that had it is over', async (t) => {
  const f = setup(t)
  const path = await f.copied()
  const running = await f.history()
  assert.ok(running)
  const [pack] = names(join(path, 'objects', 'pack')).filter((name) => name.endsWith('.pack'))
  execFileSync('/bin/chmod', ['u+w', pack])
  truncateSync(pack, 100)
  assert.equal(await f.history(), undefined)
  await historiesSettled()
  assert.ok(existsSync(path), 'a job still has it')
  running.release()
  assert.equal(await f.history(), undefined)
  await historiesSettled()
  assert.equal(existsSync(path), false)
  assert.ok(await f.history(), 'there is a new one')
})

test('jobs that failed for another reason keep the copy, unless it is three in a row', async (t) => {
  const f = setup(t)
  const path = await f.copied()
  const job = async (end: 'worked' | 'failed') => {
    const shared = await f.history()
    assert.ok(shared, 'the copy is still in use')
    if (end === 'worked') shared.worked()
    else shared.failed(false, 'Could not resolve host.')
    shared.release()
    await historiesSettled()
  }
  for (const end of ['failed', 'failed', 'worked', 'failed', 'failed'] as const) await job(end)
  assert.ok(existsSync(path))
  await job('failed')
  assert.equal(existsSync(path), false)
})

test('a copy that grew too large is replaced, and the job that made it grow keeps it to the end', async (t) => {
  const f = setup(t)
  const path = await f.copied()
  const { base } = f.advance()
  at(f.home)('fetch', '-q', 'file://' + f.github, '+refs/heads/main:refs/remotes/origin/main')
  const job = await sharedHistory(f.jobs, 'org/repo', f.home, 'main', AbortSignal.timeout(60_000), (built) => built)
  assert.deepEqual(job?.commits, [base])
  assert.equal(await f.history(), undefined, 'the next job starts a new one')
  await historiesSettled()
  assert.ok(existsSync(path))
  job?.release()
  await historiesSettled()
  assert.equal(existsSync(path), false)
  assert.deepEqual((await f.history())?.commits, [base])
})

test('a copy nobody asked for in a week is deleted, as when the homebase moved to another repository', async (t) => {
  const f = setup(t)
  const path = await f.copied()
  at(f.home)('remote', 'set-url', 'origin', 'https://github.com/org/other.git')
  const next = await restarted()
  const other = () => next.sharedHistory(f.jobs, 'org/other', f.home, 'main', AbortSignal.timeout(60_000))
  assert.equal(await other(), undefined, 'the copy of one repository never serves another')
  await next.historiesSettled()
  assert.equal(f.copies().length, 2)
  const old = new Date(Date.now() - 8 * 86_400_000)
  utimesSync(join(path, 'complete.json'), old, old)
  const last = await restarted()
  assert.ok(await last.sharedHistory(f.jobs, 'org/other', f.home, 'main', AbortSignal.timeout(60_000)))
  await last.historiesSettled()
  assert.equal(existsSync(path), false)
  assert.equal(f.copies().length, 1)
})

test('a sandboxed command cannot write to the copy', { skip: process.platform !== 'darwin' }, async (t) => {
  const f = setup(t)
  const path = await f.copied()
  const [work, scratch] = ['work', 'scratch'].map((name) => join(f.dir, name))
  for (const dir of [work, scratch]) mkdirSync(dir)
  const node = realpathSync(process.execPath)
  const touch = (rules: string, file: string) => {
    try {
      execFileSync('/usr/bin/sandbox-exec', ['-p', rules, '/usr/bin/touch', file], { cwd: work, stdio: 'ignore' })
    } catch {
      // The file below is what counts.
    }
    return existsSync(file)
  }
  for (const [name, rules] of Object.entries({
    test: testPolicy(node, '/usr/bin/python3', scratch, work, true),
    package: packageTestPolicy(node, scratch, [scratch, work, '/System', '/usr/lib', '/usr/bin'], [work], false),
    command: commandPolicy('/usr/bin/touch', scratch, { root: work, excluded: [] }, true),
  })) {
    assert.equal(touch(rules, join(work, name)), true, name + ' runs')
    assert.equal(touch(rules, join(path, 'objects', name)), false, name)
  }
})

test('a homebase that cannot supply the whole history leaves no copy behind', async (t) => {
  const f = setup(t)
  const [pack] = readdirSync(join(f.home, '.git', 'objects', 'pack')).filter((name) => name.endsWith('.pack'))
  execFileSync('/bin/rm', ['-f', join(f.home, '.git', 'objects', 'pack', pack)])
  assert.equal(await f.history(), undefined)
  await historiesSettled()
  assert.deepEqual(readdirSync(f.jobs), [])
  assert.equal(await f.history(), undefined)
})
