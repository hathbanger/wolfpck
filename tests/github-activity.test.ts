import assert from 'node:assert/strict'
import test from 'node:test'
import { activityTranscript } from '../runtime/github-activity.ts'

const thread = 'tally-chat', author = 'tally'
const issue = 'https://github.com/org/repo/issues/403'
const pr = 'https://github.com/org/repo/pull/42'
const update = (at: number, state: string, url = issue) => ({
  id: `update-${at}`, thread, author, at, kind: 'github_activity',
  body: { category: 'issue_queue', group: 'batch', text: state, changes: [{ url, state, detail: state }] },
})

test('GitHub activity stays at its first position; only consecutive repeats are ignored', () => {
  const reply = { id: 'reply', thread, author, at: 2, kind: 'text', body: { text: 'A real reply' } }
  const legacy = { ...reply, id: 'legacy', at: 8, body: { text: 'Issue queue: old update', issueQueueUpdate: true } }
  const events = [update(1, 'Waiting'), reply, update(3, 'Waiting'), update(4, 'Running'), update(5, 'Waiting'),
    update(6, 'Closed'), update(7, 'Running', 'https://github.com/org/repo/issues/407'), legacy]
  const [card, ...ordinary] = activityTranscript(events, {}, [])
  assert.equal(card.id, 'update-1')
  assert.deepEqual(ordinary, [reply, legacy])
  assert.deepEqual(card.body.rows.map((r: any) => [r.label, r.state]), [['#403', 'Closed'], ['#407', 'Running']])
  assert.deepEqual(card.body.history.map((r: any) => [r.at, r.state]),
    [[1, 'Waiting'], [4, 'Running'], [5, 'Waiting'], [6, 'Closed'], [7, 'Running']])
  assert.equal(card.body.rows[0].url, issue)
})

test('managed descriptions use only the authorized chat view and do not replace the direct receipt', () => {
  const receipt = { id: 'receipt', thread, author, at: 1, kind: 'text', body: { text: 'Merge when ready is on.' } }
  const threads = [{ id: thread, owner: author }]
  const merges = { [thread]: [{ url: pr, number: 42, state: 'merged', monitoring: 'Complete', base: 'main', checked: 5,
    descriptions: [{ id: 1, text: 'Waiting for checks', at: 2 }, { id: 2, text: 'Merged', at: 4 }] }] }
  const [ack, card] = activityTranscript([receipt], merges, threads)
  assert.equal(ack, receipt)
  assert.equal(card.id, 'github-merge-1')
  assert.equal(card.kind, 'github_activity')
  assert.deepEqual(card.body.rows.map((r: any) => [r.url, r.state, r.at]), [[pr, 'Merged', 4]])
  assert.equal(card.body.history[0].detail, 'Waiting for checks')
  assert.deepEqual(activityTranscript([receipt], {}, threads), [receipt])
})

test('older issue queue receipts join the same activity without consuming ordinary messages', () => {
  const original = { id: 'legacy', thread, author, at: 1, task: 'batch', kind: 'text', body: {
    issueQueueUpdate: true, text: `Issue queue: [#403](${issue}) waiting · [#407](https://github.com/org/repo/issues/407) held · 2 more in View queue.`,
  } }
  const question = { ...original, id: 'question', author: 'owner', at: 2 }
  const [card, ...ordinary] = activityTranscript([original, question, update(3,'Closed')], {}, [])
  assert.equal(card.id,original.id)
  assert.equal(card.kind,'github_activity')
  assert.deepEqual(ordinary,[question])
  assert.deepEqual(card.body.rows.map((row: any) => [row.label,row.state]), [['#403','Closed'],['#407','Held']])
  assert.equal(card.body.history[1].detail,'2 more in View queue.')
  assert.equal(original.kind,'text')
})
