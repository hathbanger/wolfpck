import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { wakeSides } from '../runtime/side-work.ts'
import { taskFeedActivity } from '../runtime/task-trace.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { mount } from '../runtime/toolkit/sources.ts'
import { publicReplyProgress } from '../ui/task-feed-activity.ts'
import { tempDir } from './fixtures/pack.ts'
import type { Call } from './fixtures/side-session.ts'
import { chat, refusedFor, signal, together } from './fixtures/side-sharing.ts'

const mac = { skip: process.platform !== 'darwin' && 'The homebase sandbox requires macOS.' }

async function homebase(t: TestContext) {
  const f = chat(t)
  const root = realpathSync(tempDir(t))
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=O', '-c', 'user.email=o@example.test', ...args], {
      cwd: root,
      encoding: 'utf8',
    })
  const lines = Array.from({ length: 30 }, (_, n) => 'line ' + n)
  writeFileSync(join(root, 'a.txt'), lines.join('\n') + '\n')
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-qm', 'First')
  await mount(f.p, root)
  f.p.run('update pack_workspace set homebase=? where id=1', root)
  const patch = (n: number, to: string) => ({
    patch: `--- a/a.txt\n+++ b/a.txt\n@@ -${n},3 +${n},3 @@\n ${lines[n - 1]}\n-${lines[n]}\n+${to}\n ${lines[n + 1]}\n`,
  })
  const write = (call: Call, text: string) =>
    call('computer.run', { command: 'sh', args: ['-c', `echo ${text} > ${text}.txt`] })
  return { f, patch, write, read: (file: string) => readFileSync(join(root, file), 'utf8') }
}

test('both chats change the homebase, one after the other, and no edit is lost', mac, async (t) => {
  const { f, patch, write, read } = await homebase(t)
  await f.fork()
  f.say('Change it')
  const [edited, wrote, tried] = [signal(), signal(), signal()]
  await together(
    f,
    async (call) => {
      const first = await call('workspace.edit', patch(2, 'from the session'))
      assert.equal(first.outcome, 'ok', first.summary)
      edited.resolve()
      await wrote.promise
      refusedFor(await call('workspace.edit', patch(20, 'at the same time')), /main chat/)
      const looked = await call('computer.run', { command: 'cat', args: ['a.txt'] })
      assert.equal(looked.outcome, 'ok', 'it can still read')
      assert.match(looked.summary, /main chat is using the homebase checkout/)
      assert.equal((await write(call, 'side')).outcome, 'failed', 'and cannot write past its turn')
      tried.resolve()
      return ''
    },
    async (call) => {
      await edited.promise
      const theirs = await call('workspace.edit', patch(10, 'from the main chat'))
      assert.equal(theirs.outcome, 'ok', theirs.summary)
      assert.equal((await write(call, 'main')).outcome, 'ok')
      wrote.resolve()
      await tried.promise
      return ''
    },
  )
  wakeSides(f.p)
  await f.run(async (call) => {
    const later = await call('workspace.edit', patch(20, 'after its turn came'))
    assert.equal(later.outcome, 'ok', later.summary)
    assert.equal((await write(call, 'side')).outcome, 'ok')
    return ''
  })
  for (const text of ['from the session', 'from the main chat', 'after its turn came'])
    assert.match(read('a.txt'), new RegExp(text))
  assert.ok(!read('a.txt').includes('at the same time'))
  assert.equal(read('side.txt') + read('main.txt'), 'side\nmain\n')
})

const commands = {
  'runs for 10 minutes': 'echo $$ > "$0"; exec /bin/sleep 600',
  'ignores the first stop signal': 'trap "" TERM; echo $$ > "$0"; while :; do /bin/sleep 1; done',
}

test(
  'the main chat edits within 35 seconds of a terminal command in a session, and the session learns why it stopped',
  { ...mac, concurrency: 2 },
  async (t) => {
    await Promise.all(Object.entries(commands).map(([kind, script]) => t.test(kind, (t) => stopsFor(t, script))))
  },
)

async function stopsFor(t: TestContext, script: string) {
  const { f, patch, read } = await homebase(t)
  const id = await f.fork()
  f.say('Change it')
  const file = join(tempDir(t), 'pid')
  const running = () => {
    try {
      process.kill(Number(readFileSync(file, 'utf8')), 0)
      return true
    } catch {
      return false
    }
  }
  let ended: Row = {}
  await together(
    f,
    async (call) => {
      ended = await call('computer.terminal', { command: '/bin/sh', args: ['-c', script, file] })
      return ''
    },
    async (call, _, c) => {
      while (!existsSync(file) || !readFileSync(file, 'utf8').trim()) await new Promise((next) => setTimeout(next, 50))
      const { task } = f.p.one('select task from segments where id=?', c.run)
      const asked = Date.now()
      const edit = call('workspace.edit', patch(10, 'from the main chat'))
      await new Promise((next) => setTimeout(next, 1000))
      assert.ok(running(), 'the command gets a moment to finish')
      const { label } = publicReplyProgress(taskFeedActivity(f.p, task))
      assert.equal(label, 'Waiting for a side session to finish with the homebase checkout')
      const result = await edit
      assert.equal(result.outcome, 'ok', result.summary)
      assert.ok(Date.now() - asked < 35_000, `${Date.now() - asked} ms`)
      assert.equal(running(), false, 'never two writers')
      return ''
    },
  )
  assert.match(read('a.txt'), /from the main chat/)
  assert.match(ended.summary, /was stopped, because your main chat needed the homebase checkout/)
  assert.equal(f.state(id), 'sleeping')
  assert.equal(wakeSides(f.p), 1)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /was stopped, because your main chat needed the homebase checkout/)
    const own = await call('workspace.edit', patch(20, 'after its turn came'))
    assert.equal(own.outcome, 'ok', own.summary)
    const again = await call('computer.terminal', { command: '/usr/bin/true' })
    assert.equal(again.outcome, 'ok', again.summary)
    return ''
  })
}
