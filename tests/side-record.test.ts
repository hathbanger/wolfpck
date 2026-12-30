import assert from 'node:assert/strict'
import test from 'node:test'
import type { Row } from '../ui/cards.tsx'
import { sideBlocks } from '../ui/side-record.ts'

const at = new Date(0).toISOString()
const call = (tool: string, outcome = 'ok', summary = 'For the agent') => ({ type: 'call', tool, outcome, summary, at })
const said = (from: string, text: string, more: Row = {}) => ({ type: 'text', from, text, at, ...more })
const shape = (entries: Row[]) =>
  sideBlocks(entries).map((block) =>
    'steps' in block ? block.steps.length : 'failure' in block ? block.failure : block.entry.text,
  )

test('work between two messages is one group, and what was meant for the agent stays out of sight', () => {
  const blocks = sideBlocks([
    said('owner', 'Go'),
    call('computer.run', 'ok', 'Command exited with code 0'),
    call('github.pr', 'stale', 'Nothing was changed. There are new messages you had not read.'),
    call('team.consult', 'denied', 'This wasn’t an access problem.'),
    { type: 'wait', for: [{ on: 'time', at }], missing: 'The checks', at },
    { type: 'task_continuation', from: 'system', text: 'The time you set has come.', at },
    { type: 'live_message', from: 'bolt', at },
    call('computer.run', 'failed', 'Command exited with code 1'),
    said('bolt', 'Checks finished on a pull request', { notice: true }),
    said('bolt', 'Done'),
  ])
  assert.equal(blocks.length, 3)
  const steps = 'steps' in blocks[1] ? blocks[1].steps : []
  assert.equal(steps.length, 7)
  assert.deepEqual(
    steps.flatMap(({ note }) => note ?? []),
    ['The checks', 'Command exited with code 1'],
  )
  assert.doesNotMatch(JSON.stringify(blocks), /Nothing was changed|access problem|The time you set/)
})

test('a failure stays in view until the agent got past it', () => {
  const setup = call('slack.post', 'setup_required', 'Connect Slack')
  assert.deepEqual(shape([call('computer.run'), setup]), [1, 'Slack post · needs setup'])
  assert.deepEqual(shape([setup, call('computer.run')]), ['Slack post · needs setup', 1])
  assert.deepEqual(shape([setup, call('slack.post')]), [2])
  const error = { type: 'error', from: 'system', text: 'The model stopped.', at }
  assert.deepEqual(shape([call('computer.run'), error]), [1, 'The model stopped.'])
  assert.deepEqual(shape([error, call('computer.run')]), [2])
  assert.deepEqual(shape([error, said('owner', 'Try again')]), ['The model stopped.', 'Try again'])
})

test('a stop whose text is for the agent says it plainly first', () => {
  const stop = { type: 'error', from: 'system', cause: 'unassigned', text: 'Blocked: Bolt (team.consult)', at }
  const [block] = sideBlocks([stop])
  assert.ok('failure' in block)
  assert.doesNotMatch(block.failure, /team\.consult/)
  assert.equal(block.details, stop.text)
})

test('a card and a note from Wolfpack are not steps', () => {
  const card = { type: 'card', from: 'bolt', text: 'Which one?', at, event: { kind: 'card', body: { id: 'c' } } }
  const note = { type: 'outcome', from: 'system', text: 'Your message is saved.', at }
  assert.deepEqual(shape([card, note]), ['Which one?', 'Your message is saved.'])
})

test('files are shown in the message they came with, and an exact reason stays under Details', () => {
  const upload = (captionEvent?: string) => ({
    type: 'upload',
    from: 'owner',
    at,
    event: { id: 'file', kind: 'upload', body: { files: [{ name: 'a.txt' }], captionEvent } },
  })
  const [together, ...rest] = sideBlocks([said('owner', 'Read this', { id: 'words' }), upload('words')])
  assert.equal(rest.length, 0)
  assert.equal('entry' in together && together.entry.files.id, 'file')
  assert.equal(sideBlocks([upload()]).length, 1)
  assert.equal(sideBlocks([upload('earlier')]).length, 1)
  const [stopped] = sideBlocks([
    { type: 'error', from: 'system', cause: 'unassigned', text: 'Nobody has it. Retry it.', detail: 'Blocked: x', at },
  ])
  assert.ok('failure' in stopped)
  assert.equal(stopped.failure, 'Nobody has it. Retry it.')
  assert.equal(stopped.details, 'Blocked: x')
})
