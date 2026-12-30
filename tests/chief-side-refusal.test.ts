import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { chatCommands } from '../runtime/chat-commands.ts'
import { chiefChat, chiefMessage, setupCommandCenter } from '../runtime/command-center.ts'
import { globalCommands } from '../runtime/commands/global.ts'
import { packCommands } from '../runtime/commands/pack.ts'
import { setSideSessions } from '../runtime/side-sessions.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

const text = '/side Get the importer merged'

function chiefApp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'chief-side-'))
  const center = setupCommandCenter(dir, new Set())
  t.after(() => {
    center.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  setSideSessions(center, true)
  const { thread } = chiefChat(center)!
  const rt = { commandCenter: center, str: String }
  const input = { pack: center.id, thread, composerSendReceipt: true, connectedOwner: true }
  return {
    center,
    thread,
    say: (more: Row) => globalCommands(rt as never, 'chiefMessage', { ...input, key: crypto.randomUUID(), ...more }),
    attach: (more: Row) =>
      packCommands(
        rt as never,
        center,
        'attachFiles',
        { ...input, key: crypto.randomUUID(), send: true, ...more },
        'device',
      ),
    saved: () => center.one('select (select count(*) from events) events,(select count(*) from tasks) tasks'),
  }
}

test('/side in Chief’s chat is refused with the reason and saves nothing, so the app keeps the text', async (t) => {
  const f = chiefApp(t)
  const before = f.saved()
  const refused = (answer: Row) => {
    assert.equal(answer.composerSend, 'rejected-before-acceptance')
    assert.equal(answer.explained, true)
    assert.match(answer.message, /Chief doesn’t start side sessions.*chat of the agent/)
    assert.deepEqual(f.saved(), before)
  }
  refused(await f.say({ text }))
  refused(await f.say({ text: '/side' }))
  refused(await f.attach({ caption: text, files: [{ name: 'notes.txt', bytes: 'Zml4dHVyZQ==' }] }))
  await assert.rejects(f.say({ text, composerSendReceipt: false }), /Chief doesn’t start side sessions/)
  assert.deepEqual(f.saved(), before)
  assert.equal(
    chatCommands(f.center, f.thread).some(({ id }) => id === 'side'),
    false,
  )
})

test('other messages still reach Chief, and a /side it already took is not reported as refused', async (t) => {
  const f = chiefApp(t)
  assert.equal(typeof (await f.say({ text: 'Which side sessions are open?' })), 'string')
  const key = crypto.randomUUID()
  const taken = f.center.tx(() => chiefMessage(f.center, f.thread, key, text))
  assert.equal(await f.say({ text, key }), taken)
})
