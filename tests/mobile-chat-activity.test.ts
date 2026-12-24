import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { mobileChatActivity } from '../runtime/command-center-home.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { slackConversation } from '../runtime/slack-dm.ts'
import { globalCommands } from '../runtime/commands/global.ts'

const binding = { provider: 'ollama' as const, model: 'activity-fixture' }

function fixture(t: { after: (fn: () => void) => unknown }) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-chat-activity-'))
  const packs: Pack[] = []
  t.after(() => {
    for (const pack of packs) pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return (name: string) => {
    const pack = new Pack(dir, randomUUID(), name)
    packs.push(pack)
    return pack
  }
}

test('Chats activity follows claimed work, not queued, waiting, paused or completed work', (t) => {
  const makePack = fixture(t)
  const pack = makePack('Delivery')
  const other = makePack('Support')
  const thread = pack.agent('Scout', 'Supports delivery', 'S', binding)
  const otherThread = other.agent('Scout', 'Also named Scout', 'S', binding)
  const target = { pack: pack.id, thread }
  const projects = [pack, other]
  const id = pack.tx(() => pack.message(thread, 'Work on the request.'))
  const pending = other.tx(() => other.message(otherThread, 'This one stays queued.'))
  assert.deepEqual(mobileChatActivity(projects), [])

  const claim = pack.tx(() => pack.claim())!
  assert.equal(claim.id, id)
  assert.deepEqual(mobileChatActivity(projects), [target])
  pack.run('update pack set paused=1')
  assert.deepEqual(mobileChatActivity(projects), [])
  pack.run('update pack set paused=0')

  pack.tx(() => pack.finish(claim, 'completed'))
  assert.deepEqual(mobileChatActivity(projects), [])
  const otherClaim = other.tx(() => other.claim())!
  assert.equal(otherClaim.id, pending)
  assert.deepEqual(mobileChatActivity(projects), [{ pack: other.id, thread: otherThread }])
  other.run("update tasks set state='waiting_for_teammate' where id=?", pending)
  assert.deepEqual(mobileChatActivity(projects), [])

  const cancelled = pack.tx(() => pack.message(thread, 'Cancel this running request.'))
  const cancelledClaim = pack.tx(() => pack.claim())!
  assert.equal(cancelledClaim.id, cancelled)
  assert.deepEqual(mobileChatActivity(projects), [target])
  pack.tx(() => pack.cancel(cancelledClaim.root))
  assert.deepEqual(mobileChatActivity(projects), [])
})

test('Chats activity includes running foreground replies once and excludes private connector work', (t) => {
  const pack = fixture(t)('Delivery')
  const thread = pack.agent('Scout', 'Supports delivery', 'S', binding)
  const target = { pack: pack.id, thread }
  const turn = pack.tx(() => acceptConversationMessage(pack, thread, randomUUID(), 'Hello there!', {}))
  assert.equal(turn.worker, false)
  assert.deepEqual(mobileChatActivity([pack]), [])
  pack.run("update conversation_turns set state='running',started=? where id=?", Date.now(), turn.id)
  assert.deepEqual(mobileChatActivity([pack]), [target])
  const id = pack.tx(() => pack.message(thread, 'Work on a separate request.'))
  const claim = pack.tx(() => pack.claim())!
  assert.equal(claim.id, id)
  assert.deepEqual(mobileChatActivity([pack]), [target])
  pack.run("update conversation_turns set state='completed' where id=?", turn.id)
  assert.deepEqual(mobileChatActivity([pack]), [target])
  pack.tx(() => pack.finish(claim, 'completed'))
  assert.deepEqual(mobileChatActivity([pack]), [])

  const connector = slackConversation(pack, 'fixture-team', thread)
  const privateTask = pack.tx(() => pack.message(connector, 'Private connector work.'))
  assert.equal(pack.tx(() => pack.claim())?.id, privateTask)
  assert.deepEqual(mobileChatActivity([pack]), [])
})

test('Chats activity response follows the scope of the existing navigation commands', async (t) => {
  const makePack = fixture(t)
  const project = makePack('Project')
  const workshop = makePack('Workshop')
  const projectChat = project.agent('Scout', 'Project wolf', 'S', binding)
  const workshopChat = workshop.agent('Scout', 'Workshop wolf', 'S', binding)
  for (const [pack, thread] of [
    [project, projectChat],
    [workshop, workshopChat],
  ] as const) {
    const id = pack.tx(() => pack.message(thread, 'Process this request.'))
    assert.equal(pack.tx(() => pack.claim())?.id, id)
  }
  const runtime = {
    releaseProjectPacks: () => [project],
    workshop,
  } as Parameters<typeof globalCommands>[0]
  const args = { navigationOnly: true, activeChatsOnly: true }
  assert.deepEqual(await globalCommands(runtime, 'packs', args), {
    activeChats: [{ pack: project.id, thread: projectChat }],
  })
  assert.deepEqual(await globalCommands(runtime, 'commandCenter', args), {
    activeChats: [
      { pack: project.id, thread: projectChat },
      { pack: workshop.id, thread: workshopChat },
    ],
  })
  const directory = await globalCommands(runtime, 'packs', { navigationOnly: true })
  assert.deepEqual(
    directory.packs.map((pack: { id: string }) => pack.id),
    [project.id],
  )
  assert.equal(directory.activeChats, undefined)
})
