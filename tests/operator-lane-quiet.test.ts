import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { markOperatorSend, operatorLaneBody } from '../runtime/operator-lane.ts'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { directAnswer } from '../runtime/answer-notifications.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { ownerReportPreference, saveOwnerReportPreference } from '../runtime/report-intent.ts'
import { mobileNavigation } from '../runtime/command-center-home.ts'
import { steerConversationWork, trackConversationWork } from '../runtime/conversation-work.ts'
import { DeploymentSteering, ownerTasks } from '../runtime/deployment-steering.ts'
import { wateringActivity } from '../ui/watering-activity.ts'

const binding = { provider: 'ollama', model: 'fixture' } as const

function pack(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-operator-quiet-'))
  const p = new Pack(join(dir, 'packs'), randomUUID(), 'Operator quiet')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Anvil', 'Lead', 'A', binding)
  const member = p.one('select owner from threads where id=?', thread).owner as string
  return { p, thread, member }
}

const operator = operatorLaneBody('Codex')

test('a late Watering Hole reply stays grouped without hiding personal replies or a pending decision', () => {
  // The original assignment has scrolled out of the loaded history.
  const task = 'review'
  const rows = [
    { id: 'personal', task, kind: 'text', body: { text: 'Which change?' } },
    { id: 'result', task, kind: 'text', body: { ...operator, text: 'Reviewed.' } },
    { id: 'decision', task, kind: 'live_message' },
  ]
  const jobs = new Map([[task, { wateringHole: true, state: 'running', pendingInput: true }]])
  const updates = new Map([['decision', { key: 'task/' + task, label: operator.operator }]])
  const { groups, byEvent } = wateringActivity(rows, jobs, updates)
  assert.deepEqual([...byEvent], [['result', 'watering/review']])
  assert.equal(groups.get('watering/review')?.entries[0].index, 1)
})

test('owner banners, pushes and direct-answer alerts skip operator-lane events', t => {
  const { p, thread, member } = pack(t)
  const feed = desktopMessages()
  feed.watch(p)
  p.event(thread, null, 'owner', 'text', { text: 'Rebase PR 12', ...operator })
  p.event(thread, null, member, 'text', { text: 'Rebased at abc123.', ...operator })
  p.event(thread, null, member, 'text', { text: 'Your release is live.' })
  assert.deepEqual(feed.collect(p).map(notice => notice.body), ['Your release is live.'])

  const answered = (origin: Record<string, unknown>, reply: Record<string, unknown> = {}) => {
    const root = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', root, 'Answer')
    const task = p.task(root, member, thread, 'What shipped today?', 'completed')
    p.event(thread, task, 'owner', 'text', { text: 'What shipped today?', peopleOwner: 1, ...origin })
    return directAnswer(p, thread, p.event(thread, task, member, 'text', { text: 'The parser fix.', ...reply }))
  }
  assert.equal(answered({})?.body, 'The parser fix.')
  assert.equal(answered(operator), undefined)
  assert.equal(answered({}, operator), undefined)
})

test('operator messages are never learned as the owner’s words', t => {
  const { p, thread, member } = pack(t)
  const rule = 'If someone asks for a product name, use Lobster Atlas as the working name'
  const send = (text: string, label?: string) => {
    const key = randomUUID()
    return p.tx(() => markOperatorSend(p, 'message', { thread, key, ...(label && { operator: label }) },
      () => acceptConversationMessage(p, thread, key, text, {})))
  }
  send(rule + '.', 'Codex')
  send('Your favorite food is now ramen.', 'Codex')
  assert.deepEqual(p.guidance(member, 'Could you suggest a product name?'), [])
  assert.deepEqual(p.profileFacts(member, 'favorite food'), [])
  assert.equal(p.one("select count(*) n from events where author='owner' and json_extract(body,'$.lane')='operator'").n, 2)

  const marked = p.event(thread, null, 'owner', 'text', { text: 'Your favorite drink is now tea.', ...operator })
  p.rememberOwnerContext(member, 'Anvil', marked, 'Your favorite drink is now tea.')
  assert.deepEqual(p.profileFacts(member, 'favorite drink'), [])

  const key = randomUUID()
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, 'Report')
  const task = p.task(root, member, thread, 'Write me a full report', 'queued')
  p.event(thread, task, 'owner', 'text', { text: 'Write me a full report', requestKey: key, ...operator })
  saveOwnerReportPreference(p, thread, task, key)
  assert.equal(ownerReportPreference(p), undefined)

  send(rule + '.')
  assert.deepEqual(p.guidance(member, 'Could you suggest a product name?'), [rule])
})

test('the Command Center chat preview keeps the owner’s last real message', t => {
  const { p, thread } = pack(t)
  p.agent('Bea', 'Reviewer', 'B', binding)
  const member = p.one('select owner from threads where id=?', thread).owner
  p.event(thread, null, 'owner', 'text', { text: 'What shipped today?' })
  p.event(thread, null, 'owner', 'text', { text: 'Rebase PR 12', ...operator })
  p.event(thread, null, member, 'text', { text: 'Rebased at abc123.', ...operator })
  const chat = mobileNavigation([p]).recentChats.find(row => row.thread === thread)!
  assert.deepEqual([chat.sender, chat.preview], ['You', 'What shipped today?'])
})

test('tasks steer sends its instruction as a labelled operator', async t => {
  const { p, thread } = pack(t)
  const task = p.message(thread, 'Build the parser')
  p.run("update tasks set state='running' where id=?", task)
  trackConversationWork(p, thread, task, 'Build the parser')
  const labels: string[] = []
  const steer = async (id: string, text: string, label: string) => {
    labels.push(label)
    return p.tx(() => markOperatorSend(p, 'conversationSteer', { thread, id, text, operator: label },
      () => steerConversationWork(p, thread, id, text)))
  }
  const live = new DeploymentSteering()
  await ownerTasks(p, thread, { action: 'steer', ref: task, text: 'Keep the API stable', as: 'Claude Code' }, false, live, steer)
  await ownerTasks(p, thread, { action: 'steer', ref: task, text: 'Add a test' }, false, live, steer)
  assert.deepEqual(labels, ['Claude Code', 'Operator'])
  const added = p.rows(`select json_extract(body,'$.text') text,json_extract(body,'$.lane') lane,json_extract(body,'$.operator') operator
    from events where task=? and author='owner' and json_extract(body,'$.addedInstruction')=1 order by rowid`, task)
  assert.deepEqual(added.map(r => [r.text, r.lane, r.operator]), [['Keep the API stable', 'operator', 'Claude Code'], ['Add a test', 'operator', 'Operator']])
  assert.equal(p.one("select json_extract(body,'$.lane') lane from events where task=? and author='owner' and json_extract(body,'$.text')='Build the parser'", task).lane, null)
  await assert.rejects(ownerTasks(p, thread, { action: 'steer', ref: task, text: 'x', as: '' }, false, live, steer))

  const cli = readFileSync(new URL('../server/pack-cli.ts', import.meta.url), 'utf8')
  assert.match(cli, /control\(\{ action: 'steer', ref, text, as: operatorFlag\(flags\)/)
  const service = readFileSync(new URL('../runtime/service.ts', import.meta.url), 'utf8')
  assert.match(service, /\(id, text, operator\): Promise<unknown> => command\('conversationSteer', \{ pack: p\.id, thread, id, text, operator \}\)/)
})

// scripts/operator-lane-desktop-proof.ts clicks both kinds of quoted desktop
// results and verifies that the correct group opens and the target has focus.
test('jumping to a message inside a folded iPhone operator run opens that run', () => {
  const ios = readFileSync(new URL('../ios/WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift', import.meta.url), 'utf8')
  assert.match(ios, /if let run = operatorRuns\[destination\.entry\], !expandedOperatorLanes\.contains\(run\.head\) \{\s*expandedOperatorLanes\.insert\(run\.head\)/)
})
