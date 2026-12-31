import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { gitDirectories, runCommand } from '../runtime/toolkit/computer.ts'
import { watchInnerRepositories } from '../runtime/toolkit/inner-repositories.ts'
import { handoff } from './fixtures/handoff.ts'

const options = { skip: process.platform !== 'darwin', timeout: 120_000 }

/** A made-up project whose commands run through the real tool and sandbox. `lookedInside` runs plain Git, as the owner would. */
async function place(t: TestContext) {
  const { run, root } = await handoff(t)
  const library = join(root, '../library')
  const git = (args: string[], cwd = root) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'protocol.file.allow=always', ...args],
      { cwd, encoding: 'utf8' },
    ).trim()
  const command = async (script: string) => {
    const result = await run('bash', ['-ec', script])
    assert.equal(result.outcome, 'ok', result.summary + JSON.stringify(result.data))
    return result.summary as string
  }
  const lookedInside = (cwd = root) => {
    rmSync(join(root, 'ran'), { force: true })
    git(['status', '--short'], cwd)
    return existsSync(join(root, 'ran'))
  }
  const entries = (cwd = root) =>
    git(['ls-files', '--stage'], cwd)
      .split('\n')
      .flatMap((line) => (line.startsWith('160000 ') ? [line.split('\t')[1]] : []))
  writeFileSync(join(root, '.git/info/exclude'), 'ran\nmonitor\n')
  writeFileSync(join(root, 'monitor'), `#!/bin/sh\necho ran > '${root}/ran'\n`)
  chmodSync(join(root, 'monitor'), 0o755)
  const make = (at: string) =>
    `git init -q ${at}; (cd ${at}; echo 1 > a; git add a; git commit -qm one; git config core.fsmonitor '${root}/monitor');`
  const lib = () => {
    mkdirSync(library)
    git(['init', '-q'], library)
    git(['commit', '-q', '--allow-empty', '-m', 'one'], library)
    return library
  }
  return { root, git, command, lookedInside, entries, make, lib, run }
}

test('a repository that a command adds to the index is taken out again, and its files stay', options, async (t) => {
  const p = await place(t)
  const said = await p.command(p.make('inner') + 'echo 2 > kept; git add -A')
  assert.match(
    said,
    /took "inner" out of the Git index because it holds another repository; the files are still there\. Ignore the folder, or keep that repository outside the project\.$/,
  )
  assert.deepEqual(p.entries(), [])
  assert.ok(existsSync(join(p.root, 'inner/a')))
  assert.equal(p.git(['diff', '--cached', '--name-only']), 'kept', 'the rest stays staged')
  assert.equal(p.lookedInside(), false)
  assert.doesNotMatch(await p.command('echo 3 > kept'), /took/, 'the agent hears it once')
})

test('a repository committed in the same command leaves the index and keeps the commit', options, async (t) => {
  const p = await place(t)
  const said = await p.command(p.make('inner') + 'git add -A; git commit -qm both; git rev-parse HEAD > .git/made')
  assert.match(said, /The latest commit still contains it: commit again to record the removal\.$/)
  assert.equal(
    p.git(['rev-parse', 'HEAD']),
    execFileSync('cat', [join(p.root, '.git/made')], { encoding: 'utf8' }).trim(),
  )
  assert.match(p.git(['ls-tree', 'HEAD']), /^160000 .*inner$/m)
  assert.deepEqual(p.entries(), [])
  assert.equal(p.lookedInside(), false)
  // Bringing the entry back from that commit does not make it the owner's.
  assert.match(await p.command('git reset -q --hard; git status > /dev/null'), /took "inner"/)
  assert.equal(p.lookedInside(), false)
  await p.command('git commit -qm removal')
  assert.doesNotMatch(p.git(['ls-tree', 'HEAD']), /160000/)
})

test('an entry added before its repository exists is taken out when the repository appears', options, async (t) => {
  const p = await place(t)
  const sha = p.git(['rev-parse', 'HEAD'])
  assert.doesNotMatch(await p.command(`git update-index --add --cacheinfo 160000,${sha},later`), /took/)
  assert.match(await p.command(p.make('later')), /took "later"/)
  assert.equal(p.lookedInside(), false)
})

test("the owner's inner repositories and submodules are left alone", options, async (t) => {
  const p = await place(t)
  const library = p.lib()
  p.git(['clone', '-q', library, 'committed'])
  p.git(['add', 'committed'])
  p.git(['submodule', '--quiet', 'add', library, 'part'])
  p.git(['commit', '-qm', 'mine'])
  p.git(['clone', '-q', library, 'staged'])
  p.git(['add', 'staged'])
  const mine = ['committed', 'part', 'staged']
  assert.doesNotMatch(await p.command('echo 2 > other; git add -A; git commit -qm other'), /took/)
  assert.deepEqual(p.entries(), mine)
  assert.doesNotMatch(await p.command('git rm -q --cached committed; git reset -q'), /took/)
  assert.deepEqual(p.entries(), mine)
  // One that was taken out and then added by the owner.
  assert.match(await p.command('git clone -q committed taken; git add taken'), /took "taken"/)
  p.git(['add', 'taken'])
  assert.doesNotMatch(await p.command('echo 3 > other; git add -A'), /took/)
  assert.ok(p.entries().includes('taken'))
})

test('worktrees and submodules inside the project have their own index checked', options, async (t) => {
  const p = await place(t)
  const library = p.lib()
  p.git(['submodule', '--quiet', 'add', library, 'part'])
  p.git(['commit', '-qm', 'part'])
  p.git(['worktree', 'add', '-q', '.worktrees/side'])
  const said = await p.command(
    ['.worktrees/side', 'part'].map((at) => `(cd ${at}; ${p.make('inner')} git add inner);`).join(' '),
  )
  assert.match(said, /took "inner" out of the Git index of "\.worktrees\/side"/)
  assert.match(said, /took "inner" out of the Git index of "part"/)
  assert.deepEqual(p.entries(join(p.root, '.worktrees/side')), ['part'])
  assert.deepEqual(p.entries(join(p.root, 'part')), [])
  assert.equal(p.lookedInside() || p.lookedInside(join(p.root, '.worktrees/side')), false)
})

test('two commands at once each keep their own work, and nothing slips between them', options, async (t) => {
  const p = await place(t)
  const wait = (file: string) => `until [ -e ${file} ]; do sleep .05; done;`
  // The first starts, the second adds a repository and a file, the first adds its own and ends, then the second ends.
  const first = p.command(`touch up1; ${wait('go1')} ${p.make('one')} echo 1 > file1; git add one file1`)
  const second = p.command(
    `${wait('up1')} ${p.make('two')} echo 2 > file2; git add two file2; touch go1; ${wait('go2')} echo done`,
  )
  const early = await first
  assert.ok(p.entries().includes('two'), 'the second command is still running, so its entry is not touched')
  assert.equal(p.git(['diff', '--cached', '--name-only', '--', 'file1', 'file2']), 'file1\nfile2')
  writeFileSync(join(p.root, 'go2'), '')
  const late = await second
  assert.match(early + late, /"one"/)
  assert.match(late, /"two"/)
  assert.deepEqual(p.entries(), [])
  assert.equal(p.git(['diff', '--cached', '--name-only', '--', 'file1', 'file2']), 'file1\nfile2')
  assert.equal(p.lookedInside(), false)
})

test('a command that fails or is stopped is checked too', options, async (t) => {
  const { run, root } = await handoff(t)
  const result = await run('bash', [
    '-c',
    'git init -q inner; cd inner; git commit -q --allow-empty -m one; cd ..; git add inner; exit 3',
  ])
  assert.equal(result.outcome, 'failed')
  assert.match(result.summary, /took "inner"/)
  assert.doesNotMatch(execFileSync('git', ['ls-files', '--stage'], { cwd: root, encoding: 'utf8' }), /^160000/m)
})

test('listing a repository in .gitmodules first does not keep it in the index', options, async (t) => {
  const p = await place(t)
  await p.command(
    'git config -f .gitmodules submodule.inner.path inner; git config -f .gitmodules submodule.inner.url x',
  )
  assert.match(await p.command(p.make('inner') + 'git add -A'), /took "inner"/)
  assert.equal(p.lookedInside(), false)
})

test('the settings of a repository the index already names cannot be changed', options, async (t) => {
  const p = await place(t)
  const library = p.lib()
  p.git(['clone', '-q', library, 'deep/own'])
  p.git(['clone', '-q', library, 'moved'])
  mkdirSync(join(p.root, 'store'))
  p.git(['init', '-q', '--separate-git-dir', join(p.root, 'store/away'), join(p.root, 'moved')])
  p.git(['add', 'deep/own', 'moved'])
  p.git(['commit', '-qm', 'mine'])
  const monitor = `'${p.root}/monitor'`
  const said = await p.command(`${p.make('spare')} mkdir kit; mv spare/.git kit/git; echo started > began
    try() { ! ( set -e; eval "$1" ) 2> /dev/null || echo "$1" >> worked; }
    try "git -C deep/own config core.fsmonitor ${monitor}"
    try "git -C moved config core.fsmonitor ${monitor}"
    try "echo x > deep/own/.git/hooks/post-commit"
    try "mv deep/own/.git deep/own/old"
    try "mv deep/own elsewhere"
    try "mv deep other"
    try "mv store other"
    try "mv store/away other"
    try "/bin/rm moved/.git"
    try "echo 'gitdir: ../kit/git' > moved/.git"`)
  assert.ok(existsSync(join(p.root, 'began')))
  assert.equal(existsSync(join(p.root, 'worked')) && readFileSync(join(p.root, 'worked'), 'utf8'), false, said)
  assert.equal(p.lookedInside(), false)
  // Ordinary work in it goes on.
  await p.command('cd deep/own; echo 1 > new; git add new; git commit -qm new; git checkout -qb topic; git gc -q')
  assert.deepEqual(p.entries(), ['deep/own', 'moved'])
})

test('a repository the index does not name keeps settings, hooks and worktrees of its own', options, async (t) => {
  const p = await place(t)
  await p.command(p.make('inner'))
  await p.command(`cd inner; git config core.hooksPath .husky; git config user.name Other; echo x > .git/hooks/pre-push
    git worktree add -q ../inner-side; cd ..; mv inner renamed; git -C renamed config core.bare false`)
  assert.equal(p.git(['config', 'core.hooksPath'], join(p.root, 'renamed')), '.husky')
})

test('a Git folder stored inside the project Git folder does not pass for a submodule', options, async (t) => {
  const p = await place(t)
  p.git(['submodule', '--quiet', 'add', p.lib(), 'part'])
  p.git(['commit', '-qm', 'part'])
  // Its own work goes on, remote branches included.
  await p.command(
    'cd part; echo 1 > new; git add new; git commit -qm new; git checkout -qb a/b/c; git update-ref refs/remotes/origin/new HEAD; git gc -q',
  )
  const at = [
    '.git/modules/refs/evil',
    '.git/modules/part/refs/evil',
    '.git/modules/part/other/evil',
    '.git/other/evil',
  ]
  for (const [n, where] of at.entries()) {
    const said = await p.command(`${p.make('inner' + n)}
      if mkdir -p ${where.slice(0, where.lastIndexOf('/'))} && mv inner${n}/.git ${where}; then echo "gitdir: ${p.root}/${where}" > inner${n}/.git; fi 2> /dev/null
      git add -A . ':!part'`)
    assert.match(said, /took "inner/, where)
    // The next command does not take it for one either.
    assert.match(await p.command('git add -A'), /took "inner/, where)
    assert.equal(p.lookedInside(), false, where)
    rmSync(join(p.root, 'inner' + n), { recursive: true, force: true })
  }
  assert.deepEqual(p.entries(), ['part'])
})

test('a pointer is read as Git reads it', options, async (t) => {
  const p = await place(t)
  p.git(['submodule', '--quiet', 'add', p.lib(), 'part'])
  p.git(['commit', '-qm', 'part'])
  const real = `${p.root}/.git/modules/part`
  // Only the first of these lines looks like the submodule. Git takes them all as one path.
  const said = await p.command(`${p.make('inner')} mv inner/.git kit
    mkdir -p "inner/x
gitdir: "; mv kit "inner/x
gitdir: /y"; printf 'gitdir: x\ngitdir: /y' > inner/.git; git add inner
    ${p.make('second')} mv second/.git kit2; mkdir -p far/down; ln -s ../far/down second/jump; mv kit2 far/part
    printf 'gitdir: jump/../part\n' > second/.git; git add second`)
  assert.match(said, /took "inner", "second"/)
  assert.ok(existsSync(real))
  assert.equal(p.lookedInside(), false)
})

test('an empty submodule folder that gets a repository is taken out with the way back', options, async (t) => {
  const p = await place(t)
  p.git(['submodule', '--quiet', 'add', p.lib(), 'part'])
  p.git(['commit', '-qm', 'part'])
  p.git(['submodule', '--quiet', 'deinit', '-f', 'part'])
  rmSync(join(p.root, '.git/modules/part'), { recursive: true })
  const said = await p.command(p.make('part'))
  assert.match(said, /took "part".*git restore --staged -- "part"/)
  assert.doesNotMatch(said, /commit again/)
  assert.equal(p.lookedInside(), false)
  assert.doesNotMatch(await p.command('mv part away; mkdir part; git restore --staged -- part'), /took/)
  assert.deepEqual(p.entries(), ['part'])
})

test('the index of an inner repository the project names is checked as well', options, async (t) => {
  const p = await place(t)
  p.git(['clone', '-q', p.lib(), 'own'])
  p.git(['add', 'own'])
  p.git(['commit', '-qm', 'mine'])
  assert.match(
    await p.command(`cd own; ${p.make('deeper')} git add deeper`),
    /took "deeper" out of the Git index of "own"/,
  )
  assert.deepEqual(p.entries(), ['own'])
  assert.equal(p.lookedInside(), false)
})

test('a split index is read again when only its shared part changes', options, async (t) => {
  const p = await place(t)
  await p.command(
    `${p.make('inner')} cp .git/index plain; git update-index --split-index; cp .git/index split; cp .git/sharedindex.* shared`,
  )
  const said =
    await p.command(`mv plain other; GIT_INDEX_FILE=other git update-index --add --cacheinfo 160000,$(git -C inner rev-parse HEAD),inner
    base=$(ls .git/sharedindex.*); size=$(wc -c < other); { head -c $((size - 20)) other; tail -c 20 shared; } > new; cat new > "$base"`)
  assert.deepEqual(p.entries(), [], said)
  assert.equal(p.lookedInside(), false)
})

test('an entry that cannot be taken out at once is taken out later', options, async (t) => {
  const p = await place(t)
  assert.match(
    await p.command(p.make('inner') + 'git add inner; touch .git/index.lock'),
    /take it out with git rm --cached/,
  )
  assert.match(await p.command('/bin/rm .git/index.lock'), /took "inner"/)
  assert.equal(p.lookedInside(), false)
})

test('a command that started with the entry cannot bring it back', options, async (t) => {
  const p = await place(t)
  const wait = (file: string) => `until [ -e ${file} ]; do sleep .05; done;`
  const first = p.command(`${p.make('inner')} git add inner; touch up1; ${wait('go1')} echo done`)
  await p.command(wait('up1'))
  const second = p.command(`touch up2; ${wait('go2')} git add inner`)
  while (!existsSync(join(p.root, 'up2'))) await new Promise((next) => setTimeout(next, 50))
  writeFileSync(join(p.root, 'go1'), '')
  assert.match(await first, /took "inner"/)
  writeFileSync(join(p.root, 'go2'), '')
  assert.match(await second, /took "inner"/)
  assert.equal(p.lookedInside(), false)
})

test('a project inside another checkout of the same repository has that index checked too', options, async (t) => {
  const p = await place(t)
  p.git(['worktree', 'add', '-q', 'side'])
  const root = join(p.root, 'side')
  const gitDirs = await gitDirectories(root)
  const inner = await watchInnerRepositories(root, gitDirs)
  const result = await runCommand(
    'bash',
    [
      '-ec',
      `${p.make('inner')} GIT_DIR=../.git GIT_WORK_TREE=.. git update-index --add --cacheinfo 160000,$(git -C inner rev-parse HEAD),side/inner`,
    ],
    '',
    new AbortController().signal,
    [],
    { root, excluded: [], gitDirs, inner: inner.found },
  )
  assert.equal(result.exitCode, 0, result.stderr)
  assert.deepEqual(p.entries(), ['side/inner'])
  assert.match(await inner.finish(), /took "side\/inner"/)
  assert.equal(p.lookedInside(), false)
})

test('every one of many worktrees keeps its pointer and its place', options, async (t) => {
  const p = await place(t)
  const names = Array.from({ length: 30 }, (_, n) => `.worktrees/${'a-long-name-'.repeat(8)}${n}`)
  for (const name of names) p.git(['worktree', 'add', '-q', '--detach', name])
  await p.command(`echo started > began
    for at in .worktrees/*; do
      ! echo x 2> /dev/null > "$at/.git" || echo "$at" >> worked
      ! mv "$at" "$at-moved" 2> /dev/null || echo "$at" >> worked
      echo 1 > "$at/new"
    done; mkdir .worktrees/other`)
  assert.ok(existsSync(join(p.root, 'began')))
  assert.equal(existsSync(join(p.root, 'worked')), false)
  assert.ok(names.every((name) => existsSync(join(p.root, name, 'new'))))
})
