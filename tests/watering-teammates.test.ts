import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { operatorRoom } from '../runtime/page-interactions.ts'
import { tickFollowUps } from '../runtime/watering-followups.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { roomJobNote } from '../runtime/watering-work.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { tempPack } from './fixtures/pack.ts'

function fixture(t: TestContext) {
  const { p, threads } = tempPack(t, { agents: ['Ash', 'Brook'] })
  const device = uuid()
  const owner = (name: 'Ash' | 'Brook') => p.one('select owner from threads where id=?', threads[name]).owner as string
  setPackAlpha(p, owner('Ash'))
  const ctl = (operation: object) => wateringHoleCommand(p, operation, device) as Record<string, any>
  const { page } = ctl({ action: 'open' })
  const send = (text: string, options: object = {}) =>
    ctl({ action: 'send', key: uuid(), as: 'Helper', text, ...options })
  const claim = () => p.tx(() => p.claim())!
  const reply = (running: Row, text: string) => {
    p.event(running.thread, running.id, running.owner, 'text', { text })
    p.tx(() => p.finish(running, 'completed'))
  }
  const say = async () =>
    (
      await operatorRoom(
        p,
        page,
        owner('Ash'),
        device,
        { action: 'say', as: 'Helper', key: uuid(), text: 'Shall we fix the legend?' },
        async () => 'Yes.',
      )
    ).messages.at(-1)!.request as string
  return { p, threads, owner, ctl, send, claim, reply, say, page }
}

test('work sent to a teammate runs in their chat, and follow-ups stay with them', (t) => {
  const f = fixture(t)
  const sent = f.send('Check the legend.', { to: 'brook' })
  assert.equal(sent.agent, 'Brook')
  assert.equal(sent.thread, f.threads.Brook)
  const lead = f.claim()
  assert.deepEqual([lead.id, lead.owner, lead.thread], [sent.task, f.owner('Brook'), f.threads.Brook])
  f.reply(lead, 'The legend is right.')
  const seen = f.ctl({ action: 'read', task: sent.task })
  assert.deepEqual([seen.agent, seen.reply], ['Brook', 'The legend is right.'])

  const more = f.send('Check its colours too.', { task: sent.task })
  assert.deepEqual([more.agent, more.thread], ['Brook', f.threads.Brook])
  tickFollowUps(f.p)
  assert.equal(f.claim().owner, f.owner('Brook'))
  assert.throws(() => f.send('Move it.', { task: sent.task, to: 'Ash' }), /already doing the work/)
  assert.throws(() => f.send('Anyone?', { to: 'Cedar' }), /Ash, Brook/)
})

test('a receipt says how much the agent must finish first', (t) => {
  const f = fixture(t)
  assert.equal(f.send('First job.').ahead, undefined)
  f.claim()
  const second = f.send('Second job.')
  assert.equal(second.ahead, 1)
  assert.equal(f.send('Third job.').ahead, 2)
  assert.equal(f.send('Elsewhere.', { to: 'Brook' }).ahead, undefined)
  assert.equal(f.ctl({ action: 'read', task: second.task }).ahead, 1)
})

test('a request ID cannot be reused to move work to someone else', (t) => {
  const f = fixture(t)
  const key = uuid()
  const first = f.send('Check the legend.', { key, to: 'Brook' })
  assert.equal(f.send('Check the legend.', { key, to: 'Brook' }).task, first.task)
  assert.throws(() => f.send('Check the legend.', { key }), /Request changed/)
})

test('room agents see a result only after it is shared', async (t) => {
  const f = fixture(t)
  const post = await f.say()
  const { task } = f.ctl({ action: 'start', key: uuid(), post, as: 'Helper', text: 'Fix the legend.', to: 'Brook' })
  assert.throws(() => f.ctl({ action: 'share', task }), /no finished result/)
  f.reply(f.claim(), 'The legend is fixed.')
  assert.doesNotMatch(roomJobNote(f.p, f.page)(post), /legend is fixed/)
  assert.equal(f.ctl({ action: 'share', task }).shared, true)
  assert.match(roomJobNote(f.p, f.page)(post), /legend is fixed/)
  assert.throws(() => f.ctl({ action: 'share', task: uuid() }), /no finished result/)
})

test('room work gets the same allowance as work asked for in chat', async (t) => {
  const f = fixture(t)
  const post = await f.say()
  const limit = (task: string) =>
    f.p.one('select r.request_limit n from roots r join tasks t on t.root=r.id where t.id=?', task).n
  f.p.message(f.threads.Ash, 'Fix the legend.')
  const chat = f.p.one("select id from tasks where input='Fix the legend.' and thread=?", f.threads.Ash).id
  assert.equal(limit(f.send('Fix the axis.').task), limit(chat))
  const started = f.ctl({ action: 'start', key: uuid(), post, as: 'Helper', text: 'Fix the title.', to: 'Brook' })
  assert.equal(limit(started.task), limit(chat))
})
