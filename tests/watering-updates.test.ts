import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { claimConversationWork, recordConversationDelivery } from '../runtime/conversation-work.ts'
import { pageInteract } from '../runtime/page-interactions.ts'
import { setPageAccess } from '../runtime/pages.ts'
import { Pack } from '../runtime/store.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { viewerAuthStore } from '../server/viewer-auth/store.ts'

test('hosted room polls report actual assignment changes once and keep owner decisions private', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'watering-updates-'))
  const p = new Pack(join(root, 'packs'), uuid(), 'Studio')
  const auth = viewerAuthStore(join(root, 'server'), () => Buffer.alloc(32, 7))
  t.after(() => {
    auth.close()
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const thread = p.agent('Ash', 'Lead', 'A', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const device = uuid()
  const { page } = wateringHoleCommand(p, { action: 'open' }, device) as { page: string }
  setPageAccess(p, page, { mode: 'signed-in', allow: ['github:guest'] })
  auth.saveConfig({ owner: ['github:owner'] })
  const sign = (login: string) => {
    const { secret } = auth.createSession({ provider: 'github', subject: login, login })
    const saved = auth.session(secret)!
    return { viewer: saved.viewer, owner: login === 'owner', ownerPage: false as const, session: saved.id }
  }
  const owner = sign('owner'),
    guest = sign('guest')
  const call = (operation: object, actor = owner): Promise<any> =>
    pageInteract(p, page, actor, operation, async () => 'Room reply')
  const post = await call({ action: 'discuss', key: uuid(), text: 'Discuss the fixture' })
  const work = {
    action: 'work',
    revision: post.revision,
    post: post.wateringHole[0].request,
    key: uuid(),
    text: 'Check the room fixture',
  }
  await call(work)
  await call(work)
  const read = async () => (await call({ action: 'read' })).wateringUpdates
  assert.deepEqual(await read(), { activity: [], decisions: [], active: 1 })
  const task = p.claim()!
  claimConversationWork(p, task)
  const started = await read()
  assert.deepEqual(
    started.activity.map((x: { text: string }) => x.text),
    ['Started work'],
  )
  assert.deepEqual(await read(), started)
  const question = 'Which fixture should we use?'
  const card = p.askOwner(task, question, ['A', 'B'])
  p.finish(task, 'waiting_for_input')
  const waiting = await read()
  assert.deepEqual(
    waiting.decisions.map((x: { text: string }) => x.text),
    [question],
  )
  assert.equal(waiting.decisions[0].post, work.post)
  assert.ok(waiting.activity.every((x: { post: string; at: number }) => x.post === work.post && x.at > 0))
  assert.deepEqual(await read(), waiting)
  const guestRead = await call({ action: 'read' }, guest)
  assert.equal(guestRead.wateringUpdates, undefined)
  assert.doesNotMatch(JSON.stringify(guestRead), /Which fixture/)
  p.run("update cards set state='submitted' where id=?", card)
  p.event(thread, task.id, member, 'text', { text: 'Looks right to me.' })
  assert.deepEqual((await read()).decisions, [])
  assert.ok(!(await read()).activity.some((x: { text: string }) => x.text.includes('Verified')))
  recordConversationDelivery(p, task.id, 'fixture', 'blocked', 'The test fixture is missing.')
  const blocked = await read()
  assert.ok(blocked.activity.some((x: { text: string }) => x.text === 'Work blocked: The test fixture is missing.'))
  assert.deepEqual(await read(), blocked)
  recordConversationDelivery(p, task.id, 'fixture', 'verified', 'Observed the expected outcome.')
  const verified = await read()
  assert.equal(
    verified.activity.filter((x: { text: string }) => x.text === 'Verified result: Observed the expected outcome.')
      .length,
    1,
  )
  assert.deepEqual(await read(), verified)
  wateringHoleCommand(p, { action: 'close', page }, device)
  await assert.rejects(call({ action: 'read' }))
})
