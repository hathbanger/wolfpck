import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import {
  chiefChat,
  chiefConnectorMessage,
  chiefMessage,
  setupCommandCenter,
  syncChiefReceipts,
} from '../runtime/command-center.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'

const binding = { provider: 'ollama' as const, model: 'fixture' }

function fixture(t: { after: (cleanup: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-chief-refusals-'))
  const packs = new Set<Pack>()
  const team = new Pack(dir, randomUUID(), 'Delivery')
  packs.add(team)
  t.after(() => {
    for (const p of packs) p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = team.agent('Porter', 'Checks releases', 'P', binding)
  const member = team.one('select owner from threads where id=?', thread).owner
  const center = setupCommandCenter(dir, packs)
  const chief = chiefChat(center)!
  const claim = () => {
    const task = center.claim()!
    const run = randomUUID()
    center.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, task.thread, task.id)
    return { task, agent: agentPrincipal(center, task, run) }
  }
  const work = () => ({
    assignments: center.one('select count(*) n from chief_assignments').n,
    centerTasks: center.one('select count(*) n from tasks').n,
    teamTasks: team.one('select count(*) n from tasks').n,
    teamEvents: team.one('select count(*) n from events').n,
  })
  return { packs, team, member, center, chief, claim, work }
}

test('a deck call from a connector chat is refused and points to the private chat with Chief', async (t) => {
  const { center, claim, work } = fixture(t)
  chiefConnectorMessage(center, 'telegram:55:42', randomUUID(), 'Review the deck.')
  const { agent } = claim()
  const before = work()
  const result = await invoke(center, agent, 'chief.staff', { action: 'deck' })
  t.diagnostic(`${result.outcome}: ${result.summary}`)
  assert.equal(result.outcome, 'denied')
  assert.equal(result.data ?? null, null)
  assert.deepEqual(work(), before)
  assert.match(result.summary, /ask the owner to open their private chat with Chief in the Wolfpack Mac or iPhone app/)
  assert.match(result.summary, /access change will not help/)
})

test('a follow-up on another review’s receipt is refused and points to the review that owns it', async (t) => {
  const { packs, team, member, center, chief, claim, work } = fixture(t)
  const review = async (text: string) => {
    center.tx(() => chiefMessage(center, chief.thread, randomUUID(), text))
    const lead = claim()
    const sent = await invoke(center, lead.agent, 'chief.staff', {
      action: 'dispatch',
      pack: team.id,
      member,
      request: text,
      criteria: 'Return the evidence.',
    })
    assert.equal(sent.outcome, 'ok', sent.summary)
    const { assignment, task } = sent.data as { assignment: string; task: string }
    center.finish(lead.task, 'completed')
    const row = team.one('select * from tasks where id=?', task)
    team.event(row.thread, task, member, 'text', { text: 'Checked.' })
    team.run("update tasks set state='completed' where id=?", task)
    syncChiefReceipts(packs)
    return { assignment, ...claim() }
  }
  const first = await review('Check the release page.')
  center.finish(first.task, 'completed')
  const second = await review('Check the download page.')
  assert.notEqual(first.assignment, second.assignment)
  const before = work()
  const follow = (assignment: string) =>
    invoke(center, second.agent, 'chief.staff', {
      action: 'follow_up',
      assignment,
      question: 'Which file did you check?',
    })
  const result = await follow(first.assignment)
  t.diagnostic(`${result.outcome}: ${result.summary}`)
  assert.equal(result.outcome, 'denied')
  assert.equal(result.data ?? null, null)
  assert.deepEqual(work(), before)
  assert.match(result.summary, /Follow up from the review that owns that receipt/)
  assert.match(result.summary, /access change or repeating this call will not help/)
  // The review's own receipt still works.
  const own = await follow(second.assignment)
  assert.equal(own.outcome, 'ok', own.summary)
  assert.equal(work().assignments, before.assignments + 1)
})
