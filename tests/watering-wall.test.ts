import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { roomMedals, roomPulls } from '../runtime/watering-wall.ts'

test('a medal needs both a room assignment record and a later merge in the same repository', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wp-wall-'))
  const p = new Pack(join(root, 'packs'), randomUUID(), 'Studio')
  t.after(() => {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const thread = p.agent('Ash', 'Design', 'A', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const device = randomUUID()
  const { page } = wateringHoleCommand(p, { action: 'open' }, device) as { page: string }
  const sent = wateringHoleCommand(
    p,
    { action: 'send', key: randomUUID(), as: 'Builder', text: 'Private brief' },
    device,
  )
  const { task } = sent as { task: string }
  const child = p.task(p.one('select root from tasks where id=?', task).root, member, thread, 'Help')
  p.run('update tasks set parent=? where id=?', task, child)
  const unrelated = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', unrelated, 'Elsewhere')
  const other = p.task(unrelated, member, thread, 'Elsewhere')
  const record = (id: string, repository: string, number: number) =>
    p.run(
      'insert into consultation_pr_targets values(?,?,?,0,1)',
      id,
      `https://github.com/${repository}/pull/${number}`,
      'a'.repeat(40),
    )
  record(task, 'acme/studio', 1)
  record(task, 'acme/studio', 2)
  record(child, 'acme/studio', 3)
  record(task, 'acme/studio', 4)
  record(task, 'acme/elsewhere', 5)
  record(other, 'acme/studio', 6)

  const homebase = join(root, 'homebase')
  execFileSync('git', ['init', '-q', homebase])
  const git = (date: string, ...args: string[]) =>
    execFileSync('git', ['-C', homebase, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date },
    })
  const land = (date: string, title: string) => git(date, 'commit', '-q', '--allow-empty', '-m', title)
  git('', 'remote', 'add', 'origin', 'https://github.com/acme/studio.git')
  land('2020-01-01T00:00:00Z', 'Landed before the room (#1)')
  land('2040-01-01T00:00:00Z', 'Ship the empty state (#2)')
  land('2040-01-02T00:00:00Z', 'Ship the follow-up (#3)')
  land('2040-01-03T00:00:00Z', 'Same number, other repository (#5)')
  land('2040-01-04T00:00:00Z', 'Unrelated work (#6)')
  git('2040-01-05T00:00:00Z', 'update-ref', 'refs/remotes/origin/HEAD', 'HEAD')

  const medals = await roomMedals(roomPulls(p), homebase)
  assert.deepEqual(
    medals.map(({ number, title, url }) => [number, title, url]),
    [
      [3, 'Ship the follow-up', 'https://github.com/acme/studio/pull/3'],
      [2, 'Ship the empty state', 'https://github.com/acme/studio/pull/2'],
    ],
  )
  assert.ok(medals.every((medal) => medal.page === page))
  assert.doesNotMatch(JSON.stringify(medals), /Private brief/)
  assert.deepEqual(await roomMedals(roomPulls(p), ''), [])
  wateringHoleCommand(p, { action: 'close', page }, device)
  assert.equal((await roomMedals(roomPulls(p), homebase)).length, 2, 'closing a room keeps what it earned')
})
