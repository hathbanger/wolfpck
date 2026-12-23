import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pageInteract } from '../runtime/page-interactions.ts'
import { Pack } from '../runtime/store.ts'
import { listRoomChanges, readRoomChange } from '../runtime/watering-code.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'

test('a room shows only the code its own work produced, to the owner, without credentials', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wp-code-'))
  const p = new Pack(join(root, 'packs'), randomUUID(), 'Studio')
  t.after(() => {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  p.agent('Ash', 'Design', 'A', { provider: 'ollama', model: 'fixture' })
  const device = randomUUID()
  const { page } = wateringHoleCommand(p, { action: 'open' }, device) as { page: string }
  const sent = wateringHoleCommand(p, { action: 'send', key: randomUUID(), as: 'Builder', text: 'Brief' }, device)
  const { task } = sent as { task: string }

  const homebase = join(root, 'homebase')
  execFileSync('git', ['init', '-q', homebase])
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', homebase, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      encoding: 'utf8',
      env: { ...process.env, GIT_COMMITTER_DATE: '2040-01-01T00:00:00Z' },
    }).trim()
  const save = (name: string, text: string, title: string) => {
    writeFileSync(join(homebase, name), text)
    git('add', '-A')
    git('commit', '-q', '-m', title)
    return git('rev-parse', 'HEAD')
  }
  git('remote', 'add', 'origin', 'https://github.com/acme/studio.git')
  save('a.txt', 'one\n', 'Start')
  save('a.txt', 'one\ntwo\n', 'Add two (#1)')
  git('update-ref', 'refs/remotes/origin/HEAD', 'HEAD')
  const open = save('b [x].txt', 'keep\napi_key: hunter22\n', 'Add settings')
  p.run('update pack_workspace set homebase=? where id=1', homebase)
  const record = (number: number, head: string, repository = 'acme/studio') =>
    p.run(
      'insert into consultation_pr_targets values(?,?,?,0,1)',
      task,
      `https://github.com/${repository}/pull/${number}`,
      head,
    )
  record(1, 'a'.repeat(40))
  record(2, open)
  record(3, 'b'.repeat(40))
  record(4, open, 'acme/elsewhere')

  assert.deepEqual(
    (await listRoomChanges(p, page)).map(({ number, title, merged }) => [number, title, merged]),
    [
      [3, '', false],
      [2, 'Add settings', false],
      [1, 'Add two', true],
    ],
  )
  const merged = await readRoomChange(p, page, 1)
  assert.deepEqual(merged.files, [{ path: 'a.txt', added: 1, removed: 0, binary: false }])
  assert.match((await readRoomChange(p, page, 1, 'a.txt')).patch!, /^@@ .*\n one\n\+two\n$/)
  const secret = (await readRoomChange(p, page, 2, 'b [x].txt')).patch!
  assert.match(secret, /\+keep\n/)
  assert.doesNotMatch(secret, /hunter22/)
  assert.equal((await readRoomChange(p, page, 3)).unavailable, true)
  await assert.rejects(readRoomChange(p, page, 4), /did not come from this room/)
  await assert.rejects(readRoomChange(p, page, 1, '../a.txt'), /not part of the change/)

  const as = (owner: boolean, operation: object) =>
    pageInteract(
      p,
      page,
      {
        ownerPage: false,
        viewer: { provider: 'github', subject: owner ? 'owner' : 'guest' },
        owner,
        session: 's',
      } as never,
      operation,
      async () => '',
    )
  assert.equal(((await as(true, { action: 'changes' })) as any).changes.length, 3)
  await assert.rejects(as(false, { action: 'changes' }))
  await assert.rejects(as(false, { action: 'change', number: 1 }))
  wateringHoleCommand(p, { action: 'close', page }, device)
  await assert.rejects(as(true, { action: 'change', number: 1 }))
})
