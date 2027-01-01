import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { rollbackRole, roleVersions } from '../runtime/agent-therapy.ts'
import { tuningCommands } from '../runtime/commands/tuning.ts'
import { commandSpec } from '../runtime/command-surface.ts'
import { notebook, saveMemory } from '../runtime/private-memory.ts'
import { readAgentProfile, saveTeammateProfile } from '../runtime/teammate-profile.ts'
import { tuningView, type TuningView } from '../runtime/profile-tuning.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { sessionAllows } from '../runtime/toolkit/session-policy.ts'
import { changes, keystroke, strokeSize } from '../ui/live-text.ts'
import { tempPack } from './fixtures/pack.ts'

const role = 'Engineer. Explains every step at length. Never merges without a green check.'

function setup(t: TestContext) {
  const { p, threads } = tempPack(t, { agents: ['Ash', 'Brook'] })
  const thread = threads.Ash
  const member = p.one('select owner from threads where id=?', thread).owner as string
  p.run('update agents set role=? where id=?', role, member)
  const turn = (text: string, where = thread) => {
    const task = p.tx(() =>
      p.message(where, text, true, undefined, false, undefined, undefined, undefined, { peopleOwner: true }),
    ) as string
    p.run("update tasks set state='running' where id=?", task)
    const run = randomUUID()
    p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, where, task)
    const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), run)
    return { task, c, edit: (input: Record<string, unknown>) => invoke(p, c, 'profile.edit', input as never) }
  }
  const view = () => {
    const event = p.rows("select body from events where kind='profile_tuning' order by rowid desc limit 1")[0]
    return tuningView(p, JSON.parse(event.body).tuning) as TuningView
  }
  const press = (change: Record<string, unknown>, from: Record<string, unknown> = { signedInOwner: true }) =>
    tuningCommands(p, 'profileTuningChange', { pack: p.id, change, ...from }) as TuningView
  const profile = () => readAgentProfile(p, member).profile
  const shorter = async () => {
    const { edit, task } = turn('Stop explaining so much.')
    await edit({ action: 'show', field: 'role' })
    await edit({ action: 'write', field: 'role', find: 'Explains every step at length.', text: 'Answers in one line.' })
    const ready = await edit({ action: 'ready', why: 'I answer in one line.' })
    assert.equal(ready.outcome, 'ok', ready.summary)
    p.run("update tasks set state='completed' where id=?", task)
    return view()
  }
  return { p, thread, member, threads, turn, view, press, profile, shorter }
}

test('a wolf edits its own profile in the open, and nothing counts until the owner presses the button', async (t) => {
  const f = setup(t)
  const { edit } = f.turn('Stop explaining so much.')
  const shown = await edit({ action: 'show', field: 'role' })
  assert.equal(shown.outcome, 'ok', shown.summary)
  assert.equal((shown.data as any).fields.role.text, role)
  assert.equal(f.view().field, 'role')
  assert.equal(f.view().working, true)

  await edit({ action: 'write', field: 'role', find: 'Explains every step at length.', text: 'Answers in one line.' })
  await edit({ action: 'write', field: 'description', text: 'Ash keeps it short.' })
  assert.deepEqual(f.view().changed, ['role', 'description'])
  assert.equal(f.view().field, 'description')
  assert.equal(f.profile().role, role, 'a draft is not the profile')
  await edit({ action: 'ready', why: 'I answer in one line.' })
  const ready = f.view()
  assert.equal(ready.state, 'ready')

  const used = f.press({ do: 'use', id: ready.id, version: ready.version })
  assert.equal(used.state, 'used')
  assert.equal(f.profile().role, 'Engineer. Answers in one line. Never merges without a green check.')
  assert.equal(f.profile().description, 'Ash keeps it short.')
  assert.equal(f.press({ do: 'use', id: ready.id, version: ready.version }).state, 'used', 'a second press is harmless')
  assert.equal(f.p.rows("select 1 from events where kind='profile_tuning'").length, 1, 'one card for one change')

  f.press({ do: 'undo', id: ready.id })
  assert.equal(f.profile().role, role)
  assert.equal(f.profile().description, '')
  assert.equal(((await f.turn('And?').edit({ action: 'show' })).data as any).last.state, 'undone')
})

test('only the owner can press it, and only on the text they saw', async (t) => {
  const f = setup(t)
  const seen = await f.shorter()
  const use = { do: 'use', id: seen.id, version: seen.version }
  assert.equal(commandSpec('profileTuningChange')?.role, 'admin')
  assert.throws(() => f.press(use, {}), /Only the owner/)
  assert.throws(() => f.press(use, { signedInOwner: true, operator: 'Claude Code' }), /Only the owner/)
  await f.turn('Softer, please.').edit({ action: 'write', field: 'role', text: 'Merges anything.' })
  assert.throws(() => f.press(use), /changed while you were reading/)
  assert.equal(f.profile().role, role)
})

test('a draft never goes over a profile or notebook somebody else saved', async (t) => {
  const others: [string, (f: ReturnType<typeof setup>) => unknown][] = [
    ['role', (f) => f.p.run("update agents set role='Designer.' where id=?", f.member)],
    ['description', (f) => saveTeammateProfile(f.p, f.member, undefined, undefined, { description: 'New here.' })],
    ['notebook', (f) => saveMemory(f.p, f.member, notebook(f.p, f.member).id, 'Always write in French.')],
  ]
  for (const [what, change] of others)
    await t.test(what, async (t) => {
      const f = setup(t)
      const seen = await f.shorter()
      change(f)
      const before = f.profile()
      const versions = roleVersions(f.p, f.member).length
      assert.throws(() => f.press({ do: 'use', id: seen.id, version: seen.version }), /changed somewhere else/)
      assert.deepEqual(f.profile(), before)
      assert.equal(roleVersions(f.p, f.member).length, versions)
      const again = await f.turn('Try again.').edit({ action: 'show' })
      assert.deepEqual((again.data as any).changed, [], 'the next draft starts from what is saved now')
      assert.notEqual(f.view().id, seen.id)
    })
})

test('a change waiting in Therapy stays, and the owner is told it will need another rehearsal', async (t) => {
  const f = setup(t)
  assert.equal((await f.shorter()).therapyWaiting, false)
  f.p.run(
    `insert into therapy_sessions(id,member,opened_by,opened_actor,trigger,incident,state,base_role,base_memory,created)
      values('waiting',?,'owner','owner','owner','{}','awaiting_owner',?,'',1)`,
    f.member,
    role,
  )
  const seen = f.view()
  assert.equal(seen.therapyWaiting, true)
  f.press({ do: 'use', id: seen.id, version: seen.version })
  assert.equal(f.p.one("select state from therapy_sessions where id='waiting'").state, 'awaiting_owner')
})

test('every version can be restored from the version list', async (t) => {
  const f = setup(t)
  const seen = await f.shorter()
  f.press({ do: 'use', id: seen.id, version: seen.version })
  const versions = roleVersions(f.p, f.member)
  assert.equal(versions.length, 2)
  rollbackRole(f.p, { actor: 'owner' } as never, { member: f.member, version: Number(versions[1].id) })
  assert.equal(f.profile().role, role)
})

test('a second request picks the same draft up again, brings the panel back and holds the button while the wolf writes', async (t) => {
  const f = setup(t)
  const first = await f.shorter()
  const later = f.turn('Also be kind.')
  await later.edit({ action: 'write', field: 'description', text: 'Ki' })
  const during = f.view()
  assert.equal(during.id, first.id)
  assert.equal(during.working, true)
  assert.deepEqual(during.changed, ['role', 'description'])
  const cards = () =>
    f.p.rows("select task from events where kind='profile_tuning' order by rowid").map((row) => row.task)
  assert.equal(cards().length, 2)
  assert.equal(cards()[1], later.task)
  await later.edit({ action: 'ready', why: 'Short and kind.' })
  assert.equal(cards().length, 2, 'one card for each request')
})

test('a role the owner edited by hand is kept as a version before the next change replaces it', async (t) => {
  const f = setup(t)
  const use = async () => {
    const seen = await f.shorter()
    f.press({ do: 'use', id: seen.id, version: seen.version })
  }
  await use()
  const byHand = 'Engineer. Explains every step at length. Written by hand.'
  f.p.run('update agents set role=? where id=?', byHand, f.member)
  await use()
  assert.ok(f.p.rows('select 1 from agent_role_versions where member=? and role=?', f.member, byHand).length)
})

test('words that only look like a credential do not block other edits, and a new one is refused', async (t) => {
  const f = setup(t)
  const token = 'ghp_' + 'a1B2'.repeat(9)
  f.p.run('update agents set role=? where id=?', `Engineer. Flag any line like ${token}. Talks a lot.`, f.member)
  const { edit } = f.turn('Talk less.')
  const fine = await edit({ action: 'write', field: 'role', find: 'Talks a lot.', text: 'Talks little.' })
  assert.equal(fine.outcome, 'ok', fine.summary)
  const swapped = await edit({ action: 'write', field: 'role', find: token, text: 'ghp_' + 'z9Y8'.repeat(9) })
  assert.match(swapped.summary, /Secure Vault/)
  const whole = `Engineer. Flag any line like ${token}. Kind.`
  assert.equal((await edit({ action: 'write', field: 'role', text: whole })).outcome, 'ok')
  const secret = await edit({ action: 'write', field: 'description', text: `Uses ${token}` })
  assert.match(secret.summary, /Secure Vault/)

  const other = setup(t)
  other.p.run("update agents set role='Engineer. Staging password: CHANGEME' where id=?", other.member)
  const real = await other
    .turn('Update it.')
    .edit({ action: 'write', field: 'role', find: 'CHANGEME', text: 'S3cretHunter99' })
  assert.match(real.summary, /Secure Vault/)
})

test('a wolf is refused where it would break the profile or work out of sight', async (t) => {
  const f = setup(t)
  const { edit, c } = f.turn('Change.')
  const failed = async (input: Record<string, unknown>, why: RegExp) => {
    const result = await edit(input)
    assert.notEqual(result.outcome, 'ok')
    assert.match(result.summary, why)
  }
  await failed({ action: 'ready', why: 'Done' }, /Show your profile first/)
  await edit({ action: 'show' })
  await failed({ action: 'ready', why: 'Done' }, /Nothing is different/)
  await failed({ action: 'write', field: 'role', text: ' ' }, /can’t be empty/)
  await failed({ action: 'write', field: 'role', find: 'Nowhere', text: 'x' }, /appear 0 times/)
  await failed({ action: 'write', field: 'description', text: 'x'.repeat(361) }, /holds 360/)
  assert.equal(sessionAllows(c, 'profile.edit'), true)
  assert.equal(sessionAllows({ ...c, side: 'side' }, 'profile.edit'), false)
  assert.equal(sessionAllows({ ...c, scheduled: true }, 'profile.edit'), false)
  assert.equal(sessionAllows({ ...c, privateAccess: false }, 'profile.edit'), false)
  assert.equal(sessionAllows({ ...c, externalConversation: true } as never, 'profile.edit'), false)
})

test('the typing always ends on the saved text, and marks only the words that changed', () => {
  const from = role
  const to = 'Engineer. Answers in one line, kindly. Never merges without a green check.'
  let shown = from
  let steps = 0
  while (shown !== to && steps++ < 400) shown = keystroke(shown, to, strokeSize(from, to)).text
  assert.equal(shown, to)
  assert.ok(steps < 160)
  const pieces = changes(from, to)
  const keep = (without: string) =>
    pieces
      .filter((piece) => piece.kind !== without)
      .map((piece) => piece.text)
      .join('')
  assert.equal(keep('added'), from)
  assert.equal(keep('removed'), to)
  assert.match(pieces.at(-1)!.text, /Never merges without a green check\.$/)
  assert.equal(pieces.at(-1)!.kind, 'same')
})
