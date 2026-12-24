import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { operatorRoom, pageInteract } from '../runtime/page-interactions.ts'
import { allows, type Viewer } from '../runtime/page-access.ts'
import { pageAccessFor } from '../runtime/pages.ts'
import { claimPersonInvite, memberPacks } from '../runtime/people.ts'
import { Pack } from '../runtime/store.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { manageWateringHole, wateringHoleView } from '../runtime/watering-manage.ts'
import { viewerAuthStore } from '../server/viewer-auth/store.ts'
import { wolfpackd } from './fixtures/wolfpackd.ts'

const binding = { provider: 'ollama', model: 'fixture' } as const
function studio(t: TestContext, open: object = {}) {
  const root = mkdtempSync(join(tmpdir(), 'watering-manage-'))
  const p = new Pack(join(root, 'packs'), uuid(), 'Studio')
  const thread = p.agent('Ash', 'Lead', 'A', binding)
  const member = p.one('select owner from threads where id=?', thread).owner as string
  const device = uuid()
  const command = (operation: object) => wateringHoleCommand(p, operation, device, 'https://example.test') as any
  const { page } = command({ action: 'open', ...open })
  t.after(() => {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const say = (text: string, answer: () => Promise<string> = async () => 'Noted') =>
    operatorRoom(p, page, member, device, { action: 'say', as: 'Pack owner', key: uuid(), text }, answer)
  const view = () => {
    const state = wateringHoleView(p, 'https://example.test')
    assert.ok(state.open)
    return state
  }
  return { root, p, page, member, thread, command, say, view, manage: (op: object) => manageWateringHole(p, page, op) }
}

test('a new room keeps its name, purpose and guests, and opening it twice cannot drop them', (t) => {
  const s = studio(t, { topic: { name: 'Spring release', about: 'Plan the launch' }, invite: ['Ada@Example.org'] })
  const view = s.view()
  assert.deepEqual(view.topic, { name: 'Spring release', about: 'Plan the launch' })
  assert.deepEqual(
    view.guests.map((guest) => [guest.rule, guest.ready]),
    [['ada@example.org', false]],
  )
  assert.equal(view.url, 'https://example.test/p/' + s.page)
  assert.throws(() => s.command({ action: 'open', topic: { name: 'Other' } }), /already has an open/)
  assert.equal(s.command({ action: 'open' }).page, s.page)
})

test('renaming a room keeps its conversation and tells the host the new purpose', async (t) => {
  const s = studio(t)
  await s.say('Before the rename')
  s.manage({ action: 'edit', topic: { name: 'Billing', about: 'Fix invoices' } })
  let told = ''
  await operatorRoom(
    s.p,
    s.page,
    s.member,
    uuid(),
    { action: 'say', as: 'Dev', key: uuid(), text: 'After' },
    async (request) => {
      told = request.page
      assert.equal(request.history.length, 1)
      return 'Yes'
    },
  )
  assert.match(told, /Fix invoices/)
  assert.deepEqual(
    s.view().messages.map((post) => post.question),
    ['Before the rename', 'After'],
  )
  assert.throws(() => s.manage({ action: 'edit', topic: { about: 'token ghp_' + 'a'.repeat(36) } }), /sensitive/)
})

test('removing a message takes it out of the room and the host’s memory, but not work it started', async (t) => {
  const s = studio(t)
  await s.say('Keep this')
  await s.say('Remove this')
  const [, post] = s.view().messages
  const { task } = s.command({ action: 'start', key: uuid(), post: post.request, as: 'Pack owner', text: 'Do it' })
  s.manage({ action: 'remove', post: post.request })
  assert.deepEqual(
    s.view().messages.map((row) => row.question),
    ['Keep this'],
  )
  assert.equal(s.p.one('select state from tasks where id=?', task).state, 'queued')
  await operatorRoom(
    s.p,
    s.page,
    s.member,
    uuid(),
    { action: 'say', as: 'Dev', key: uuid(), text: 'What was said?' },
    async (request) => {
      assert.doesNotMatch(JSON.stringify(request.history), /Remove this/)
      return 'Only one thing'
    },
  )
})

test('a message removed while its reply is being written stays removed', async (t) => {
  const s = studio(t)
  await s.say('Never mind', async () => {
    s.manage({ action: 'remove', post: s.view().messages[0].request })
    return 'Too late'
  })
  assert.deepEqual(s.view().messages, [])
})

test('an invited guest can take part after signing in, gains no other Pack Pages, and loses the room when removed', async (t) => {
  const s = studio(t)
  await s.say('Welcome')
  const viewer: Viewer = { provider: 'google', subject: '7', email: 'ada@example.org' }
  const auth = viewerAuthStore(join(s.root, 'server'), () => Buffer.alloc(32, 7))
  t.after(() => auth.close())
  auth.saveConfig({ owner: ['github:owner'] })
  const session = auth.session(auth.createSession(viewer).secret)!
  const guest = { ownerPage: false as const, owner: false, session: session.id, viewer: session.viewer }
  const read = () => pageInteract(s.p, s.page, guest, { action: 'read' }, async () => 'Hello') as Promise<any>

  assert.throws(() => s.manage({ action: 'welcome', rule: 'ada@example.org' }), /Invite this person first/)
  s.manage({ action: 'invite', rule: 'ada@example.org' })
  assert.equal((await read()).wateringHole, undefined)
  const invite = s.manage({ action: 'welcome', rule: 'ada@example.org' })!
  assert.equal(s.view().guests[0].ready, false)
  claimPersonInvite(s.root, invite.token, viewer)
  assert.equal(s.view().guests[0].ready, true)
  assert.equal((await read()).wateringHole.length, 1)
  assert.deepEqual([...memberPacks(s.root, viewer)], [])
  assert.equal(s.manage({ action: 'welcome', rule: 'ada@example.org' }), undefined)

  s.manage({ action: 'uninvite', rule: 'ada@example.org' })
  assert.equal(allows(pageAccessFor(s.p, s.page), viewer), false)
  await assert.rejects(read())
  assert.throws(() => s.manage({ action: 'welcome', rule: '@example.org' }))
})

test('changes to a closed or replaced room are refused', (t) => {
  const s = studio(t)
  s.command({ action: 'close', page: s.page })
  assert.equal(wateringHoleView(s.p).open, false)
  assert.throws(() => s.manage({ action: 'invite', rule: 'ada@example.org' }), /closed/)
  s.command({ action: 'open' })
  assert.throws(() => s.manage({ action: 'edit', topic: { name: 'Wrong room' } }), /changed or closed/)
})

test('the desktop commands reach the open room through the server', { timeout: 60_000 }, async (t) => {
  const { command } = await wolfpackd(t)
  const pack = await command('createPack', { name: 'Testing' })
  await command('pause', { pack, paused: true })
  const closed = await command('wateringHoleView', { pack })
  assert.deepEqual([closed.open, closed.host], [false, null])
  await command('agent', { pack, request: uuid(), name: 'Ash', role: 'Lead', avatar: 'A', binding })
  const { page } = await command('wateringHole', { pack, operation: { action: 'open', topic: { name: 'Plans' } } })
  await command('wateringHole', { pack, page, operation: { action: 'invite', rule: 'github:octocat' } })
  const { signIn } = await command('wateringHole', {
    pack,
    page,
    operation: { action: 'welcome', rule: 'github:octocat' },
  })
  assert.match(signIn, /^http.*\/invite\/[\w-]{43}$/)
  const view = await command('wateringHoleView', { pack })
  assert.equal(view.host, 'Ash')
  assert.equal(view.topic.name, 'Plans')
  assert.equal(view.guests[0].rule, 'github:octocat')
})
