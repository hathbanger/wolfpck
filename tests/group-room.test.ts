import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { archivedGroups, asksGroupTeammate, groupRoomContext, groupRoomSnapshot, groupWelcome, guestCall, kickoffRound, onBuildProgress, inviteGroupGuest, roundTick, setGroupArchived, setGroupFormat } from '../runtime/group-room.ts'
import { Pack } from '../runtime/store.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { mayRun } from '../server/roles.ts'
import { forkRuntime } from './fixtures/headless.ts'

const it = { agent: '01a1c755-414a-7431-893e-b74d9a1390b6', name: 'it', keyId: '2ec00c04-2a36-48cc-a84b-bd771cb9f87d', source: 'agent-key' }
const other = { ...it, agent: '01a1c755-0000-7431-893e-b74d9a1390b6', name: 'mallory' }

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-room-'))
  const p = new Pack(dir, randomUUID(), 'Room Pack')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  p.db.exec('pragma foreign_keys=off')
  const ids = ['Bolt', 'Dibs', 'Tally'].map((name) => {
    const id = randomUUID()
    p.run("insert into agents(id,name,role,avatar) values(?,?,'Builds.','B')", id, name)
    return id
  })
  const thread = randomUUID()
  p.run('insert into threads(id,owner,peer) values(?,?,null)', thread, ids[0])
  p.run('insert into groups(id,members) values(?,?)', thread, JSON.stringify(ids))
  return { p, ids, thread }
}

const taskOf = (p: Pack, id: string) => p.one('select owner,input,state from tasks where id=?', id)

test('an outside agent joins with a one-time invite and wakes one member per post', (t) => {
  const { p, ids, thread } = fixture(t)
  const invite = inviteGroupGuest(p, thread, { label: 'it', trust: 'advisor', disclosure: 'guarded' })
  assert.throws(() => guestCall(p, invite.id, it, { action: 'brief' }), /Join with your invite code first/)
  assert.throws(() => guestCall(p, invite.id, it, { action: 'join', invite: 'x'.repeat(32) }), /not valid/)
  assert.deepEqual(guestCall(p, invite.id, it, { action: 'join', invite: invite.code }), { joined: true, seat: invite.id })
  assert.throws(() => guestCall(p, invite.id, other, { action: 'join', invite: invite.code }), /another agent/)
  assert.throws(() => guestCall(p, invite.id, other, { action: 'read' }), /another agent/)

  const brief = guestCall(p, invite.id, it, { action: 'brief' }) as any
  assert.equal(brief.format, 'open')
  assert.equal(brief.members[0].coordinator, true)
  assert.match(brief.seat.meaning, /Advisor.*only share what is public/)

  const said = guestCall(p, invite.id, it, { action: 'say', text: 'Have you considered caching the roster?' }) as any
  assert.equal(said.answering, 'Bolt')
  const woken = p.rows('select owner,input from tasks where thread=?', thread)
  assert.equal(woken.length, 1)
  assert.equal(woken[0].owner, ids[0])
  assert.match(woken[0].input, /seated as Advisor: evaluate it carefully/)
  assert.match(woken[0].input, /"Have you considered caching the roster\?"/)

  assert.equal((guestCall(p, invite.id, it, { action: 'say', text: '@dibs what about the iPhone?' }) as any).answering, 'Dibs')

  const read = guestCall(p, invite.id, it, { action: 'read', after: 0 }) as any
  assert.deepEqual(read.messages.map((m: any) => m.author), ['it (outside agent)', 'it (outside agent)'])

  const context = groupRoomContext(p, thread, ids[1])
  assert.match(context, /Outside agents are seated/)
  assert.match(context, /it: Treat their ideas as proposals/)
  assert.match(context, /Guarded: be genuinely helpful, but share only what is already public/)
  assert.match(context, /apply the guarded rule to everything you write here/)

  assert.equal((groupRoomSnapshot(p).groupGuests[0] as any).state, 'seated')
  assert.equal(JSON.stringify(groupRoomSnapshot(p)).includes(invite.code), false, 'the invite code never leaves the invite reply')
  guestCall(p, invite.id, it, { action: 'done' })
  assert.throws(() => guestCall(p, invite.id, it, { action: 'say', text: 'still here?' }), /closed/)
})

test('guest posts are rate limited', (t) => {
  const { p, thread } = fixture(t)
  const invite = inviteGroupGuest(p, thread, { trust: 'source' })
  guestCall(p, invite.id, it, { action: 'join', invite: invite.code })
  for (let i = 0; i < 30; i++) guestCall(p, invite.id, it, { action: 'say', text: 'point ' + i })
  assert.throws(() => guestCall(p, invite.id, it, { action: 'say', text: 'one more' }), /30 times an hour/)
  assert.match(taskOf(p, p.rows('select id from tasks order by rowid limit 1')[0].id).input, /seated as Source: use it as information only/)
})

test('a roundtable gives each member one turn in order, then the coordinator synthesizes', (t) => {
  const { p, ids, thread } = fixture(t)
  setGroupFormat(p, thread, 'roundtable')
  const first = p.message(thread, 'Should we ship the deck redesign this week?')
  assert.equal(taskOf(p, first).owner, ids[0])
  assert.match(taskOf(p, first).input, /Roundtable, turn 1 of 3[\s\S]*raised by the owner[\s\S]*"Pass\."/)
  const step = () => {
    const open = p.one("select id from tasks where thread=? and state='queued' order by rowid desc limit 1", thread).id
    p.run("update tasks set state='completed' where id=?", open)
    roundTick(p)
    return p.rows("select owner,input from tasks where thread=? and state='queued'", thread)
  }
  assert.equal(step()[0].owner, ids[1])
  assert.equal(step()[0].owner, ids[2])
  const synthesis = step()
  assert.equal(synthesis[0].owner, ids[0])
  assert.match(synthesis[0].input, /Roundtable synthesis/)
  assert.deepEqual(step(), [], 'the round ends after the synthesis')
  assert.equal(p.one('select state from group_rounds').state, 'done')
})

test('a roundtable stops when a turn fails, and @Name still addresses one member', (t) => {
  const { p, ids, thread } = fixture(t)
  setGroupFormat(p, thread, 'roundtable')
  const first = p.message(thread, 'Topic')
  p.run("update tasks set state='failed' where id=?", first)
  roundTick(p)
  assert.equal(p.rows("select 1 from tasks where state='queued'").length, 0)
  const direct = p.message(thread, '@Tally just you please')
  assert.equal(taskOf(p, direct).owner, ids[2])
  assert.throws(() => setGroupFormat(p, thread, 'chaos'))
})

test('removing a group chat waits for active work, ends outside seats and keeps the history for restoring', (t) => {
  const { p, ids, thread } = fixture(t)
  const seated = inviteGroupGuest(p, thread, { label: 'it', trust: 'advisor' })
  guestCall(p, seated.id, it, { action: 'join', invite: seated.code })
  const invited = inviteGroupGuest(p, thread, { label: 'pending' })
  guestCall(p, seated.id, it, { action: 'say', text: 'Please look at the roster.' })
  assert.throws(() => setGroupArchived(p, thread, true), /active work/)
  p.run("update tasks set state='completed' where thread=?", thread)

  assert.equal(setGroupArchived(p, thread, true), true)
  assert.equal(setGroupArchived(p, thread, true), true)
  assert.deepEqual(p.rows('select state from group_guests where thread=? order by created', thread).map((g) => g.state), ['closed', 'closed'])
  assert.throws(() => guestCall(p, seated.id, it, { action: 'read' }), /group chat was removed/)
  assert.throws(() => guestCall(p, invited.id, other, { action: 'join', invite: invited.code }), /group chat was removed/)
  assert.throws(() => p.message(thread, 'Anyone here?'), /Restore this group chat first/)
  assert.throws(() => inviteGroupGuest(p, thread, {}), /Restore this group chat first/)
  assert.throws(() => setGroupFormat(p, thread, 'work'), /Restore this group chat first/)
  const [removed] = archivedGroups(p)
  assert.equal(removed.id, thread)
  assert.equal(removed.names, 'Bolt, Dibs, Tally')
  assert.equal(typeof removed.archivedAt, 'number')
  assert.match(p.one("select body from events where thread=? and author=? and kind='text'", thread, 'guest:' + seated.id).body, /roster/)

  assert.equal(setGroupArchived(p, thread, false), true)
  assert.deepEqual(archivedGroups(p), [])
  assert.equal(taskOf(p, p.message(thread, 'Back again')).owner, ids[0])
  assert.equal(p.one('select state from group_guests where id=?', seated.id).state, 'closed')
})

test('a group chat with a roundtable in progress cannot be removed', (t) => {
  const { p, thread } = fixture(t)
  setGroupFormat(p, thread, 'roundtable')
  const first = p.message(thread, 'Should we ship?')
  p.run("update tasks set state='completed' where id=?", first)
  assert.throws(() => setGroupArchived(p, thread, true), /active work/)
  roundTick(p)
  p.run("update tasks set state='cancelled' where thread=? and state='queued'", thread)
  roundTick(p)
  assert.equal(setGroupArchived(p, thread, true), true)
})

test('the runtime hides a removed group chat from the snapshot and refuses owner messages until it is restored', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wp-room-archive-'))
  const pack = randomUUID()
  new Pack(root, pack, 'Room Pack').db.close()
  const runtime = forkRuntime(root, {})
  t.after(async () => { await runtime.close(); rmSync(root, { recursive: true, force: true }) })
  await runtime.ready
  const command = (action: string, args: Record<string, unknown> = {}) => runtime.call(action, { pack, ...args })
  const binding = { provider: 'ollama', model: 'room-test' }
  await command('agent', { name: 'Bolt', role: 'Builds.', avatar: 'B', binding })
  await command('agent', { name: 'Dibs', role: 'Reviews.', avatar: 'D', binding })
  const members = (await command('snapshot')).agents
    .filter((agent: { name: string }) => agent.name === 'Bolt' || agent.name === 'Dibs').map((agent: { id: string }) => agent.id)
  const group = await command('group', { members })
  const created = await command('snapshot')
  assert.ok(created.events.some((e: { thread: string; author: string; body: { text: string } }) => e.thread === group && e.author === 'system' &&
    /Open floor: Bolt answers each message\. Start a message with @Name/.test(e.body.text)))
  assert.equal(created.groupSettings.find((s: { thread: string }) => s.thread === group).hint, 'Open floor: Bolt answers each message. Start a message with @Name to ask one member.')

  assert.equal(await command('groupSetArchived', { thread: group, archived: true }), true)
  const hidden = await command('snapshot')
  assert.equal(hidden.groups.some((row: { id: string }) => row.id === group), false)
  assert.equal(hidden.threads.some((row: { id: string }) => row.id === group), false)
  assert.deepEqual(hidden.archivedGroups.map((row: { id: string; names: string }) => [row.id, row.names]), [[group, 'Bolt, Dibs']])
  await assert.rejects(command('message', { thread: group, key: randomUUID(), text: 'Still there?' }), /Restore this group chat first/)

  assert.equal(await command('groupSetArchived', { thread: group, archived: false }), true)
  const restored = await command('snapshot')
  assert.ok(restored.groups.some((row: { id: string }) => row.id === group))
  assert.deepEqual(restored.archivedGroups, [])
  assert.equal(mayRun('member', 'groupSetArchived'), false)
  assert.equal(mayRun('operator', 'groupSetArchived'), true)
})

const peer = '12D3KooW' + 'A'.repeat(44)

test('without a peer transport extension a seated agent cannot link a native peer', (t) => {
  const { p, thread } = fixture(t)
  const invite = inviteGroupGuest(p, thread, { label: 'it' })
  guestCall(p, invite.id, it, { action: 'join', invite: invite.code })
  assert.throws(() => guestCall(p, invite.id, it, { action: 'bindPeer', peer }), /no peer transport for outside agents/)
})

test('an outside agent reads only conversation, learns when @Name matches no member, and each post keeps its verified key', (t) => {
  const { p, ids, thread } = fixture(t)
  const invite = inviteGroupGuest(p, thread, { label: 'it', trust: 'advisor' })
  guestCall(p, invite.id, it, { action: 'join', invite: invite.code })
  assert.match((guestCall(p, invite.id, it, { action: 'brief' }) as any).howTo, /@Name to address one member \(Bolt, Dibs, Tally\); otherwise the coordinator, Bolt, answers/)

  p.message(thread, 'Find the roster cache')
  p.event(thread, null, ids[0], 'coding_tool', { id: randomUUID(), tool: 'coding.ast_grep', summary: '0 structural matches', outcome: 'ok' })
  p.event(thread, null, 'system', 'text', { text: '300 indexed files inspected · 267 skipped' })
  p.event(thread, null, ids[0], 'text', { text: 'There is no roster cache yet.' })
  const read = guestCall(p, invite.id, it, { action: 'read', after: 0 }) as any
  assert.deepEqual(read.messages.map((m: any) => [m.author, m.text]), [['Owner', 'Find the roster cache'], ['Bolt', 'There is no roster cache yet.']])

  const unknown = guestCall(p, invite.id, it, { action: 'say', text: '@Iris can you check the cache?' }) as any
  assert.equal(unknown.answering, 'Bolt')
  assert.equal(unknown.notice, 'Iris isn’t in this chat. Members: Bolt, Dibs, Tally.')
  assert.equal(p.one('select owner from tasks order by rowid desc limit 1').owner, ids[0])
  const known = guestCall(p, invite.id, it, { action: 'say', text: '@Tally your view?' }) as any
  assert.equal(known.answering, 'Tally')
  assert.equal('notice' in known, false)

  const body = JSON.parse(p.one('select body from events where id=?', unknown.posted).body)
  assert.equal(body.keyId, it.keyId)
  assert.equal(body.agent, it.agent)

  const rotated = { ...it, keyId: '3fd11d15-3b47-49dd-b95c-ce882dc0a98e' }
  guestCall(p, invite.id, rotated, { action: 'say', text: 'Posted with my new key.' })
  assert.equal(p.one('select key from group_guests where id=?', invite.id).key, rotated.keyId)
  assert.equal(JSON.parse(p.one("select body from events where author=? and kind='text' order by rowid desc limit 1", 'guest:' + invite.id).body).keyId, rotated.keyId)
  assert.throws(() => guestCall(p, invite.id, { ...other, keyId: rotated.keyId }, { action: 'say', text: 'impostor' }), /another agent/)
  assert.equal((groupRoomSnapshot(p).groupGuests[0] as any).posts, 3)
  assert.equal(JSON.stringify(read).includes(it.keyId), false)
})

function run(p: Pack, thread: string, text: string, reply?: (task: string, owner: string) => string | undefined) {
  const names = new Map(p.rows('select id,name from agents').map((a) => [a.id, a.name]))
  const before = p.one('select count(*) n from tasks where thread=?', thread).n
  p.message(thread, text)
  for (let i = 0; i < 20; i++) {
    const open = p.rows("select id,owner from tasks where thread=? and state='queued'", thread)
    if (!open.length) break
    for (const t of open) {
      const said = reply?.(t.id, t.owner)
      if (said) p.event(thread, t.id, t.owner, 'text', { text: said })
      p.run("update tasks set state='completed' where id=?", t.id)
    }
    roundTick(p)
  }
  return p.rows('select owner,input from tasks where thread=? order by rowid', thread).slice(before)
    .map((t) => ({ who: names.get(t.owner), input: String(t.input) }))
}

const order = (turns: { who?: string }[]) => turns.map((t) => t.who)

test('review: each non-coordinator member critiques once, then the coordinator gives a verdict', (t) => {
  const { p, thread } = fixture(t)
  setGroupFormat(p, thread, 'review')
  const turns = run(p, thread, 'Please review https://github.com/acme/app/pull/12')
  assert.deepEqual(order(turns), ['Dibs', 'Tally', 'Bolt'])
  assert.match(turns[0].input, /Review, turn 1 of 2[\s\S]*pull\/12[\s\S]*Blocking, Should or Nit/)
  assert.match(turns[2].input, /Verdict: ship", "Verdict: ship with changes" or "Verdict: don’t ship"[\s\S]*checklist/)
  assert.equal(p.one('select state,kind from group_rounds').state, 'done')
  assert.equal(p.one('select kind from group_rounds').kind, 'review')
  assert.deepEqual(order(run(p, thread, '@Tally just you')), ['Tally'])
})

test('debate: two members argue and rebut, then the coordinator recommends; @A vs @B picks the pair', (t) => {
  const { p, thread } = fixture(t)
  setGroupFormat(p, thread, 'debate')
  const turns = run(p, thread, 'We should move CI to self-hosted runners')
  assert.deepEqual(order(turns), ['Dibs', 'Tally', 'Dibs', 'Tally', 'Bolt'])
  assert.match(turns[0].input, /Debate, turn 1 of 5[\s\S]*You argue FOR/)
  assert.match(turns[1].input, /You argue AGAINST/)
  assert.match(turns[4].input, /Debate recommendation[\s\S]*strongest point for/)

  const picked = run(p, thread, '@Tally vs @Bolt Ship on Fridays')
  assert.deepEqual(order(picked), ['Tally', 'Bolt', 'Tally', 'Bolt', 'Bolt'])
  assert.match(picked[0].input, /"Ship on Fridays"/)

  const unknown = run(p, thread, '@Iris vs @Dibs Rewrite in Rust')
  assert.deepEqual(order(unknown), ['Dibs', 'Tally', 'Dibs', 'Tally', 'Bolt'])
  assert.match(p.one("select body from events where author='system' order by rowid desc limit 1").body, /isn’t a pair of two members here, so Dibs and Tally debate/)
  assert.deepEqual(order(run(p, thread, '@Dibs what do you think?')), ['Dibs'])
})

test('debate in a two-member chat pits the coordinator against the other member, and falls back to open floor with one member', (t) => {
  const { p, ids, thread } = fixture(t)
  p.run('update groups set members=? where id=?', JSON.stringify(ids.slice(0, 2)), thread)
  setGroupFormat(p, thread, 'debate')
  assert.deepEqual(order(run(p, thread, 'Tabs over spaces')), ['Bolt', 'Dibs', 'Bolt', 'Dibs', 'Bolt'])

  p.run('update groups set members=? where id=?', JSON.stringify(ids.slice(0, 1)), thread)
  const before = p.one('select count(*) n from group_rounds').n
  const alone = run(p, thread, 'Tabs over spaces')
  assert.deepEqual(alone, [{ who: 'Bolt', input: 'Tabs over spaces' }])
  assert.equal(p.one('select count(*) n from group_rounds').n, before)
  assert.match(p.one("select body from events where author='system' order by rowid desc limit 1").body, /Debate needs two members, so Bolt answers this as Open floor/)
})

test('brainstorm: every member adds ideas without repeating, then the coordinator ranks the top 3', (t) => {
  const { p, thread } = fixture(t)
  setGroupFormat(p, thread, 'brainstorm')
  const turns = run(p, thread, 'Names for the release')
  assert.deepEqual(order(turns), ['Bolt', 'Dibs', 'Tally', 'Bolt'])
  assert.match(turns[1].input, /Brainstorm, turn 2 of 3[\s\S]*up to 3 distinct ideas[\s\S]*do not repeat or critique/)
  assert.match(turns[3].input, /rank the top 3[\s\S]*asking the owner which one to pursue/)
})

test('standup: each member reports from their recent work, then the coordinator summarizes blockers', (t) => {
  const { p, ids, thread } = fixture(t)
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, 'Fix the flaky login test')
  p.task(root, ids[2], thread, 'Fix the flaky login test', 'completed')
  setGroupFormat(p, thread, 'standup')
  const turns = run(p, thread, 'Standup please')
  assert.deepEqual(order(turns), ['Bolt', 'Dibs', 'Tally', 'Bolt'])
  assert.match(turns[2].input, /Done: …\nNext: …\nBlocked: …[\s\S]*"Fix the flaky login test"/)
  assert.doesNotMatch(turns[1].input, /flaky login/)
  assert.match(turns[3].input, /exactly 3 lines: the blockers, who needs what/)
})

test('office hours: a clear match answers in one turn, otherwise the coordinator routes to one member who answers', (t) => {
  const { p, ids, thread } = fixture(t)
  p.run("update agents set role='Coordinates the team.' where id=?", ids[0])
  p.run("update agents set role='Designs the iPhone app and its screens.' where id=?", ids[1])
  p.run("update agents set role='Owns CI pipelines, flaky tests and releases.' where id=?", ids[2])
  setGroupFormat(p, thread, 'office_hours')
  const direct = run(p, thread, 'Why are the CI pipelines failing on flaky tests?')
  assert.deepEqual(order(direct), ['Tally'])
  assert.match(direct[0].input, /Office hours[\s\S]*best fit/)

  const routed = run(p, thread, 'Who decides our pricing?', (_task, owner) => owner === ids[0] ? 'Route: Dibs, closest to the customer.' : 'Answer.')
  assert.deepEqual(order(routed), ['Bolt', 'Dibs'])
  assert.match(routed[0].input, /Office hours routing[\s\S]*"Route: <Name>"/)
  assert.match(routed[1].input, /Bolt routed this question to you/)

  const kept = run(p, thread, 'Who decides our roadmap?', () => 'I can answer that myself: the owner.')
  assert.deepEqual(order(kept), ['Bolt'])
  assert.deepEqual(order(run(p, thread, '@Dibs how is the iPhone app?')), ['Dibs'])
})

test('a failed turn in any format ends the round with a note', (t) => {
  const { p, thread } = fixture(t)
  setGroupFormat(p, thread, 'brainstorm')
  const first = p.message(thread, 'Ideas?')
  p.run("update tasks set state='failed' where id=?", first)
  roundTick(p)
  assert.equal(p.rows("select 1 from tasks where state='queued'").length, 0)
  assert.equal(p.one('select state from group_rounds').state, 'done')
  assert.match(p.one("select body from events where author='system' order by rowid desc limit 1").body, /Brainstorm stopped: Bolt’s turn failed/)
})

test('a format change posts one welcome note and the snapshot carries every chat’s hint', (t) => {
  const { p, ids, thread } = fixture(t)
  groupWelcome(p, thread)
  assert.match(p.one("select body from events where thread=? and author='system' order by rowid desc limit 1", thread).body, /Open floor: Bolt answers each message\. Start a message with @Name to ask one member\. Change the format in Group settings\./)
  let snap = groupRoomSnapshot(p)
  assert.deepEqual(snap.groupSettings, [{ thread, format: 'open', label: 'Open floor', hint: 'Open floor: Bolt answers each message. Start a message with @Name to ask one member.' }])
  assert.deepEqual(snap.groupFormats.map((f) => f.id), ['open', 'roundtable', 'work', 'review', 'debate', 'brainstorm', 'standup', 'office_hours', 'build'])
  assert.ok(snap.groupFormats.every((f) => f.label && f.hint))

  const before = p.one("select count(*) n from events where thread=? and author='system'", thread).n
  setGroupFormat(p, thread, 'roundtable')
  const notes = p.rows("select body from events where thread=? and author='system'", thread).slice(before)
  assert.equal(notes.length, 1)
  assert.equal(JSON.parse(notes[0].body).text, 'Format set to Roundtable. Roundtable: every member answers in turn, then Bolt sums up. Start a message with @Name to ask one member.')
  snap = groupRoomSnapshot(p)
  assert.equal(snap.groupSettings[0].hint, 'Roundtable: every member answers in turn, then Bolt sums up. Start a message with @Name to ask one member.')

  setGroupFormat(p, thread, 'review')
  const invite = inviteGroupGuest(p, thread, { label: 'it', trust: 'source' })
  guestCall(p, invite.id, it, { action: 'join', invite: invite.code })
  const brief = guestCall(p, invite.id, it, { action: 'brief' }) as any
  assert.equal(brief.formatName, 'Review')
  assert.match(brief.rules, /Blocking, Should or Nit/)
  assert.match(brief.hint, /Bolt gives a ship verdict/)
  assert.equal((guestCall(p, invite.id, it, { action: 'say', text: 'Review my plan: cache the roster.' }) as any).answering, 'Dibs')
  assert.match(p.one("select input from tasks where owner=? and state='queued'", ids[1]).input, /seated as Source[\s\S]*Review, turn 1 of 2[\s\S]*it \(outside agent\) shared/)
})

test('the coordinator is told to explain the format and to actually ask a teammate', (t) => {
  const { p, ids, thread } = fixture(t)
  setGroupFormat(p, thread, 'work')
  const context = groupRoomContext(p, thread, ids[0])
  assert.match(context, /You are this chat’s coordinator/)
  assert.match(context, /how this chat or its format works, explain it concretely in 2-4 sentences: Work session: Bolt splits/)
  assert.match(context, /@Name addresses one member \(Bolt, Dibs, Tally\)/)
  assert.match(context, /switched under Group settings/)
  assert.match(context, /do it in this turn: call team\.consult with mode=ask[\s\S]*Never just offer/)
  assert.doesNotMatch(groupRoomContext(p, thread, ids[1]), /coordinator\./)

  assert.equal(asksGroupTeammate(p, thread, 'will you ask Tally a question?'), true)
  assert.equal(asksGroupTeammate(p, thread, 'Can you check with @dibs about the release?'), true)
  assert.equal(asksGroupTeammate(p, thread, 'What does Tally think?'), true)
  assert.equal(asksGroupTeammate(p, thread, 'Don’t ask Tally, just answer.'), false)
  assert.equal(asksGroupTeammate(p, thread, 'How do we do this chat format?'), false)
  assert.equal(asksGroupTeammate(p, thread, '@Tally ask Tally'), false)
  assert.equal(asksGroupTeammate(p, thread, '@Tally ask Bolt about it'), true)
})

test('an older Pack drops the format check and keeps its settings and running roundtable', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-room-old-'))
  const id = randomUUID()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const old = new Pack(dir, id, 'Old Pack')
  old.db.exec('pragma foreign_keys=off')
  const ids = ['Bolt', 'Dibs'].map((name) => {
    const a = randomUUID()
    old.run("insert into agents(id,name,role,avatar) values(?,?,'Builds.','B')", a, name)
    return a
  })
  const thread = randomUUID()
  old.run('insert into threads(id,owner,peer) values(?,?,null)', thread, ids[0])
  old.run('insert into groups(id,members) values(?,?)', thread, JSON.stringify(ids))
  old.db.exec(`drop table group_settings; drop table group_rounds;
    create table group_settings(thread text primary key, format text not null default 'open' check(format in ('open','roundtable','work')), at integer not null);
    create table group_rounds(root text primary key, thread text not null, topic text not null, members text not null,
      next integer not null default 0, task text, state text not null default 'running' check(state in ('running','synthesizing','done')), at integer not null);`)
  old.run("insert into group_settings values(?,'roundtable',1)", thread)
  const root = randomUUID()
  old.run('insert into roots(id,objective) values(?,?)', root, 'Old topic')
  const first = old.task(root, ids[0], thread, 'Roundtable, turn 1 of 2', 'completed')
  old.run("insert into group_rounds(root,thread,topic,members,next,task,state,at) values(?,?,'Old topic',?,1,?,'running',1)", root, thread, JSON.stringify(ids), first)
  assert.throws(() => old.run("update group_settings set format='debate'"), /CHECK constraint/)
  old.db.close()

  const p = new Pack(dir, id, 'Old Pack')
  t.after(() => p.db.close())
  p.db.exec('pragma foreign_keys=off')
  assert.doesNotMatch(p.one("select sql from sqlite_master where name='group_settings'").sql, /check/i)
  assert.equal(groupRoomSnapshot(p).groupSettings[0].format, 'roundtable')
  roundTick(p)
  const next = p.one("select owner,input from tasks where state='queued'")
  assert.equal(next.owner, ids[1])
  assert.match(next.input, /Roundtable, turn 2 of 2[\s\S]*"Old topic"/)
  assert.equal(setGroupFormat(p, thread, 'office_hours'), 'office_hours')
  p.run("update group_settings set format='someday' where thread=?", thread)
  assert.equal(groupRoomSnapshot(p).groupSettings[0].format, 'open')
})

test('asking the coordinator to involve a teammate starts tracked work instead of a quick reply', (t) => {
  const { p, ids, thread } = fixture(t)
  setGroupFormat(p, thread, 'work')
  const asked = acceptConversationMessage(p, thread, randomUUID(), 'will you ask Tally a question?', {})
  assert.equal(asked.worker, true)
  assert.equal(taskOf(p, asked.id).owner, ids[0])
  const how = acceptConversationMessage(p, thread, randomUUID(), 'how do we do this chat format?', {})
  assert.equal(how.worker, false)
  assert.equal(p.one('select member from conversation_turns where id=?', how.id).member, ids[0])
})

test('build: the coordinator plans from the PRD, the crew builds and the coordinator checks, for at most 3 cycles', (t) => {
  const { p, thread } = fixture(t)
  setGroupFormat(p, thread, 'build')
  let refreshed = 0
  onBuildProgress(() => refreshed++)
  t.after(() => onBuildProgress(() => {}))
  const turns = run(p, thread, 'Build the todo app')
  assert.equal(refreshed, 5)
  assert.equal(groupRoomSnapshot(p).groupSettings.find((g) => g.thread === thread)?.progress, undefined)
  assert.match(turns[0].input, /knowledge\.guide[\s\S]*run its existing tests[\s\S]*memory\.write \(visibility shared\)/)
  assert.match(turns[4].input, /Update the Pack memory/)
  assert.deepEqual(order(turns), ['Bolt', ...Array(3).fill(['Bolt', 'Dibs', 'Tally', 'Bolt']).flat()])
  assert.match(turns[0].input, /Build plan[\s\S]*PRD\.md[\s\S]*numbered task list[\s\S]*Bolt, Dibs, Tally/)
  assert.match(turns[2].input, /Build cycle 1 of 3[\s\S]*run the tests and commit/)
  assert.match(turns[4].input, /Build checkpoint 1 of 3[\s\S]*"Build complete\."/)
  assert.match(turns[12].input, /Build checkpoint 3 of 3[\s\S]*last cycle/)
  assert.equal(p.one('select state from group_rounds').state, 'done')
})

test('build stops after the checkpoint that declares the build complete', (t) => {
  const { p, ids, thread } = fixture(t)
  setGroupFormat(p, thread, 'build')
  const turns = run(p, thread, 'Build the todo app', (task, owner) => {
    const input = p.one('select input from tasks where id=?', task).input
    if (owner !== ids[0]) return 'Done.'
    return /Build plan/.test(input) ? '1. @Bolt API\n2. @Dibs UI\n3. @Tally tests' : /Build checkpoint 1/.test(input) ? 'Build complete. All criteria pass.' : 'Done.'
  })
  assert.deepEqual(order(turns), ['Bolt', 'Bolt', 'Dibs', 'Tally', 'Bolt'])
  assert.equal(p.one('select state from group_rounds').state, 'done')
})

test('build skips members the coordinator did not assign, cycle by cycle', (t) => {
  const { p, ids, thread } = fixture(t)
  setGroupFormat(p, thread, 'build')
  const turns = run(p, thread, 'Build the todo app', (task, owner) => {
    const input = p.one('select input from tasks where id=?', task).input
    if (owner !== ids[0]) return 'Done.'
    if (/Build plan/.test(input)) return '1. @Dibs builds the list\n2. @Dibs adds storage'
    if (/Build checkpoint 1/.test(input)) return '1. @Tally adds the missing tests'
    if (/Build checkpoint 2/.test(input)) return 'Build complete. Tests pass.'
    return 'Done.'
  })
  assert.deepEqual(order(turns), ['Bolt', 'Bolt', 'Dibs', 'Bolt', 'Bolt', 'Tally', 'Bolt'])
})

test('a Workshop kickoff is posted as the Workshop and starts the build round', (t) => {
  const { p, ids, thread } = fixture(t)
  setGroupFormat(p, thread, 'build')
  const task = kickoffRound(p, thread, 'On the owner’s behalf: build the todo app.', 'Mason (Workshop)')
  const posted = p.one("select author,body from events where thread=? and kind='text' order by rowid desc limit 1", thread)
  assert.equal(posted.author, 'workshop')
  assert.equal(JSON.parse(posted.body).guest, 'Mason (Workshop)')
  assert.equal(p.one('select owner from tasks where id=?', task!).owner, ids[0])
  assert.match(p.one('select input from tasks where id=?', task!).input, /Mason \(Workshop\) asked[\s\S]*Build plan|Build plan[\s\S]*Mason \(Workshop\) asked/)
  assert.equal(p.one('select state from group_rounds where thread=?', thread).state, 'running')
})

test('the Build chat reports which step of the build is running', (t) => {
  const { p, ids, thread } = fixture(t)
  setGroupFormat(p, thread, 'build')
  const progress = () => groupRoomSnapshot(p).groupSettings.find((g) => g.thread === thread)?.progress
  const seen: string[] = []
  run(p, thread, 'Build the todo app', (task, owner) => {
    seen.push(progress()!)
    const input = p.one('select input from tasks where id=?', task).input
    if (owner !== ids[0]) return 'Done.'
    return /Build plan/.test(input) ? '1. @Bolt API\n2. @Dibs UI' : /Build checkpoint 1/.test(input) ? 'Build complete. All criteria pass.' : 'Done.'
  })
  assert.deepEqual(seen, [
    'Planning · Bolt is mapping the project and writing the task list',
    'Cycle 1 of 3 · Bolt is building',
    'Cycle 1 of 3 · Dibs is building',
    'Checkpoint 1 of 3 · Bolt is checking the work against the PRD',
  ])
  assert.equal(progress(), 'Build complete')
})

test('switching a member’s personal thread updates agents.binding for group chats without clobbering on group-thread switches', (t) => {
  const { p, ids, thread: groupThread } = fixture(t)
  const memberId = ids[1]!
  const coordId = ids[0]!
  const personalThread = randomUUID()
  p.run('insert into threads(id,owner,peer) values(?,?,null)', personalThread, memberId)
  const before = JSON.parse(p.one('select binding from active_agents where id=?', memberId).binding)
  const next = JSON.stringify({ provider: 'claude-code', model: 'claude-opus-5-5' })
  assert.notEqual(JSON.stringify(before), next)

  p.tx(() => p.applySwitch(p.one('select * from threads where id=?', personalThread), next))
  assert.equal(p.one('select binding from threads where id=?', personalThread).binding, next)
  assert.equal(p.one('select binding from active_agents where id=?', memberId).binding, next)
  const groupResolved = p.one(
    'select case when h.owner=a.id then h.binding else a.binding end binding from active_threads h,active_agents a where h.id=? and a.id=?',
    groupThread,
    memberId,
  ).binding
  assert.equal(groupResolved, next)

  const coordBefore = p.one('select binding from active_agents where id=?', coordId).binding
  const groupNext = JSON.stringify({ provider: 'openai', model: 'gpt-5' })
  p.tx(() => p.applySwitch(p.one('select * from threads where id=?', groupThread), groupNext))
  assert.equal(p.one('select binding from threads where id=?', groupThread).binding, groupNext)
  assert.equal(p.one('select binding from active_agents where id=?', coordId).binding, coordBefore)
})
