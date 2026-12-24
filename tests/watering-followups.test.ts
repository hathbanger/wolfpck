import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { saveOwnerReportPage } from '../runtime/owner-report-page.ts'
import { limits } from '../runtime/store.ts'
import { tickFollowUps } from '../runtime/watering-followups.ts'
import { assignmentOutcome } from '../server/pack-cli.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { tempPack } from './fixtures/pack.ts'

function fixture(t: TestContext) {
  const f = tempPack(t, { agents: ['Ash', 'Brook'] })
  const device = uuid()
  const ctl = (operation: object, from = device) => wateringHoleCommand(f.p, operation, from) as Record<string, any>
  setPackAlpha(f.p, f.p.one('select owner from threads where id=?', f.threads.Ash).owner)
  ctl({ action: 'open' })
  const send = (text: string, options: object = {}, from = device) =>
    ctl({ action: 'send', key: uuid(), as: 'Helper', text, ...options }, from)
  const { task } = send('Fix the chart labels.')
  const claim = () => f.p.tx(() => f.p.claim())
  const lead = claim()!
  assert.equal(lead.id, task)
  const read = () => ctl({ action: 'read', task }) as any
  const reply = (running: Row, text: string) => {
    f.p.event(running.thread, running.id, running.owner, 'text', { text })
    f.p.tx(() => f.p.finish(running, 'completed'))
  }
  const teammate = () => {
    const brook = f.p.one('select owner from threads where id=?', f.threads.Brook).owner
    const id = f.p.task(lead.root, brook, f.threads.Brook, 'Check the legend.', 'running', task)
    return f.p.one('select * from tasks where id=?', id)
  }
  return {
    ...f,
    get p() {
      return f.p
    },
    ctl,
    send,
    task: task as string,
    lead,
    claim,
    read,
    reply,
    teammate,
    tick: () => tickFollowUps(f.p),
  }
}

test('a follow-up lets the current turn finish, then arrives with the others that waited', (t) => {
  const f = fixture(t)
  const first = f.send('Check the axis too.', { task: f.task }),
    second = f.send('And the title.', { task: f.task })
  assert.equal(first.waiting, true)
  f.p.guard(f.lead)
  f.tick()
  assert.deepEqual(
    f.read().followUps.map((item: Row) => item.state),
    ['waiting', 'waiting'],
  )
  assert.equal(assignmentOutcome(f.read(), first.request), undefined)
  f.reply(f.lead, 'The labels are fixed.')
  assert.equal(f.p.rows("select 1 from conversation_work_events where kind='late_result'").length, 0)
  f.tick()
  const next = f.claim()!
  assert.equal(next.id, f.task)
  assert.ok(next.input.indexOf('Check the axis too.') < next.input.indexOf('And the title.'))
  assert.ok(next.input.includes('And the title.'))
  assert.equal(assignmentOutcome(f.read(), second.request), undefined)
  f.reply(next, 'The axis and title are fixed.')
  assert.equal(f.read().reply, 'The axis and title are fixed.')
  assert.deepEqual(assignmentOutcome(f.read(), second.request), { code: 0 })
})

test('a teammate keeps working when a follow-up arrives after the lead has replied', (t) => {
  const f = fixture(t)
  const brook = f.teammate()
  f.reply(f.lead, 'Brook is checking it.')
  assert.equal(assignmentOutcome(f.read()), undefined)
  f.send('Any news?', { task: f.task })
  f.tick()
  f.p.guard(brook)
  assert.equal(f.claim(), undefined)
  f.reply(brook, 'The legend is right.')
  f.tick()
  assert.equal(f.claim()!.id, f.task)
})

test('now delivers everything waiting and interrupts, once per request', (t) => {
  const f = fixture(t)
  const key = uuid()
  f.send('Check the axis too.', { task: f.task })
  const held = f.send('Stop. Do not change the chart.', { task: f.task, key })
  assert.equal(held.waiting, true)
  const sent = f.send('Stop. Do not change the chart.', { task: f.task, key, now: true })
  assert.equal(sent.waiting, undefined)
  assert.throws(() => f.p.guard(f.lead), /instructions changed/)
  assert.deepEqual(f.send('Stop. Do not change the chart.', { task: f.task, key }), sent)
  assert.throws(() => f.send('Something else.', { task: f.task, key }), /Request changed/)
  assert.equal(f.p.one('select count(*) n from conversation_instructions where task=?', f.task).n, 2)
  assert.equal(f.read().followUps, undefined)
})

test('waiting follow-ups survive a restart, and a cancelled assignment reports them undelivered', (t) => {
  const f = fixture(t)
  const { request } = f.send('Check the axis too.', { task: f.task })
  f.reopen()
  assert.equal(f.read().followUps[0].state, 'waiting')
  f.p.cancel(f.lead.root)
  f.p.run("update tasks set state='cancelled' where id=?", f.task)
  f.tick()
  assert.deepEqual(assignmentOutcome(f.read(), request)?.code, 6)
  assert.equal(f.claim(), undefined)
})

test('only the device that sent an assignment can follow it up', (t) => {
  const f = fixture(t)
  assert.throws(() => f.send('Merge it.', { task: f.task }, uuid()), /original assignment/)
  assert.equal(f.p.rows('select 1 from watering_followups').length, 0)
})

test('a follow-up gives a job that used up its allowance a fresh one', (t) => {
  const f = fixture(t)
  f.reply(f.lead, 'Stopped at the limit.')
  f.p.run('update roots set request_limit=24,requests=24,ms=? where id=?', limits.computeMs + 5000, f.lead.root)
  f.send('Finish the last part.', { task: f.task })
  const next = f.claim()!
  assert.equal(next.id, f.task)
  const root = f.p.one('select request_limit,budget_windows,ms from roots where id=?', f.lead.root)
  assert.equal(root.request_limit, null)
  assert.equal(root.budget_windows * limits.computeMs - root.ms, limits.computeMs)
})

test('a result saved to a private Page is returned in full to whoever sent the job, and to nobody else', (t) => {
  const f = fixture(t)
  const segment = uuid(),
    source = f.p.one("select id from events where task=? and author='owner' order by rowid limit 1", f.task).id
  f.p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", segment, f.lead.thread, f.task)
  const lead = { id: f.lead.id, root: f.lead.root, thread: f.lead.thread, owner: f.lead.owner }
  const page = saveOwnerReportPage(f.p, lead, segment, source, 'Do not merge. Line 32 is wrong.')!
  f.p.event(f.lead.thread, f.task, f.lead.owner, 'text', {
    text: `[Open the full result](#owner-page/${page})`,
    ownerPage: page,
  })
  f.p.tx(() => f.p.finish(f.lead, 'completed'))
  assert.equal(f.read().reply, 'Do not merge. Line 32 is wrong.')
  assert.equal(f.read().resultPage, page)
  assert.deepEqual(assignmentOutcome(f.read()), { code: 0 })
  assert.throws(() => f.ctl({ action: 'read', task: f.task }, uuid()), /unavailable/)
})
