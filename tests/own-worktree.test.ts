import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import {
  addOwnWorktree,
  existingWorktree,
  memberWorktree,
  removeOwnWorktree,
  sandbox,
} from '../runtime/build-worktrees.ts'
import { stopSide } from '../runtime/side-sessions.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { mount } from '../runtime/toolkit/sources.ts'
import { handoff, project } from './fixtures/handoff.ts'
import type { Call } from './fixtures/side-session.ts'
import { chat } from './fixtures/side-sharing.ts'

const options = { skip: process.platform !== 'darwin', timeout: 120_000 }

/** An agent with a made-up homebase. Every step goes through its real tools and the command sandbox. */
async function place(t: TestContext) {
  const { p, root, run, call } = await handoff(t)
  const git = (args: string[], cwd = root) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim()
  const edit = (input: Row) => call('workspace.edit', input)
  const add = async (from?: string) => {
    const result = await edit({ worktree: 'add', ...(from && { from }) })
    assert.equal(result.outcome, 'ok', result.summary)
    const said = (result.data as Row).stdout as string
    return { said, path: /(\/\S+-own(?:-\d+)?)/.exec(said)![1] }
  }
  const command = async (script: string) => {
    const result = await run('bash', ['-ec', script])
    assert.equal(result.outcome, 'ok', result.summary + JSON.stringify(result.data))
    return (result.data as Row).stdout as string
  }
  /** Nothing goes, and the agent hears why. */
  const kept = async (path: string, why: RegExp) => {
    const result = await edit({ worktree: 'remove' })
    assert.equal(result.outcome, 'failed')
    assert.match(result.summary, why)
    assert.match(result.summary, /Nothing was removed\./)
    assert.ok(existsSync(join(path, '.git')))
  }
  return { p, root, git, run, edit, add, command, kept }
}

test('an agent gets its own worktree, and can edit, test and commit there', options, async (t) => {
  const f = await place(t)
  mkdirSync(join(f.root, '.git/hooks'), { recursive: true })
  writeFileSync(join(f.root, '.git/hooks/post-checkout'), `#!/bin/sh\ntouch '${f.root}/hook-ran'\n`, { mode: 0o755 })
  const { said, path } = await f.add()
  assert.match(
    said,
    /^Your worktree is \/\S+\/\.worktrees\/worker-[0-9a-f]{8}-own, on new branch agent\/worker-[0-9a-f]{8} at [0-9a-f]{40}\./,
  )
  assert.equal(existsSync(join(f.root, 'hook-ran')), false)
  assert.equal(f.git(['status', '--porcelain']), '', 'the project does not see the folder')
  const inside = path.slice(f.root.length + 1)
  const patched = await f.edit({
    patch: `*** Begin Patch\n*** Update File: ${inside}/check.test.mjs\n@@\n-test('works', () => {})\n+test('works there', () => {})\n*** Add File: ${inside}/new.txt\n+new\n*** End Patch`,
  })
  assert.equal(patched.outcome, 'ok', patched.summary + JSON.stringify(patched.data))
  // Started as the command itself, because a shell in the sandbox may not start a Node installed below the home folder.
  const tested = await f.run('node', ['--test', inside + '/check.test.mjs'])
  assert.equal(tested.outcome, 'ok', tested.summary)
  assert.match((tested.data as Row).stdout, /works there/)
  await f.command(`cd '${path}'; git add -A; git commit -qm 'In my own place'; git switch -qc topic`)
  assert.equal(f.git(['log', '-1', '--format=%s', 'topic']), 'In my own place')
  assert.equal(f.git(['log', '-1', '--format=%s']), 'start')
  assert.match(readFileSync(join(f.root, 'check.test.mjs'), 'utf8'), /'works'/)
})

test('asking again gives the same worktree back untouched', options, async (t) => {
  const f = await place(t)
  const { path } = await f.add()
  await f.command(`cd '${path}'; git switch -qc topic; echo 1 > draft`)
  f.p.run("update agents set name='Renamed' where name='Worker'")
  const again = await f.add('HEAD')
  assert.equal(again.path, path)
  assert.match(
    again.said,
    /You already have a worktree: .* on topic at [0-9a-f]{40}, with 1 uncommitted change\. It was left as it is\./,
  )
  assert.equal(readFileSync(join(path, 'draft'), 'utf8'), '1\n')
})

test('it can start at another commit and never resets an older branch', options, async (t) => {
  const f = await place(t)
  const first = f.git(['rev-parse', 'HEAD'])
  f.git(['commit', '-q', '--allow-empty', '-m', 'second'])
  const { path } = await f.add(first)
  assert.equal(f.git(['rev-parse', 'HEAD'], path), first)
  await f.command(`cd '${path}'; echo 1 > work; git add work; git commit -qm work`)
  const work = f.git(['rev-parse', 'HEAD'], path)
  const gone = await f.edit({ worktree: 'remove' })
  assert.match(gone.summary, /^Removed .* Its branch agent\/worker-[0-9a-f]{8} is still in the repository\.$/)
  assert.equal(existsSync(path), false)
  const next = await f.add()
  assert.match(next.said, /on new branch agent\/worker-[0-9a-f]{8}-2 at/)
  assert.equal(f.git(['rev-parse', 'HEAD'], path), f.git(['rev-parse', 'HEAD']))
  assert.match(f.git(['branch', '--contains', work]), /agent\/worker-[0-9a-f]{8}$/)
  for (const from of ['--force', 'nothing-here', '-b']) {
    await f.edit({ worktree: 'remove' })
    const refused = await f.edit({ worktree: 'add', from })
    assert.equal(refused.outcome, 'failed', from)
    assert.equal(existsSync(path), false)
  }
})

test('removing keeps anything that would be lost', options, async (t) => {
  const f = await place(t)
  const none = await f.edit({ worktree: 'remove' })
  assert.equal(none.outcome, 'failed')
  assert.match(none.summary, /You have no worktree here\./)
  const { path } = await f.add()
  const at = `cd '${path}';`
  await f.command(`${at} echo 1 > note`)
  await f.kept(path, /1 uncommitted change is there/)
  await f.command(`${at} git add note`)
  await f.kept(path, /1 uncommitted change is there/)
  await f.command(`${at} git commit -qm note; git update-index --assume-unchanged note; echo 2 > note`)
  await f.kept(path, /told to ignore changes in "note"/)
  await f.command(
    `${at} git update-index --no-assume-unchanged note; git checkout -q note; git checkout -q --detach; git commit -q --allow-empty -m loose`,
  )
  await f.kept(path, /on no branch/)
  await f.command(
    `${at} git switch -qc saved; git switch -qc other HEAD~1; echo other > note; git commit -qam other; git merge -q saved~1 || true; git merge --no-commit --no-ff saved || true`,
  )
  await f.kept(path, /unfinished/)
  await f.command(`${at} git merge --abort; mkdir -p dist/deep; git init -q dist/deep/repo`)
  assert.equal(f.git(['status', '--porcelain'], path), '', 'Git does not mention an ignored repository')
  await f.kept(path, /"dist\/deep\/repo" is another repository|repo" is another repository/)
  await f.command(
    `${at} mv dist/deep/repo ../moved; mkdir -p node_modules/x/.git; echo node_modules >> ../../.git/info/exclude`,
  )
  const removed = await f.edit({ worktree: 'remove' })
  assert.equal(removed.outcome, 'ok', removed.summary)
  assert.equal(existsSync(path), false)
  assert.ok(existsSync(join(f.root, '.worktrees/moved/.git')))
})

test('another agent, a Build and the owner keep their worktrees', options, async (t) => {
  const f = await place(t)
  const id = f.p.one("select id from agents where name='Worker'").id
  const name = `worker-${id.slice(0, 8)}`
  const build = memberWorktree(f.root, name)
  f.git(['worktree', 'add', '-q', '.worktrees/lead-11111111-own', '-b', 'lead'])
  const { path } = await f.add()
  assert.notEqual(path, build.path)
  assert.equal((await f.edit({ worktree: 'remove' })).outcome, 'ok')
  assert.equal((await f.edit({ worktree: 'remove' })).outcome, 'failed')
  assert.equal(existingWorktree(f.root, name)?.branch, 'build/' + name)
  assert.ok(existingWorktree(f.root, 'lead-11111111-own'))
})

test('a link or another folder in its place is refused', options, async (t) => {
  const f = await place(t)
  const outside = join(f.root, '../outside')
  mkdirSync(outside)
  symlinkSync(outside, join(f.root, '.worktrees'))
  const linked = await f.edit({ worktree: 'add' })
  assert.equal(linked.outcome, 'failed')
  assert.match(linked.summary, /symbolic link/)
  assert.equal(existsSync(join(outside, '.gitignore')), false)
})

test('it needs the edit permission, a Git homebase and one request at a time', options, async (t) => {
  const f = await place(t)
  assert.match((await f.edit({})).summary, /either patch or worktree/)
  assert.match((await f.edit({ patch: 'x', worktree: 'add' })).summary, /either patch or worktree/)
  assert.match((await f.edit({ worktree: 'remove', from: 'HEAD' })).summary, /from only goes with worktree=add/)
  const both = await Promise.all([f.add(), f.add()])
  assert.equal(both[0].path, both[1].path)
  f.p.run("insert into kit_disabled(tool) values('workspace.edit')")
  assert.equal((await f.edit({ worktree: 'remove' })).outcome, 'denied')
  assert.ok(existsSync(both[0].path))
})

test('packages that fit are named, and can be copied', options, async (t) => {
  const f = await place(t)
  writeFileSync(join(f.root, '.gitignore'), 'dist\nnode_modules\n')
  writeFileSync(join(f.root, 'package.json'), '{}')
  writeFileSync(join(f.root, 'package-lock.json'), '{}')
  mkdirSync(join(f.root, 'app/node_modules/b'), { recursive: true })
  writeFileSync(join(f.root, 'app/package.json'), '{}')
  mkdirSync(join(f.root, 'node_modules/a'), { recursive: true })
  writeFileSync(join(f.root, 'node_modules/a/index.js'), '1')
  f.git(['add', '.'])
  f.git(['commit', '-qm', 'packages'])
  const { said, path } = await f.add()
  assert.match(said, /with cp -cR: app\/node_modules, node_modules$/)
  await f.command(`cp -cR node_modules '${path}/'`)
  assert.equal(readFileSync(join(path, 'node_modules/a/index.js'), 'utf8'), '1')
  assert.match((await f.add()).said, /with cp -cR: app\/node_modules$/)
  writeFileSync(join(f.root, 'package-lock.json'), '{"changed":true}')
  assert.doesNotMatch((await f.add()).said, /cp -cR/)
})

test('a refused git worktree command names the way that works', options, async (t) => {
  const f = await place(t)
  const { path } = await f.add()
  for (const script of [
    'git worktree add ../side',
    'git worktree add other 2>&1 | tail -3',
    `git worktree remove '${path}'`,
  ]) {
    const result = await f.run('bash', ['-c', script])
    assert.match(result.summary, /workspace\.edit with worktree=add or worktree=remove/, script)
  }
  assert.doesNotMatch((await f.run('git', ['worktree', 'list'])).summary, /worktree=add/)
})

test('a worktree that a refused git command emptied can be had again', options, async (t) => {
  const f = await place(t)
  const { path } = await f.add()
  await f.command(`cd '${path}'; echo 1 > work; git add work; git commit -qm work`)
  await f.run('git', ['worktree', 'remove', path])
  const again = await f.add()
  assert.equal(again.path, path)
  await f.command(`cd '${path}'; git checkout -q -- .`)
  assert.equal((await f.edit({ worktree: 'remove' })).outcome, 'ok')
  assert.equal(f.git(['log', '--all', '--format=%s', '--grep=^work$']), 'work')
})

test('a damaged worktree is left alone and does not block the next one', options, async (t) => {
  const f = await place(t)
  const { path } = await f.add()
  await f.command(
    `cd '${path}'; echo 1 > draft; mv "$(git rev-parse --git-dir)/HEAD" "$(git rev-parse --git-dir)/lost"`,
  )
  const next = await f.add()
  assert.equal(next.path, path + '-2')
  assert.equal((await f.add()).path, path + '-2')
  assert.equal((await f.edit({ worktree: 'remove' })).outcome, 'ok')
  assert.equal(readFileSync(join(path, 'draft'), 'utf8'), '1\n')
})

test('the worktree works after a restart, and in a homebase that is a worktree itself', options, async (t) => {
  const f = await place(t)
  const linked = join(f.root, '../linked')
  f.git(['worktree', 'add', '-q', '-b', 'linked', linked])
  const id = f.p.one("select id from agents where name='Worker'").id
  const places = [
    [f.root, (await f.add()).path],
    [linked, addOwnWorktree(linked, { id, name: 'Worker' }).path],
  ]
  const commandTool = JSON.stringify(import.meta.resolve('../runtime/toolkit/computer.ts'))
  const indexCheck = JSON.stringify(import.meta.resolve('../runtime/toolkit/inner-repositories.ts'))
  for (const [root, path] of places) {
    assert.ok(path.startsWith(root + '/.worktrees/'))
    // A new process knows nothing of what the first one did.
    const laterProcess = `const { gitDirectories, runCommand } = await import(${commandTool})
      const { watchInnerRepositories } = await import(${indexCheck})
      const [root, path] = process.argv.slice(1), gitDirs = await gitDirectories(root)
      const inner = await watchInnerRepositories(root, gitDirs)
      const said = await runCommand('bash', ['-ec', 'cd "$0"; echo 1 > later; git add later; git commit -qm later', path], '',
        new AbortController().signal, [], { root, excluded: [], gitDirs, inner: inner.found })
      console.log(said.exitCode, said.stderr, await inner.finish())`
    assert.equal(
      execFileSync(process.execPath, ['--input-type=module', '-e', laterProcess, root, path], {
        encoding: 'utf8',
      }).trim(),
      '0',
    )
    assert.equal(f.git(['log', '-1', '--format=%s'], path), 'later')
  }
})

const worker = { id: '11111111-1111-4111-8111-111111111111', name: 'Worker' }
/** Runs `then` just before the first or the second look at what a removal would lose. */
function during(t: TestContext, which: 'first' | 'second', then: (cwd: string) => void) {
  const real = sandbox.git
  let done = false
  t.mock.method(sandbox, 'git', (root: string, common: string, cwd: string, args: string[], input?: string) => {
    const answer = real(root, common, cwd, args, input)
    if (!done && args[0] === 'ls-files' && cwd.endsWith('-removing') === (which === 'second')) {
      done = true
      then(cwd)
    }
    return answer
  })
}

test('a file that arrives while a removal looks around is kept', options, async (t) => {
  const { root } = await place(t)
  const { path } = addOwnWorktree(root, worker)
  during(t, 'first', () => writeFileSync(join(path, 'late'), 'kept'))
  assert.throws(() => removeOwnWorktree(root, worker), /1 uncommitted change is there\. .* Nothing was removed\./)
  assert.deepEqual(readdirSync(join(root, '.worktrees')).sort(), ['.gitignore', basename(path)])
  assert.equal(addOwnWorktree(root, worker).changes, 1)
  assert.ok(existsSync(join(path, 'late')))
})

test('a file written to the old place after the move fails instead of vanishing', options, async (t) => {
  const { root } = await place(t)
  const { path } = addOwnWorktree(root, worker)
  let refused = ''
  during(t, 'second', () => {
    try {
      writeFileSync(join(path, 'late'), 'lost')
    } catch (error) {
      refused = (error as NodeJS.ErrnoException).code!
    }
  })
  removeOwnWorktree(root, worker)
  assert.equal(refused, 'ENOENT')
  assert.deepEqual(readdirSync(join(root, '.worktrees')), ['.gitignore'])
})

test('a removal that stopped halfway is undone by the next request', options, async (t) => {
  const { root, git } = await place(t)
  const { path, branch } = addOwnWorktree(root, worker)
  const aside = path + '-removing'
  const address = JSON.stringify(import.meta.resolve('../runtime/build-worktrees.ts'))
  const stopping = `const { removeOwnWorktree, sandbox } = await import(${address})
    const real = sandbox.git
    sandbox.git = (...a) => a[2].endsWith('-removing') ? process.exit(7) : real(...a)
    removeOwnWorktree(process.argv[1], ${JSON.stringify(worker)})`
  const stop = () => {
    const ended = spawnSync(process.execPath, ['--input-type=module', '-e', stopping, root])
    assert.equal(ended.status, 7, String(ended.stderr))
    assert.ok(existsSync(aside) && !existsSync(path))
  }
  stop()
  writeFileSync(join(aside, 'since'), '1')
  const again = addOwnWorktree(root, worker)
  assert.deepEqual([again.path, again.existed, again.branch, again.changes], [path, true, branch, 1])
  assert.throws(() => removeOwnWorktree(root, worker), /1 uncommitted change/)
  git(['add', '.'], path)
  git(['commit', '-qm', 'since'], path)
  // Stopped inside Git's own move, before it wrote down the new place.
  renameSync(path, aside)
  assert.equal(addOwnWorktree(root, worker).path, path)
  assert.equal(git(['status', '--porcelain'], path), '')
  stop()
  removeOwnWorktree(root, worker)
  assert.deepEqual(readdirSync(join(root, '.worktrees')), ['.gitignore'])
  assert.equal(git(['worktree', 'list']).split('\n').length, 1)
})

test('a removal works in a project with submodules', options, async (t) => {
  const { root, git } = await place(t)
  const library = join(root, '../library')
  mkdirSync(library)
  git(['init', '-q'], library)
  git(['commit', '-q', '--allow-empty', '-m', 'one'], library)
  git(['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', library, 'part'])
  git(['commit', '-qm', 'part'])
  const { path } = addOwnWorktree(root, worker)
  assert.deepEqual(readdirSync(join(path, 'part')), [])
  removeOwnWorktree(root, worker)
  assert.equal(existsSync(path), false)
})

test('a side quest and its main chat know that they share the worktree', options, async (t) => {
  const f = chat(t)
  const { root } = project(t)
  await mount(f.p, root)
  f.p.run('update pack_workspace set homebase=? where id=1', root)
  await f.fork()
  const ask = async (call: Call, worktree: string) => call('workspace.edit', { worktree })
  await f.run(async (call) => {
    const first = await ask(call, 'add')
    assert.equal(first.outcome, 'ok', first.summary)
    assert.doesNotMatch(first.data.stdout, /open job/)
    assert.doesNotMatch((await ask(call, 'add')).data.stdout, /open job/, 'its own job does not count')
    await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 5 }], missing: 'Time' })
    return ''
  })
  f.say('Look at it too')
  await f.run(async (call) => {
    const refused = await ask(call, 'remove')
    assert.equal(refused.outcome, 'conflict')
    assert.match(refused.summary, /Another open job of yours has been given this worktree, so it stays\./)
    assert.match((await ask(call, 'add')).data.stdout, /Another open job of yours has been given this worktree too\./)
    const { id } = f.p.one('select id from side_sessions')
    f.p.tx(() => stopSide(f.p, f.side(id), 'Not needed.'))
    const removed = await ask(call, 'remove')
    assert.equal(removed.outcome, 'ok', removed.summary)
    assert.doesNotMatch((await ask(call, 'add')).data.stdout, /open job/)
    return ''
  })
  const { id: earlier } = f.p.one("select id from tasks where state='completed' order by rowid desc limit 1")
  f.say('And once more')
  await f.run(async (call) => {
    assert.doesNotMatch((await ask(call, 'add')).data.stdout, /open job/, 'a finished job does not count')
    f.p.run("update tasks set state='waiting_for_input' where id=?", earlier)
    assert.equal((await ask(call, 'remove')).outcome, 'conflict')
    f.p.run("update tasks set state='completed' where id=?", earlier)
    assert.equal((await ask(call, 'remove')).outcome, 'ok')
    return ''
  })
})
