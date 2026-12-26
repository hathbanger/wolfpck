import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { gitBinary } from '../../runtime/build-worktrees.ts'
import { roundTick, setGroupFormat } from '../../runtime/group-room.ts'
import { Pack } from '../../runtime/store.ts'

export const git = (cwd: string, ...args: string[]) =>
  execFileSync(gitBinary(), ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.com', ...args], { cwd, encoding: 'utf8' }).trim()

export function fixture(t: TestContext, setup?: (home: string, dir: string) => void) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wp-build-trees-')))
  // The space checks that paths handed to members are quoted.
  const home = join(dir, 'home base')
  mkdirSync(home)
  git(home, 'init', '-q', '-b', 'main')
  writeFileSync(join(home, 'app.txt'), 'start\n')
  writeFileSync(join(home, '.env.example'), 'NAME=\n')
  git(home, 'add', '.')
  git(home, 'commit', '-qm', 'init')
  setup?.(home, dir)
  const p = new Pack(join(dir, 'packs'), randomUUID(), 'Build Pack')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  p.db.exec('pragma foreign_keys=off')
  p.run('update pack_workspace set homebase=? where id=1', home)
  const ids = ['Bolt', 'Warden'].map((name) => {
    const id = randomUUID()
    p.run("insert into agents(id,name,role,avatar) values(?,?,'Builds.','B')", id, name)
    return id
  })
  const thread = randomUUID()
  p.run('insert into threads(id,owner,peer) values(?,?,null)', thread, ids[0])
  p.run('insert into groups(id,members) values(?,?)', thread, JSON.stringify(ids))
  setGroupFormat(p, thread, 'build')
  p.message(thread, 'Build the thing.')
  const next = () => {
    const open = p.one("select id from tasks where thread=? and state='queued' order by rowid desc limit 1", thread).id
    p.run("update tasks set state='completed' where id=?", open)
    roundTick(p)
    return String(p.one("select input from tasks where thread=? and state='queued'", thread).input)
  }
  return { dir, home, p, thread, next }
}

export const treeOf = (input: string) => JSON.parse(/Your own git worktree is ("(?:[^"\\]|\\.)*")/.exec(input)![1]) as string

// Two members edit the same file, then commit separate files that both merge.
export function parallelEdits(home: string, next: () => string) {
  const trees = [treeOf(next()), treeOf(next())]
  assert.notEqual(trees[0], trees[1])
  for (const [i, tree] of trees.entries()) {
    assert.equal(readFileSync(join(tree, 'app.txt'), 'utf8'), 'start\n')
    assert.equal(existsSync(join(tree, '.env.example')), false)
    assert.equal(git(tree, 'status', '--porcelain'), '')
    writeFileSync(join(tree, 'app.txt'), 'edit ' + i + '\n')
  }
  for (const [i, tree] of trees.entries()) assert.equal(readFileSync(join(tree, 'app.txt'), 'utf8'), 'edit ' + i + '\n')
  assert.equal(readFileSync(join(home, 'app.txt'), 'utf8'), 'start\n')
  assert.equal(git(home, 'status', '--porcelain'), '')
  return trees
}
