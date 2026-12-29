import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { firstAnswer } from '../runtime/authority/providers.ts'
import { useSharingReader } from '../runtime/authority/sharing.ts'
import { Engine } from '../runtime/engine.ts'
import { Pack } from '../runtime/store.ts'
import { catalog } from '../runtime/toolkit/contracts.ts'
import { pausableTimeout } from '../runtime/toolkit/slots.ts'

const stalls = (signal: AbortSignal) =>
  new Promise<string>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
const open = () => new AbortController().signal

test('a provider that stalls leaves the next one its full time', async () => {
  const asked: string[] = []
  const answer = await firstAnswer(['slow', 'quick'], 40, open(), (name, signal) => {
    asked.push(name)
    assert.equal(signal.aborted, false)
    return name === 'slow' ? stalls(signal) : new Promise((resolve) => setTimeout(resolve, 20, 'read'))
  })
  assert.equal(answer, 'read')
  assert.deepEqual(asked, ['slow', 'quick'])
})

test('when every provider runs out of time there is no answer', async () => {
  await assert.rejects(
    firstAnswer(['slow', 'slower'], 20, open(), (_, signal) => stalls(signal)),
    { name: 'TimeoutError' },
  )
})

test('a cancelled check asks nobody else', async () => {
  const cancel = new AbortController()
  const asked: string[] = []
  const answer = firstAnswer(['slow', 'quick'], 5_000, cancel.signal, (name, signal) => {
    asked.push(name)
    return stalls(signal)
  })
  cancel.abort(Error('Stopped.'))
  await assert.rejects(answer, /Stopped/)
  assert.deepEqual(asked, ['slow'])
})

test('a call’s time limit leaves out the time a reading takes, and still ends a slow service', async () => {
  const clock = pausableTimeout(300)
  await sleep(50)
  clock.pause()
  await sleep(500)
  assert.equal(clock.signal.aborted, false)
  clock.resume()
  await sleep(100)
  assert.equal(clock.signal.aborted, false)
  await sleep(400)
  assert.equal(clock.signal.reason?.name, 'TimeoutError')
})

test('four handoffs outlast a stalled reading and leave room for a fifth agent’s work', async (t) => {
  const consult = catalog['team.consult']
  const limit = consult.timeoutMs
  consult.timeoutMs = 4_000
  t.after(() => (consult.timeoutMs = limit))
  const dir = mkdtempSync(join(tmpdir(), 'reading-time-'))
  const p = new Pack(dir, randomUUID(), 'Synthetic')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const binding = { provider: 'codex-account', model: 'fixture' } as const
  const leads = ['Alder', 'Birch', 'Cedar', 'Dogwood'].map((name) => p.agent(name, 'Lead', name[0]!, binding))
  const other = p.agent('Elm', 'Reader', 'E', binding)
  p.agent('Robin', 'Reviewer', 'R', binding)
  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  let reading = 0
  useSharingReader(p, async () => {
    reading++
    await answered
    return { decision: 'allowed', quote: '' }
  })
  const outcomes: string[] = []
  const engine = new Engine(
    new Set([p]),
    async () => {
      throw Error('Unexpected broker call')
    },
    undefined,
    {
      available: () => true,
      turn: (async (request: any) => {
        const id = randomUUID()
        request.opened(id)
        request.reserve()
        const lone = request.prompt.includes('What is in the toolkit?')
        const result = lone
          ? await request.toolkit.call('toolkit.list', {})
          : await request.toolkit.call('team.consult', {
              ...{ member: 'Robin', topic: 'review the release notes', focus: 'review', mode: 'assign' },
            })
        outcomes.push((lone ? 'other ' : 'handoff ') + result.outcome)
        return { id, text: 'Done.' }
      }) as never,
    },
  )
  for (const lead of leads) p.message(lead, 'Assign Robin to review the release notes.', true)
  const runs = leads.map(() => engine.run(p, p.claim()!, new AbortController()))
  for (let i = 0; i < 200 && reading < 4; i++) await sleep(20)
  assert.equal(reading, 4)
  const pastTheLimit = sleep(4_500)
  p.message(other, 'What is in the toolkit?', true)
  const fifth = engine.run(p, p.claim()!, new AbortController())
  await Promise.race([fifth, sleep(5_000)])
  const whileStalled = [...outcomes]
  await pastTheLimit
  answer()
  await Promise.all([...runs, fifth])
  assert.deepEqual(whileStalled, ['other ok'])
  assert.deepEqual(outcomes.slice(1), Array(4).fill('handoff ok'))
})
