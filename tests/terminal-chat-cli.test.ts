import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { resolveTerminalTarget } from '../runtime/terminal-chat.ts'
import { installedRoot } from '../profile-fence/supervisor.mts'
import { fixture, type Fake, fakeService, serve, run, withFixture } from './fixtures/terminal-chat.ts'

test('names resolve to the Pack and personal thread; ambiguity lists candidates', () => {
  const { profile, p, lead, owner } = fixture()
  try {
    const other = new Pack(join(profile, 'packs'), randomUUID(), 'Other')
    other.db.close()
    assert.deepEqual(resolveTerminalTarget(profile, p.id, lead), { pack: p.id, thread: lead, packName: 'Fixture Pack', agent: 'Nova' })
    assert.equal(resolveTerminalTarget(profile, 'fixture pack', 'nova').thread, lead)
    assert.throws(() => resolveTerminalTarget(profile, 'Missing', 'Nova'), /No Pack named "Missing". Packs: .*Fixture Pack/)
    assert.throws(() => resolveTerminalTarget(profile, 'Fixture Pack', 'Nobody'), /No personal chat with "Nobody"/)
    const second = randomUUID()
    p.run('insert into threads(id,owner) values(?,?)', second, owner)
    p.event(second, null, 'owner', 'text', { text: 'newer' })
    assert.throws(() => resolveTerminalTarget(profile, 'Fixture Pack', 'Nova'),
      (e: Error) => /has 2 personal chats/.test(e.message) && e.message.includes(lead) && e.message.includes(second))
    assert.equal(resolveTerminalTarget(profile, 'Fixture Pack', 'Nova', true).thread, second)
    assert.equal(resolveTerminalTarget(profile, 'Fixture Pack', lead, true).thread, lead)
    p.event(lead, null, 'owner', 'text', { text: 'tie' })
    p.run('update events set at=(select max(at) from events) where thread in (?,?)', lead, second)
    assert.throws(() => resolveTerminalTarget(profile, 'Fixture Pack', 'Nova', true), /newest two are tied/)
    p.run("insert into telegram_owner_chats(source,member,repository,thread) values('telegram:1:2',?,'o/r',?)", owner, second)
    assert.equal(resolveTerminalTarget(profile, 'Fixture Pack', 'Nova').thread, lead)
  } finally { p.db.close(); rmSync(profile, { recursive: true, force: true }) }
})

test('installedRoot reads the loaded LaunchAgent stdout path and ignores anything else', () => {
  const job = (output: string, ok = true) => ({ uid: 501, platform: 'darwin' as NodeJS.Platform, run: () => ({ ok, error: '', output }) })
  assert.equal(installedRoot(job('\tstdout path = /x/My Root/server/wolfpackd.stdout.log\n\tpid = 9\n')), '/x/My Root')
  assert.equal(installedRoot(job('\tstdout path = /x/other.log\n')), undefined)
  assert.equal(installedRoot(job('', false)), undefined)
  assert.equal(installedRoot({ ...job('stdout path = /x/server/wolfpackd.stdout.log'), platform: 'linux' }), undefined)
})

test('--wait follows the exact accepted task past unrelated replies and pre-existing work', () => withFixture(async ({ profile, p, lead, owner }) => {
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, 'Older work')
  const older: string = p.task(root, owner, lead, 'Older work', 'running')
  trackConversationWork(p, lead, older, 'Older work', p.event(lead, older, 'owner', 'text', { text: 'Older work' }))
  const f: Fake = { keys: [], tasks: [] }
  const server = await serve(profile, p, fakeService(p, owner, f))
  const chatter = setInterval(() => p.event(lead, null, owner, 'text', { text: 'Unrelated update' }), 400)
  try {
    const key = randomUUID()
    const { code, out } = await run(['--wait=30', '--key', key, profile, 'Fixture Pack', 'Nova'], 'Please send the report\n')
    assert.equal(code, 0, out)
    assert.deepEqual(f.keys, [key])
    assert.equal(f.tasks.length, 1)
    assert.match(out, /Nova: Report ready: https:\/\/pages\.example\/r/)
    assert.equal(p.one('select state from tasks where id=?', older).state, 'running')
  } finally { clearInterval(chatter); server.close() }
}))

test('--wait exits 5 when the exact task fails, and 0 or 5 for a foreground turn', () => withFixture(async ({ profile, p, owner }) => {
  for (const [mode, finish, expected] of [['work', 'failed', 5], ['turn', 'completed', 0], ['turn', 'stopped', 5]] as const) {
    const server = await serve(profile, p, fakeService(p, owner, { keys: [], tasks: [], mode, finish }))
    try {
      const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'hello ' + mode + finish + '\n')
      assert.equal(code, expected, mode + ' ' + finish + ': ' + out)
    } finally { server.close() }
  }
}))

test('--wait times out with 124 when nothing matches the accepted ID', () => withFixture(async ({ profile, p, owner }) => {
  const server = await serve(profile, p, fakeService(p, owner, { keys: [], tasks: [], finish: 'never' }))
  try {
    const { code, out } = await run(['--wait=3', profile, p.id, 'Nova'], 'hello\n')
    assert.equal(code, 124, out)
    assert.match(out, /Nothing was cancelled; send the same message again with --key [0-9a-f-]{36} --wait/)
  } finally { server.close() }
}))

test('explicit IDs without --wait keep the old behavior: EOF exits right after the send', () => withFixture(async ({ profile, p, lead, owner }) => {
  const f: Fake = { keys: [], tasks: [], finish: 'never' }
  const server = await serve(profile, p, fakeService(p, owner, f))
  try {
    const { code } = await run([profile, p.id, lead], 'hello\n')
    assert.equal(code, 0)
    assert.equal(f.keys.length, 1)
  } finally { server.close() }
}))

test('usage errors exit 2 before opening a ticket', () => withFixture(async ({ profile, p }) => {
  assert.equal((await run([profile, p.id], '')).code, 2)
  assert.equal((await run(['--key', 'nope', profile, p.id, 'Nova'], '')).code, 2)
  const { code, out } = await run([profile, 'Nope', 'Nova'], '')
  assert.equal(code, 2)
  assert.match(out, /No Pack named "Nope"/)
}))
