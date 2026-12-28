import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mount } from '../runtime/toolkit/sources.ts'
import { Pack } from '../runtime/store.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.com', ...args], { cwd, encoding: 'utf8' }).trim()

test('owner chat agents commit, branch and stash in the homebase and its worktree and create new repositories, but never change its own git config or hooks', { skip: process.platform !== 'darwin' }, async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wp-agent-git-')))
  const main = join(dir, 'main'), worktree = join(dir, 'worktree')
  const p = new Pack(join(dir, 'profile', 'packs'), randomUUID(), 'Git')
  try {
    execFileSync('git', ['init', '-q', '-b', 'main', main])
    await writeFile(join(main, 'a.txt'), 'a\n')
    git(main, 'add', '.')
    git(main, 'commit', '-qm', 'init')
    git(main, 'remote', 'add', 'origin', 'https://github.com/acme/ledgerd.git')
    git(main, 'branch', 'merged-work')
    git(main, 'worktree', 'add', '-q', worktree, '-b', 'feature')
    const config = await readFile(join(main, '.git', 'config'), 'utf8')
    for (const repo of [main, worktree]) {
      await mount(p, repo)
      p.run('update pack_workspace set homebase=? where id=1', repo)
      const thread = p.agent('Gitter ' + randomUUID().slice(0, 4), 'Engineering', 'G', { provider: 'ollama', model: 'fixture' })
      const task = p.message(thread, 'Commit the change on a new branch.')
      p.run("update tasks set state='running',epoch=epoch+1 where id=?", task)
      const segment = randomUUID()
      p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', segment, thread, task, JSON.stringify({ workspace: { homebase: repo } }))
      const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), segment)
      const tools = accountToolkit(p, c, new AbortController().signal)
      const run = (args: string[]) => tools.call('computer.run', { command: 'git', args })
      const sh = (script: string) => tools.call('computer.run', { command: 'sh', args: ['-c', script] })
      await writeFile(join(repo, 'b.txt'), repo + '\n')
      assert.equal((await run(['checkout', '-qb', 'agent/' + (repo === main ? 'main' : 'wt')])).outcome, 'ok')
      assert.equal((await run(['add', 'b.txt'])).outcome, 'ok')
      const commit = await run(['commit', '-qm', 'Agent change'])
      assert.equal(commit.outcome, 'ok', JSON.stringify(commit.data))
      assert.equal(git(repo, 'log', '-1', '--format=%s'), 'Agent change')
      await writeFile(join(repo, 'b.txt'), 'stash me\n')
      assert.equal((await run(['stash'])).outcome, 'ok')
      assert.equal(git(repo, 'stash', 'list').split('\n').length, repo === main ? 1 : 2)
      if (repo === main) {
        assert.equal((await run(['branch', '-d', 'merged-work'])).outcome, 'ok')
        assert.equal(git(main, 'branch', '--list', 'merged-work'), '')
      }
      for (const script of ['echo x >> .git/config', 'git config core.hooksPath /tmp', 'mkdir -p .git/hooks && echo x > .git/hooks/pre-commit', 'printf "gitdir: /tmp\\n" > .git'])
        assert.equal((await sh(script)).outcome, 'failed', script)
      const made = await sh('git init -q -b main samples/shop && cd samples/shop && git config user.name Sample && git config user.email sample@example.com && git remote add origin https://github.com/acme/shop.git && echo hi > a.txt && git add . && git commit -qm First && mkdir -p .git/hooks && echo exit > .git/hooks/pre-push')
      assert.equal(made.outcome, 'ok', JSON.stringify(made.data))
      assert.equal(git(join(repo, 'samples/shop'), 'log', '-1', '--format=%s'), 'First')
      const cloned = await sh('git clone -q samples/shop samples/copy && git -C samples/copy log -1 --format=%s')
      assert.equal(cloned.outcome, 'ok', JSON.stringify(cloned.data))
      for (const script of ['mv .git old-git', 'git init -q --template=samples/copy .; test "$(git config core.bare)" = true'])
        assert.equal((await sh(script)).outcome, 'failed', script)
      assert(tools.tools.some(tool => tool.id === 'workspace.push'))
      assert.equal((await tools.call('workspace.push', { branch: '-x' })).outcome, 'failed')
      assert.equal((await tools.call('workspace.push', { branch: 'no-such-branch' })).outcome, 'failed')
      p.run("update roots set objective='Keep this task read-only. Inspect the code.' where id=?", c.root)
      const readOnly = agentPrincipal(p, p.one('select * from tasks where id=?', task), segment)
      assert(!accountToolkit(p, readOnly, new AbortController().signal).tools.some(tool => tool.id === 'workspace.push'))
      assert.equal((await invoke(p, readOnly, 'workspace.push', { branch: 'agent/main' })).outcome, 'denied')
    }
    assert.equal(await readFile(join(main, '.git', 'config'), 'utf8'), config)
    assert.equal(await readFile(join(worktree, '.git'), 'utf8'), 'gitdir: ' + join(main, '.git', 'worktrees', 'worktree') + '\n')
  } finally {
    p.db.close()
    await rm(dir, { recursive: true, force: true })
  }
})
