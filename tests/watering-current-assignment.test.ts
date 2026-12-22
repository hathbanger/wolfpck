import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { recordConversationDelivery } from '../runtime/conversation-work.ts'
import { operatorRoom, pageInteract } from '../runtime/page-interactions.ts'
import type { Participant } from '../runtime/page-work.ts'
import { setPageAccess } from '../runtime/pages.ts'
import { claimPersonInvite, createPersonInvite, planGrants, reviewPerson } from '../runtime/people.ts'
import { Pack } from '../runtime/store.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'

const owner: Participant = {
  ownerPage: false,
  owner: true,
  viewer: { provider: 'github', subject: 'owner', login: 'owner' },
}
const guest: Participant = {
  ownerPage: false,
  owner: false,
  viewer: { provider: 'github', subject: 'guest', login: 'guest' },
}

test('current room assignment follows revisions and keeps proof and decisions private', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'watering-current-'))
  const p = new Pack(join(dir, 'packs'), uuid(), 'Studio')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Ash', 'Lead', 'A', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const device = uuid()
  const ctl = (operation: object) => wateringHoleCommand(p, operation, device) as Record<string, any>
  const page = ctl({ action: 'open' }).page
  setPageAccess(p, page, { mode: 'signed-in', allow: ['github:guest'] })
  const person = reviewPerson(
    dir,
    {
      action: 'save',
      fields: {
        name: 'Pat',
        aliases: [],
        accounts: [],
        memberships: [{ pack: p.id, plans: planGrants, context: '', email: '', telegram: '', github: '' }],
      },
    },
    [{ id: p.id, name: 'Studio' }],
  ).id
  claimPersonInvite(dir, createPersonInvite(dir, person).token, guest.viewer)
  const answer = async () => 'Sounds right'
  const read = (actor = owner): Promise<any> => pageInteract(p, page, actor, { action: 'read' }, answer)
  assert.equal((await read()).assignmentStatus, undefined)
  const post = (
    await operatorRoom(
      p,
      page,
      member,
      device,
      { action: 'say', as: 'Build helper', key: uuid(), text: 'Discuss the build' },
      answer,
    )
  ).request
  const start = ctl({ action: 'start', key: uuid(), post, as: 'Build helper', text: 'Check the build' })
  const initial = await read()
  assert.deepEqual(initial.assignmentStatus, {
    owner: 'Ash',
    revision: 1,
    lastVerifiedResult: null,
    nextAction: 'Wait for Ash to start.',
  })
  p.run("update tasks set state='completed' where id=?", start.task)
  p.event(thread, start.task, member, 'text', { text: 'A reply is not proof' })
  assert.equal((await read()).assignmentStatus.lastVerifiedResult, null)
  recordConversationDelivery(p, start.task, 'test/old', 'verified', 'Private check passed')
  const update = { action: 'send', task: start.task, key: uuid(), as: 'Build helper', text: 'Check the new build' }
  assert.equal(ctl(update).revision, 2)
  assert.equal(ctl(update).revision, 2)
  const revised = await read()
  assert.equal(revised.assignmentStatus.revision, 2)
  assert.equal(revised.assignmentStatus.lastVerifiedResult, 'Private check passed')
  assert.equal(revised.revision, initial.revision)
  assert.deepEqual(revised.wateringHole[0].request, initial.wateringHole[0].request)
  assert.deepEqual(revised.wateringHole[0].answer, initial.wateringHole[0].answer)
  assert.equal(p.one('select count(*) n from conversation_instructions where task=?', start.task).n, 1)

  p.run("update tasks set state='waiting_for_input' where id=?", start.task)
  p.askOwner(p.one('select * from tasks where id=?', start.task), 'A private choice')
  const blocked = await read()
  assert.equal(blocked.assignmentStatus.decisionBy, 'Pack owner')
  assert.match(blocked.assignmentStatus.nextAction, /private chat/)
  assert.doesNotMatch(JSON.stringify(blocked.assignmentStatus), /A private choice/)
  const shared = await read(guest)
  assert.equal(shared.assignmentStatus, undefined)
  assert.equal(shared.wateringHole[0].request, post)
  assert.doesNotMatch(JSON.stringify(shared), /Private check passed|A private choice|A reply is not proof/)
  setPageAccess(p, page, { mode: 'signed-in', allow: [] })
  await assert.rejects(read(guest), /Page unavailable/)
})
