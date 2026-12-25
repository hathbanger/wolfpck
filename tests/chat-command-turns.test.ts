import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../runtime/engine.ts'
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
import { chatCommands } from '../runtime/chat-commands.ts'

test('real turns match the slash list for GPT and Claude members', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-command-turns-'))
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
      markdown: `---\nname: ${name}\ndescription: ${name} steps\n---\nBODY-${name}\n`,
    })
    releaseSkill(w, k, 1, 'active')
  }
  skill('pack', 'shared-check', p.id)
  skill('agent', 'gale-only', p.id + '/' + owner(gpt))
  p.run('insert into groups values(?,?)', room, JSON.stringify([owner(gpt), owner(claude)]))
  registerExtensionResolver()
  const uptime = await importExtension(join(import.meta.dirname, '..', 'plugins', 'uptime'))
  activate(uptime)
  setPackExtension(p, 'uptime', true)
  const tool = chatCommands(p, gpt).find((command) => command.kind === 'extension')!.id

  // Runs the queued turn through the Engine and reports what the model was given.
  const turn = async (thread: string, text: string) => {
    p.message(thread, text)
    const seen: { instructions: string; shared: string; tool: string }[] = []
    for (let task = p.claim(); task; task = p.claim()) {
      const engine = new Engine(
        new Set([p]),
        async () => ({ type: 'application/json', content: '{}' }),
        async (input) => {
          input.opened?.(join(dir, 'session'), randomUUID())
          const call = async (name: string, args: unknown) => {
            try {
              const found = input.tools!.find((item) => item.name === name)!
              return JSON.stringify(
                await found.execute(randomUUID(), args as never, input.signal, undefined, {} as never),
              )
            } catch (error) {
              return 'refused ' + String(error)
            }
          }
          seen.push({
            instructions: input.instructions,
            shared: await call('pack_skills_read', { id: 'shared-check' }),
            tool: await call('pack_tools_find', { tools: [tool] }),
          })
          return { text: 'done', leaf: 'leaf', id: 'fixture', file: join(dir, 'session'), usage: undefined }
        },
      )
      await engine.run(p, task, new AbortController())
    }
    assert.equal(seen.length, 1, text)
    return seen[0]!
  }
  const offered = (result: string) =>
    !result.startsWith('refused') && JSON.parse(JSON.parse(result).content[0].text).data.tools.length === 1

  for (const thread of [gpt, claude]) {
    const direct = await turn(thread, '/shared-check please')
    assert.match(direct.instructions, /chose the skill "shared-check"/)
    assert.match(direct.shared, /BODY-shared-check/)
  }
  const group = await turn(room, '/shared-check please')
  assert.ok(offered(group.tool), group.tool)

  // A host who is a member does not take a command addressed to someone else.
  p.run('update groups set members=? where id=?', JSON.stringify([owner(room), owner(gpt), owner(claude)]), room)
  for (const [name, member] of [
    ['Gale', gpt],
    ['Cole', claude],
  ] as const)
    for (const text of [`/shared-check @${name}`, `@${name} /shared-check`]) {
      const sent = await turn(room, text)
      assert.equal(p.one('select owner from tasks order by rowid desc limit 1').owner, owner(member), text)
      assert.match(sent.instructions, /chose the skill "shared-check"/, text)
      assert.match(sent.shared, /BODY-shared-check/, text)
    }
  p.run('update groups set members=? where id=?', JSON.stringify([owner(gpt), owner(claude)]), room)

  // A denial for one member applies to the whole group turn, and the list agrees.
  p.run('insert into kit_denials(member,resource) values(?,?)', owner(claude), tool)
  assert.ok(!chatCommands(p, room).some((command) => command.id === tool))
  assert.ok(chatCommands(p, gpt).some((command) => command.id === tool))
  const denied = await turn(room, `/${tool} please`)
  assert.ok(!offered(denied.tool), denied.tool)
  assert.match(denied.instructions, /not a command you can use here/)
  p.run('insert into kit_denials(member,resource) values(?,?)', owner(claude), 'skills.read')
  assert.deepEqual(
    chatCommands(p, room).filter((command) => command.kind === 'skill'),
    [],
  )

  // Ordinary slash text and mistyped names still send; nothing similar is chosen.
  for (const text of ['/tmp is full', '/var/log/system.log looks odd', '/shared-chek now']) {
    const sent = await turn(gpt, text)
    assert.doesNotMatch(sent.instructions, /chose the /, text)
  }
})
