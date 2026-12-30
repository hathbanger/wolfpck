import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { onlyBringsInBase, privateGit } from '../runtime/apps/carried-commit.ts'
import { environment } from '../runtime/toolkit/github-repository.ts'
import { tempDir } from './fixtures/pack.ts'

/** A branch with one approved commit, and a base branch that moved on in another file. */
function repo(t: TestContext) {
  const dir = tempDir(t)
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  const id = ['-c', 'user.name=Made Up', '-c', 'user.email=made@up.invalid', '-c', 'commit.gpgsign=false']
  const git = (...args: string[]) =>
    execFileSync('git', [...id, ...args], {
      cwd: dir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  const lines = Array.from({ length: 30 }, (_, at) => 'line ' + at)
  const write = (file: string, text: string) => writeFileSync(join(dir, file), text)
  const commit = (file: string, text: string) => {
    write(file, text)
    git('add', '-A')
    git('commit', '-qm', 'Change ' + file)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-qb', 'main')
  commit('shared.txt', lines.join('\n'))
  git('checkout', '-qb', 'work')
  const approved = commit('shared.txt', lines.with(2, 'the approved change').join('\n'))
  const onMain = (file: string, text: string) => {
    git('checkout', '-q', 'main')
    const at = commit(file, text)
    git('checkout', '-q', 'work')
    return at
  }
  const carries = (from = approved, head = git('rev-parse', 'work'), tip = git('rev-parse', 'main')) =>
    onlyBringsInBase(async (...args) => git(...args), [from], head, {
      onBase: async (one) => {
        try {
          git('merge-base', '--is-ancestor', one, tip)
          return true
        } catch {
          return false
        }
      },
    })
  return { dir, git, commit, write, approved, onMain, carries, lines }
}

test('merging the base branch in carries the approval, once or several times, in the same file too', async (t) => {
  const r = repo(t)
  r.onMain('shared.txt', r.lines.with(25, 'from main').join('\n'))
  r.git('merge', '-q', '--no-edit', 'main')
  assert.equal(await r.carries(), true)
  r.onMain('other.txt', 'more')
  r.git('merge', '-q', '--no-edit', 'main')
  r.onMain('later.txt', 'the base may have moved on since')
  assert.equal(await r.carries(), true)
})

test('any change of its own between the commits does not carry', async (t) => {
  const ways: Record<string, (r: ReturnType<typeof repo>) => void> = {
    'a commit on top of the merge': (r) => {
      r.git('merge', '-q', '--no-edit', 'main')
      r.commit('extra.txt', 'new')
    },
    'a commit below the merge': (r) => {
      r.commit('extra.txt', 'new')
      r.git('merge', '-q', '--no-edit', 'main')
    },
    'a change slipped into the merge': (r) => {
      r.git('merge', '-q', '--no-commit', '--no-ff', 'main')
      appendFileSync(join(r.dir, 'other.txt'), '\nslipped in')
      r.git('commit', '-qam', 'Merge main')
    },
    'a merge that keeps only its own side': (r) => void r.git('merge', '-q', '--no-edit', '-s', 'ours', 'main'),
    'a branch that is not the base': (r) => {
      r.git('checkout', '-qb', 'elsewhere', 'main')
      r.commit('extra.txt', 'new')
      r.git('checkout', '-q', 'work')
      r.git('merge', '-q', '--no-edit', 'elsewhere')
    },
    'an amended commit': (r) => {
      r.write('extra.txt', 'new')
      r.git('add', '-A')
      r.git('commit', '-q', '--amend', '--no-edit')
    },
    'a rebase': (r) => void r.git('rebase', '-q', 'main'),
    'an empty commit': (r) => void r.git('commit', '-q', '--allow-empty', '-m', 'Nothing'),
    'the branch merged into the base side': (r) => {
      r.git('checkout', '-q', '--detach', 'main')
      r.git('merge', '-q', '--no-edit', 'work')
      r.git('branch', '-qf', 'work', 'HEAD')
    },
  }
  for (const [name, change] of Object.entries(ways)) {
    const r = repo(t)
    r.onMain('other.txt', 'from main')
    change(r)
    assert.equal(await r.carries(), false, name)
  }
})

test('a conflict somebody settled does not carry, however it was settled', async (t) => {
  for (const side of ['ours', 'theirs']) {
    const r = repo(t)
    r.onMain('shared.txt', r.lines.with(2, 'main changed it too').join('\n'))
    r.git('merge', '-q', '--no-edit', '-X', side, 'main')
    assert.equal(await r.carries(), false, side)
  }
})

test('nothing else counts as proof', async (t) => {
  const r = repo(t)
  const tip = r.onMain('other.txt', 'from main')
  r.git('merge', '-q', '--no-edit', 'main')
  const head = r.git('rev-parse', 'work')
  assert.equal(await r.carries(r.approved, r.approved), false, 'the same commit is not a new one')
  assert.equal(await r.carries('f'.repeat(40)).catch(() => false), false, 'an unknown commit')
  assert.equal(await r.carries(r.approved, 'work', tip), false, 'a branch name is not a commit')
  assert.equal(await r.carries(r.approved, head, r.git('rev-parse', 'main~1')), false, 'not on the base yet')
})

test('the settings on this Mac cannot change the result or start a program', async (t) => {
  for (const way of [
    'a global attributes file',
    'a custom merge driver',
    'merge settings, filters and a file monitor',
  ]) {
    const home = tempDir(t)
    const ran = join(home, 'ran')
    const run = `"touch '${ran}'; exit 0"`
    mkdirSync(join(home, '.config', 'git'), { recursive: true })
    const attributes = join(home, way === 'a global attributes file' ? '.config/git/attributes' : 'attributes')
    const driver = way === 'a custom merge driver' ? 'made-up' : 'union'
    writeFileSync(attributes, `* merge=${driver} filter=made-up diff=made-up\n`)
    writeFileSync(
      join(home, '.gitconfig'),
      `[core]\n${attributes.endsWith('git/attributes') ? '' : `attributesFile = ${attributes}\n`}fsmonitor = ${run}\n` +
        `[merge "made-up"]\ndriver = ${run}\n[merge]\ndefault = made-up\nrenames = false\n` +
        `[filter "made-up"]\nclean = ${run}\nsmudge = ${run}\nprocess = ${run}\n[diff "made-up"]\ntextconv = ${run}\n`,
    )
    const r = repo(t)
    r.onMain('shared.txt', r.lines.with(2, 'main changed it too').join('\n'))
    const { XDG_CONFIG_HOME: _, ...clean } = process.env
    const theirs = { ...clean, HOME: home, GIT_CONFIG_NOSYSTEM: '1' }
    const merge = ['merge-tree', '--write-tree', '--no-messages', 'work', 'main']
    const signal = AbortSignal.timeout(20_000)
    // With those settings Git calls this conflict a clean merge. That is what must not reach the proof.
    const tree = execFileSync('/usr/bin/git', merge, { cwd: r.dir, env: theirs, encoding: 'utf8' }).trim()
    assert.match(tree, /^[a-f0-9]{40}$/, way)
    r.git('update-ref', 'refs/heads/work', r.git('commit-tree', tree, '-p', 'work', '-p', 'main', '-m', 'Merge main'))
    await import('node:fs/promises').then(({ rm }) => rm(ran, { force: true }))
    const git = privateGit(r.dir, 'gh', signal, { ...environment(), HOME: home })
    const head = r.git('rev-parse', 'work')
    assert.equal(await onlyBringsInBase(git, [r.approved], head, { onBase: async () => true }), false, way)
    assert.equal(existsSync(ran), false, way)
  }
})
