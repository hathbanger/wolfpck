import { snapshotView } from './fixtures/snapshot-view.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { packInbox } from '../ui/pack-inbox-model.ts'

test('only actionable decisions and attributed updates enter the inbox; credential contents stay in the original form', () => {
  const event = (id: string, kind: string, body: object, task = id) => ({
    id,
    kind,
    body,
    task,
    thread: 'chat',
    at: 1,
  })
  const events = [
    event('question', 'card', { id: 'q' }),
    event('secret', 'card', { id: 's' }),
    event('old', 'card', { id: 'old-q' }),
    event('edit', 'approval', { id: 'edit-note' }),
    event('review', 'report', { id: 'report' }),
    event('private', 'text', { text: 'normal conversation' }),
    event('failure', 'text', { routine: 'Triage', text: 'Temporary outage' }),
    event('legacy', 'text', {
      routine: 'Triage',
      text: '39 newly flagged Sentry issues have no explicit reference in the 171 open PRs checked.',
    }),
    { ...event('hidden', 'text', { text: 'Hidden update' }), hidden: true },
    event('github', 'text', {
      text: '[#17](https://github.com/org/repo/pull/17) · changes requested',
    }),
  ]
  const states: Record<string, string> = {
    question: 'waiting_for_input',
    secret: 'waiting_for_input',
    old: 'cancelled',
    edit: 'waiting_for_approval',
    review: 'review_pending',
  }
  const data = {
    events,
    cards: [
      {
        id: 'q',
        kind: 'input',
        scope: { question: 'Which release?' },
        state: 'pending',
      },
      {
        id: 's',
        kind: 'secret',
        scope: { purpose: 'PRIVATE_PAYLOAD' },
        answer: { value: 'PRIVATE_PAYLOAD' },
        state: 'pending',
      },
      {
        id: 'old-q',
        kind: 'input',
        scope: { question: 'Cancelled?' },
        state: 'pending',
      },
    ],
    tasks: events.map((e) => ({
      id: e.task,
      owner: 'agent',
      state: states[e.id] ?? 'completed',
    })),
    reports: [{ id: 'report', status: 'proposed' }],
    operations: [
      {
        id: 'edit-note',
        kind: 'note.edit',
        state: 'pending',
        args: { name: 'Rollout notes', replacement: 'PRIVATE_PAYLOAD' },
      },
    ],
    inboxUpdates: [
      { id: 'legacy', source: 'sentry-pr-triage', reviewed: 1 },
      { id: 'failure', source: 'sentry-pr-triage' },
      { id: 'hidden', source: 'github.watch' },
      {
        id: 'github',
        number: 17,
        url: 'https://github.com/org/repo/pull/17',
        source: 'github.watch',
        title: 'Retry failed requests',
      },
    ],
    routineChat: {
      notices: {
        legacy: { outcome: 'attention' },
        failure: { outcome: 'failed', recoveredAt: 1 },
      },
    },
  }
  const inbox = packInbox(snapshotView(data))
  assert.deepEqual(
    inbox.map((i) => i.event),
    ['github', 'legacy', 'review', 'edit', 'secret', 'question'],
  )
  assert.equal(inbox[0].detail, 'changes requested')
  assert.equal(inbox[1].category, 'reviewed')
  assert.equal(inbox[1].title, '39 Sentry issues to review')
  assert.match(inbox[1].detail!, /171 open PRs/)
  assert.doesNotMatch(JSON.stringify(inbox), /PRIVATE_PAYLOAD|Cancelled\?/)
  data.cards[0].state = 'submitted'
  data.operations[0].state = 'approved'
  data.reports[0].status = 'accepted'
  assert.deepEqual(
    packInbox(snapshotView(data))
      .filter((i) => i.category === 'decision')
      .map((i) => i.event),
    ['secret'],
  )
})

test('decision choices display labels but retain exact answer, card version and canonical builder identity', () => {
  const card = { id: 'card', kind: 'input', version: 3, state: 'pending', scope: {
    assignmentQuestion: true, originThread: 'bolt-chat', question: 'Which rollout?', context: 'Repository A',
    answers: ['Use canary in Repository A', 'Wait for CI'], answerLabels: ['Canary', 'Wait'],
  } }
  const data = { cards: [card], operations: [], reports: [], tasks: [{ id: 'task', owner: 'session', state: 'waiting_for_input' }], events: [
    { id: 'old', thread: 'session-chat', author: 'session', task: 'task', kind: 'card', body: { id: 'card' }, at: 1 },
    { id: 'visible', thread: 'bolt-chat', author: 'bolt', task: 'task', kind: 'card', body: { id: 'card', routedBuildQuestion: true }, at: 2 },
  ] }
  const [item] = packInbox(snapshotView(data))
  assert.equal(packInbox(snapshotView(data)).length, 1)
  assert.equal(item.event, 'visible')
  assert.equal(item.member, 'bolt')
  assert.equal(item.detail, 'Repository A')
  assert.deepEqual(item.question, { id: 'card', version: 3, choices: [
    { label: 'Canary', answer: 'Use canary in Repository A' }, { label: 'Wait', answer: 'Wait for CI' },
  ] })
  card.scope.answers.push('third', 'fourth')
  assert.equal(packInbox(snapshotView(data))[0].question, undefined, 'Longer lists must stay accessible in chat')
  card.state = 'submitted'
  assert.deepEqual(packInbox(snapshotView(data)), [])
})
