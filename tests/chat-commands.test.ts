import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installSkillTables, stageSkill, releaseSkill } from '../runtime/workshop/skills.ts'
import {
  activate,
  deactivate,
  importExtension,
  registerExtensionResolver,
  setPackExtension,
} from '../runtime/extensions/registry.ts'
import { chatCommands, commandNote } from '../runtime/chat-commands.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'

test('chat commands follow the conversation, grants and extensions', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-commands-'))
  const p = new Pack(dir, randomUUID(), 'Demo')
  const w = createWorkshop(dir, new Set([p]), developmentCheckout)
  t.after(() => {
    deactivate('uptime')
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  installSkillTables(w)
  const gpt = p.agent('Gale', 'Builder', 'G', { provider: 'openai', model: 'fixture' })
  const claude = p.agent('Cole', 'Builder', 'C', { provider: 'anthropic', model: 'fixture' })
  const room = p.agent('Room', 'Host', 'R', { provider: 'ollama', model: 'fixture' })
  const owner = (thread: string) => String(p.one('select owner from threads where id=?', thread).owner)
  const skill = (scope: 'pack' | 'agent', name: string, key: string) => {
    const k = stageSkill(w, scope, key, 'fixture', {
      markdown: `---\nname: ${name}\ndescription: ${name} steps\n---\nTest.\n`,
    })
    releaseSkill(w, k, 1, 'active')
  }
  skill('pack', 'shared-check', p.id)
  skill('agent', 'gale-only', p.id + '/' + owner(gpt))
  p.run('insert into groups values(?,?)', room, JSON.stringify([owner(gpt), owner(claude)]))
  const ids = (thread: string) => chatCommands(p, thread).map((command) => command.id)

  assert.deepEqual(ids(gpt), ['gale-only', 'shared-check'])
  assert.deepEqual(ids(claude), ['shared-check'])
  assert.deepEqual(ids(room), ['shared-check'])
  assert.equal(chatCommands(p, room)[0].members.length, 2)

  assert.doesNotThrow(() => p.message(gpt, '/shared-chek'))
  assert.doesNotThrow(() => p.message(gpt, '/note remember the fixture'))
  assert.doesNotThrow(() => p.message(gpt, '/tmp is full'))

  for (const thread of [gpt, claude]) {
    const task = p.message(thread, '/shared-check please')
    const root = String(p.one('select root from tasks where id=?', task).root)
    assert.match(commandNote(p, thread, root, owner(thread)), /skill "shared-check"/)
  }

  const send = (thread: string, text: string) => acceptConversationMessage(p, thread, randomUUID(), text, {})
  for (const [thread, text] of [
    [gpt, '/shared-check'],
    [gpt, '/gale-only which step is first?'],
    [room, '/shared-check @Gale please'],
  ]) {
    const sent = send(thread, text)
    assert.equal(sent.worker, true, text + ' starts a task, because a quick reply cannot load a skill')
    const task = p.one('select root,owner from tasks where id=?', sent.id)
    assert.match(commandNote(p, thread, String(task.root), String(task.owner)), /Load it with skills\.read/, text)
  }
  for (const text of ['/gale-only', '/tmp is full', 'try /shared-check later'])
    assert.equal(send(claude, text).worker, false, text + ' stays an ordinary message')

  registerExtensionResolver()
  const uptime = await importExtension(join(import.meta.dirname, '..', 'plugins', 'uptime'))
  activate(uptime)
  setPackExtension(p, 'uptime', true)
  const added = chatCommands(p, gpt).filter((command) => command.kind === 'extension')
  assert.ok(added.length > 0)
  const tool = added[0].id
  p.run('insert into kit_denials(member,resource) values(?,?)', owner(claude), tool)
  assert.ok(!ids(claude).includes(tool))
  assert.ok(!ids(room).includes(tool))
  setPackExtension(p, 'uptime', false)
  assert.ok(!ids(gpt).includes(tool))
  setPackExtension(p, 'uptime', true)
  deactivate('uptime')
  assert.ok(!ids(gpt).includes(tool))
  assert.ok(!ids(room).includes(tool))
})
