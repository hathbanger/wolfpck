import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { accessApproval, accessPreview, closedSettings, openAccess } from '../runtime/access-proposals.ts'
import { packAlphaContacts } from '../runtime/command-center-home.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import { withoutCardCode } from '../ui/card-approval.ts'

const binding = { provider: 'ollama' as const, model: 'fixture' }
const coding = ['coding.serena', 'coding.context7', 'coding.semgrep', 'coding.ast_grep']

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-access-'))
  const p = new Pack(dir, uuid(), 'Studio')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Fermi', 'Pack Alpha', 'F', binding)
  const alpha = String(p.one('select owner from threads where id=?', thread).owner)
  p.run('insert or ignore into pack_alpha(member,singleton) values(?,1)', alpha)
  for (const name of ['Grid', 'Keeper', 'Proof']) p.agent(name, 'Reviewer', name[0], binding)
  assert.equal(packAlphaContacts(p).alpha?.member, alpha)
  p.run('delete from kit_disabled')
  p.run('delete from kit_denials')
  for (const tool of coding) p.run('insert into kit_disabled values(?)', tool)
  p.run(`insert into kit_denials select id,'desktop.verify' from active_agents where name in ('Grid','Keeper','Proof')`)
  const ask = (text: string, owner = true) => {
    const turn = acceptConversationMessage(
      p,
      thread,
      uuid(),
      text,
      { peopleOwner: owner, connectedOwner: owner, fresh: true },
      true,
    )
    p.run("update tasks set state='running' where id=?", turn.id)
    const run = uuid()
    p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, thread, turn.id)
    return { task: turn.id, c: agentPrincipal(p, p.one('select * from tasks where id=?', turn.id), run) }
  }
  const finish = (task: string) => p.run("update tasks set state='completed' where id=?", task)
  const card = async (input: object = {}) => {
    const { task, c } = ask('Open every permission in this Pack.')
    const result = await invoke(p, c, 'team.access', input)
    assert.equal(result.outcome, 'ok', result.summary)
    const preview = accessPreview(p, task, 'These let the team finish the PRs.')
    finish(task)
    return { task, result, preview, code: preview && accessApproval.exec(preview.replyOptions[0])?.[1] }
  }
  return { p, thread, alpha, ask, card }
}

test('one card lists every closed setting and one tap opens exactly those', async (t) => {
  const { p, thread, card } = fixture(t)
  assert.equal(closedSettings(p).length, 7)
  const { preview, code } = await card()
  assert.equal(preview!.replyLabels[preview!.replyOptions[0]], 'Open all 7 and continue')
  assert.match(preview!.text, /^These let the team finish the PRs\.\n\n7 settings to open:\n\n- /)
  assert.match(preview!.text, /- \*\*Verify the Wolfpack desktop\*\* \(desktop\.verify\): Grid, Keeper, Proof/)
  assert.match(preview!.text, /\(coding\.ast_grep\): everyone/)
  assert.equal(withoutCardCode(preview!.replyOptions[0]), 'Open all 7 and continue')
  assert.equal(withoutCardCode('Create Den 1a2b3c4d'), 'Create Den')
  assert.equal(withoutCardCode('Fix commit 1a2b3c4d'), 'Fix commit 1a2b3c4d')
  assert.equal(closedSettings(p).length, 7, 'a proposal opens nothing')
  const revision = p.one('select revision from kit_settings').revision
  assert.match(
    p.tx(() => openAccess(p, thread, code!))!,
    /^7 settings opened\. Fermi is picking/,
  )
  assert.deepEqual(closedSettings(p), [])
  assert.ok(p.one('select revision from kit_settings').revision > revision)
  assert.equal(
    p.tx(() => openAccess(p, thread, code!)),
    undefined,
    'a second tap changes nothing',
  )
})

test('a card for named tools leaves the rest closed, and says when a tool is already on', async (t) => {
  const { p, thread, card } = fixture(t)
  const { code, result } = await card({
    settings: [{ tool: 'desktop.verify', agent: 'grid' }, { tool: 'coding.semgrep' }, { tool: 'computer.run' }],
  })
  assert.deepEqual((result.data as { alreadyOpen: string[] }).alreadyOpen, ['computer.run'])
  p.tx(() => openAccess(p, thread, code!))
  assert.equal(closedSettings(p).length, 5)
  const none = await card({ settings: [{ tool: 'coding.semgrep' }] })
  assert.equal(none.preview, undefined)
})

test('a card cannot reopen access the owner closed after it was made', async (t) => {
  const { p, thread, alpha, card } = fixture(t)
  const { code } = await card()
  await toolkitCommand(p, 'toolkitAccess', { resource: 'coding.serena', enabled: true })
  await toolkitCommand(p, 'toolkitAccess', { resource: 'coding.serena', enabled: false })
  assert.throws(() => p.tx(() => openAccess(p, thread, code!)), /Access changed/)
  assert.equal(closedSettings(p).length, 7)
  const fresh = await card()
  p.run("insert into kit_denials values(?,'team.access')", alpha)
  assert.throws(() => p.tx(() => openAccess(p, thread, fresh.code!)), /available access card/)
  p.run("delete from kit_denials where resource='team.access'")
  p.run('update access_proposals set created=0')
  assert.throws(() => p.tx(() => openAccess(p, thread, fresh.code!)), /expired/)
  assert.throws(() => p.tx(() => openAccess(p, uuid(), fresh.code!)), /available access card/)
})

test('only the current Alpha in an owner chat can show a card', async (t) => {
  const { p, ask } = fixture(t)
  assert.equal((await invoke(p, ask('Open every permission.', false).c, 'team.access', {})).outcome, 'denied')
  const { c } = ask('Open every permission.')
  assert.equal((await invoke(p, { ...c, scheduled: true }, 'team.access', {})).outcome, 'denied')
  assert.equal((await invoke(p, { ...c, readOnlyTask: true }, 'team.access', {})).outcome, 'denied')
  assert.equal((await invoke(p, { ...c, packCapacityAlpha: false }, 'team.access', {})).outcome, 'denied')
})
