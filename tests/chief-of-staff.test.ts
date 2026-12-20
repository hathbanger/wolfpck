import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openSession } from '../runtime/agent-therapy.ts'
import { mobileNavigation, packSecondContacts, setPackAlpha, setPackSecond } from '../runtime/command-center-home.ts'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { ownerNotificationAllowed } from '../runtime/notification-policy.ts'
import { packDashboard } from '../runtime/pack-dashboard.ts'
import { chiefOfStaffFields, instructions } from '../runtime/prompts.ts'
import { Pack } from '../runtime/store.ts'
import { sessionAllows } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { mayRun } from '../server/roles.ts'

const binding = { provider: 'openai' as const, model: 'execution-fixture' }

function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'chief-of-staff-'))
  const p = new Pack(dir, uuid(), 'Team')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const member = (thread: string) => String(p.one('select owner from threads where id=?', thread).owner)
  const alphaThread = p.agent('Juno', 'Lead', 'J', binding)
  const secondThread = p.agent('Rook', 'Operations', 'R', binding)
  const teammateThread = p.agent('Dibs', 'Product feedback', 'D', binding)
  const alpha = member(alphaThread), second = member(secondThread), teammate = member(teammateThread)
  setPackAlpha(p, alpha)
  const turn = (thread: string, text = 'Check on the team.') => {
    p.message(thread, text)
    const claimed = p.claim()!
    const run = uuid()
    p.run('insert into segments values(?,?,?,?,?,?,NULL,?)', run, thread, claimed.id, '{}', run, null, '{}')
    return agentPrincipal(p, claimed, run, [], [])
  }
  const finish = () => p.run("update tasks set state='completed' where state in ('running','claimed')")
  return { p, alpha, second, teammate, alphaThread, secondThread, teammateThread, turn, finish }
}

const fields = { agent_name: 'Juno', role_name: 'Lead', pack_name: 'Fixture', membership_id: 'm', root_job_id: 'r' }
const watch = { action: 'start', title: 'Release PR', condition: 'The release PR is merged.' }

test('the owner sets and clears a Chief of Staff; the Alpha cannot hold both roles', t => {
  const { p, alpha, second, teammate } = setup(t)
  assert.equal(packSecondContacts(p).second, null)
  assert.equal(setPackSecond(p, second)?.member, second)
  assert.equal(packSecondContacts(p).second?.name, 'Rook')
  assert.throws(() => setPackSecond(p, alpha), /Alpha cannot also be the Chief of Staff/)
  assert.throws(() => setPackSecond(p, uuid()), /active agent/)
  assert.equal(packSecondContacts(p).second?.member, second)
  assert.equal(setPackSecond(p, null), null)
  assert.equal(packSecondContacts(p).second, null)

  setPackSecond(p, teammate)
  const card = mobileNavigation([p]).packs[0]
  assert.equal(card.alpha?.member, alpha)
  assert.equal(card.second?.member, teammate)

  assert.equal(mayRun('operator', 'packSecondSet', p.id), true)
  assert.equal(mayRun('member', 'packSecondSet', p.id), false)
  assert.equal(mayRun('viewer', 'packSecondSet', p.id), false)

  setPackAlpha(p, teammate)
  assert.equal(packSecondContacts(p).alpha?.member, teammate)
  assert.equal(packSecondContacts(p).second, null, 'making the Chief of Staff the Alpha clears the Chief of Staff')
})

test('the Pack dashboard returns the Alpha, Chief of Staff and choices', async t => {
  const { p, alpha, second } = setup(t)
  setPackSecond(p, second)
  const view = await packDashboard(p, { peers: new Map() } as never)
  assert.equal(view.leadership?.alpha?.member, alpha)
  assert.equal(view.leadership?.second?.member, second)
  assert.ok(view.leadership?.contacts.some(contact => contact.member === second))
})

test('with a Chief of Staff, the Alpha hands PR watches over but keeps work watches; others are unaffected', async t => {
  const { p, second, alphaThread, teammateThread, turn, finish } = setup(t)
  const before = turn(alphaThread, 'Watch the release PR until it merges.')
  assert.equal(before.chiefOfStaffHandoff, undefined)
  const started = await invoke(p, before, 'work.watch', watch)
  assert.equal(started.outcome, 'ok', JSON.stringify(started))
  const id = (started.data as { watches: { id: string }[] }).watches[0].id
  finish()

  setPackSecond(p, second)
  const alpha = turn(alphaThread, 'Watch the docs PR until it merges.')
  assert.equal(alpha.chiefOfStaffHandoff?.name, 'Rook')
  const own = await invoke(p, alpha, 'work.watch', { ...watch, title: 'Docs PR' })
  assert.equal(own.outcome, 'ok', JSON.stringify(own))
  const github = await invoke(p, alpha, 'github.watch', { action: 'start', target: 'https://github.com/example/repo/pull/7', care: true })
  assert.equal(github.outcome, 'denied')
  assert.match(github.summary, /Hand this watch to Rook, your Chief of Staff: start it with watcher=Rook, or use team\.consult mode=assign including what to watch and the finish condition\./)
  const self = await invoke(p, alpha, 'github.watch', { action: 'start', target: 'https://github.com/example/repo/pull/7', watcher: 'juno' })
  assert.match(self.summary, /Hand this watch to Rook/)

  const listed = await invoke(p, alpha, 'work.watch', { action: 'list' })
  assert.equal(listed.outcome, 'ok', JSON.stringify(listed))
  assert.equal((listed.data as { watches: unknown[] }).watches.length, 2)
  const stopped = await invoke(p, alpha, 'work.watch', { action: 'stop', id })
  assert.equal(stopped.outcome, 'ok', JSON.stringify(stopped))
  finish()

  const teammate = turn(teammateThread, 'Watch the intake PR until it merges.')
  assert.equal(teammate.chiefOfStaffHandoff, undefined)
  const theirs = await invoke(p, teammate, 'work.watch', { ...watch, title: 'Intake PR' })
  assert.equal(theirs.outcome, 'ok', JSON.stringify(theirs))
})

test('the Chief of Staff runs therapy on a teammate but never on itself', t => {
  const { p, alpha, second, teammate, secondThread, teammateThread, turn, finish } = setup(t)
  p.message(teammateThread, 'File the card report.')
  const task = String(p.one('select id from tasks where owner=? order by rowid desc limit 1', teammate).id)
  p.run("update tasks set state='completed' where id=?", task)
  const rook = { actor: 'agent' as const, member: second }
  assert.throws(() => openSession(p, rook, { member: teammate, tasks: [task], note: 'Not the Chief of Staff yet.' }), /Only the Pack Alpha or Chief of Staff/)
  assert.equal(sessionAllows(turn(secondThread), 'team.therapy_open'), false)
  finish()

  setPackSecond(p, second)
  const c = turn(secondThread)
  assert.equal(c.packSecond, true)
  for (const tool of ['team.therapy_list', 'team.therapy_open', 'team.therapy_turn', 'team.therapy_case', 'team.therapy_submit'] as const)
    assert.equal(sessionAllows(c, tool), true, tool)
  assert.throws(() => openSession(p, rook, { member: second, note: 'The Chief of Staff on itself.' }), /Chief of Staff cannot run therapy on itself/)
  assert.throws(() => openSession(p, { actor: 'agent', member: alpha }, { member: alpha, note: 'The Alpha on itself.' }), /Alpha cannot run therapy on itself/)
  const opened = openSession(p, rook, { member: teammate, tasks: [task], note: 'Dibs drafted instead of filing.' })
  assert.equal(opened.member, teammate)
  assert.equal(String(p.one('select trigger from therapy_sessions where id=?', opened.session).trigger), 'chief_of_staff')
})

test('the Alpha and Chief of Staff prompt paragraphs appear only when a Chief of Staff is set', t => {
  const { p, alpha, second, teammate } = setup(t)
  const prompt = (member: string, name: string) => instructions({ ...fields, agent_name: name, ...chiefOfStaffFields(packSecondContacts(p), member) }, 'Lead')
  const alphaLine = /Rook is your Chief of Staff/
  const secondLine = /You serve as this Pack’s Chief of Staff for the Alpha Juno/
  assert.doesNotMatch(prompt(alpha, 'Juno'), alphaLine)
  assert.doesNotMatch(prompt(second, 'Rook'), secondLine)

  setPackSecond(p, second)
  const lead = prompt(alpha, 'Juno')
  assert.match(lead, alphaLine)
  assert.match(lead, /team\.consult mode=assign/)
  assert.doesNotMatch(lead, secondLine)
  const staff = prompt(second, 'Rook')
  assert.match(staff, secondLine)
  assert.match(staff, /Never message the owner unless the owner wrote to you directly/)
  assert.doesNotMatch(staff, alphaLine)
  const other = prompt(teammate, 'Dibs')
  assert.doesNotMatch(other, alphaLine)
  assert.doesNotMatch(other, secondLine)
})

test('the Chief of Staff does not notify the owner on its own', t => {
  const { p, alpha, second, alphaThread, secondThread } = setup(t)
  setPackSecond(p, second)
  const feed = desktopMessages()
  feed.watch(p)
  const allowed = () => feed.collect(p).filter(n => ownerNotificationAllowed(p, n)).map(n => n.body)
  p.event(alphaThread, null, alpha, 'text', { text: 'Alpha: the release shipped.', ownerNotify: 'done' })
  p.event(secondThread, null, second, 'text', { text: 'Rook: the watch finished.' })
  p.event(secondThread, null, second, 'text', { text: 'Rook: release done.', ownerNotify: 'done' })
  assert.deepEqual(allowed(), ['Alpha: the release shipped.'])

  const asked = p.message(secondThread, 'Rook, did the docs PR merge?')
  p.run("update events set body=json_set(body,'$.peopleOwner',1) where task=? and author='owner'", asked)
  p.event(secondThread, asked, second, 'text', { text: 'Yes, it merged.' })
  assert.deepEqual(allowed(), ['Yes, it merged.'])
})
