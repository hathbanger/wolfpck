import assert from 'node:assert/strict'
import test from 'node:test'
import {
  needsAttention,
  openSides,
  questPhase,
  sideElapsed,
  sideLabel,
  sideWait,
  stripLines,
} from '../ui/side-lines.ts'

const sides = ['sleeping', 'working', 'stuck', 'needs you', 'working'].map((state, id) => ({ id, state }))

test('the strip shows the ones that need somebody first, three at most', () => {
  const open = openSides([...sides, { id: 9, state: 'returned', ended: 'now' }])
  assert.deepEqual(
    open.map(({ id }) => id),
    [3, 2, 1, 4, 0],
  )
  const { lines, shown, more } = stripLines(open)
  assert.deepEqual([lines, shown.length, more], [3, 3, 2])
  assert.deepEqual(stripLines([]), { lines: 0, shown: [], more: 0 })
})

test('the strip keeps its height while somebody types', () => {
  assert.deepEqual([stripLines(sides, 0).lines, stripLines(sides, 0).more], [0, 0])
  assert.deepEqual([stripLines(sides, 1).lines, stripLines(sides, 1).more], [1, 4])
  assert.deepEqual([stripLines([], 2).lines, stripLines([], 2).more], [2, 0])
})

test('a line says what it waits for, never what the session wrote to itself', () => {
  const pull = (changes: string[], number?: number) => ({ on: 'pull_request', changes, number })
  const line = (...waits: object[]) =>
    sideWait({ state: 'sleeping', waits, note: 'Head 0a1b2c', missing: 'Head 0a1b2c' })
  assert.equal(line(pull(['checks', 'review', 'head', 'merged'], 15508)), 'waiting for checks and reviews on #15508')
  assert.equal(line(pull(['head', 'merged'], 7), { on: 'job' }), 'waiting for a change on #7 or a teammate')
  const at = new Date()
  at.setHours(15, 40)
  assert.match(line({ on: 'time', at: at.toISOString() }), /^waiting until \S*3?:?\S*40/)
  assert.match(
    line(pull(['comment'], 7), { on: 'time', at: at.toISOString() }),
    /^waiting for comments on #7, or until /,
  )
  assert.equal(line(), 'waiting for a message')
  assert.equal(
    sideWait({ state: 'needs you', question: '**Which** [one](https://example.com)?', lastSaid: 'Thinking' }),
    'Which one?',
  )
  assert.equal(sideWait({ state: 'needs you', lastSaid: 'Which one?' }), 'Which one?')
  assert.equal(sideWait({ state: 'working', note: 'The review' }), '')
})

test('a stuck line offers a message only when that starts it again', () => {
  const recovering = { state: 'stuck', restart: 'help', note: 'internal record' }
  assert.equal(sideLabel(recovering), 'Getting help')
  assert.equal(sideWait(recovering), 'Checking in the main chat')
  assert.equal(needsAttention(recovering), false)
  assert.equal(needsAttention({ state: 'needs you' }), true)
  const stuck = (more: object) => sideWait({ state: 'stuck', note: 'Head 0a1b2c', ...more })
  assert.equal(stuck({ restart: 'message' }), 'Send a message to start it again')
  assert.equal(
    stuck({ restart: 'job-paused', heldBy: 'The release' }),
    'On hold while “The release” is paused in the main chat',
  )
  for (const restart of ['pack-paused', 'unconfirmed', 'allowance', 'over'])
    assert.doesNotMatch(stuck({ restart }), /message|0a1b2c|^$/)
})

test('an ended session says whether its goal was met, and only a proven one', () => {
  const label = (state: string, met?: boolean) => sideLabel({ state, met })
  assert.equal(label('returned', true), 'Done')
  assert.equal(label('returned', false), 'Ended before it was done')
  assert.equal(label('stopped', false), 'Ended before it was done')
  assert.equal(label('returned'), 'Ended')
  assert.equal(label('sleeping'), 'Asleep')
})

test('panel elapsed time advances only while the quest is open', () => {
  const started = '2026-01-01T10:00:00.000Z'
  const ended = '2026-01-01T11:05:00.000Z'
  const now = Date.parse('2026-01-02T12:06:00.000Z')
  assert.deepEqual(sideElapsed({ started }, now), { minutes: 1566, label: '1d 2h 6m' })
  assert.deepEqual(sideElapsed({ started, ended }, now), { minutes: 65, label: '1h 5m' })
  assert.deepEqual(sideElapsed({ started }, Date.parse(started) + 10_000), { minutes: 0, label: '<1m' })
  assert.equal(sideElapsed({ started: 'invalid' }, now), null)
})

test('waiting on a teammate shows who, how long and what is happening', () => {
  const side = { state: 'waiting', waitingOn: [{ name: 'Porter', state: 'queued', at: 100 }] }
  assert.equal(sideLabel(side, 100 + 143 * 60000), 'Waiting on Porter · 2h 23m')
  assert.equal(sideWait(side), 'Question queued')
})

test('quest status and result events stay distinct from other record notices', () => {
  const event = (body: object, author = 'system') => ({ kind: 'outcome', author, body: { side: 'quest', ...body } })
  assert.equal(questPhase(event({ questPhase: 'start' })), 'start')
  assert.equal(questPhase(event({ questPhase: 'end', sideReturn: 'answer' })), 'end')
  assert.equal(questPhase(event({ text: 'Started a side quest: Weather' })), 'start')
  assert.equal(questPhase(event({ text: 'Ended before it was done: Weather' })), 'end')
  assert.equal(questPhase(event({ text: 'Started an idea: Weather' })), undefined)
  assert.equal(questPhase(event({ text: 'Carried on by itself: Weather' })), undefined)
  assert.equal(questPhase(event({ questPhase: 'end' }, 'owner')), undefined)
})
