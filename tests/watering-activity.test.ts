import test from 'node:test'
import assert from 'node:assert/strict'
import { wateringActivity } from '../ui/watering-activity.ts'
import { foldHandoffs } from '../ui/app/foldHandoffs.ts'

test('a personal chat groups private Watering Hole assignments, keeping decisions and unmarked speech in chat', () => {
  const operator = { lane: 'operator', operator: 'Review desk' }
  const event = (id: string, task: string, kind = 'text', body: Record<string, unknown> = operator) => ({
    id,
    task,
    kind,
    body,
  })
  const rows = [
    event('first', 'a', 'text', { ...operator, wateringHole: true }),
    event('reply', 'a'),
    event('card', 'a', 'card'),
    event('other', 'b'),
    event('followUp', 'a', 'text', { wateringHole: 1, operator: 'Review desk' }),
    event('personal', 'a', 'text', { text: 'I have a question' }),
    event('approval', 'a', 'approval'),
    event('stream', 'a', 'live_message', {}),
    event('pending', 'b', 'live_message', {}),
    event('unrelated', 'c'),
  ]
  const jobs = new Map([
    ['a', { title: 'Check a release', state: 'completed' }],
    ['b', { title: 'Check a note', state: 'waiting_for_user', wateringHole: 1 }],
  ])
  const updates = new Map(
    ['stream', 'pending'].map((id, i) => [id, { key: 'task/' + (i ? 'b' : 'a'), label: 'Review desk' }]),
  )
  const activity = wateringActivity(rows, jobs, updates)
  assert.equal(activity.groups.size, 2)
  assert.deepEqual([...activity.byEvent.keys()], ['first', 'reply', 'other', 'followUp', 'stream'])
  assert.deepEqual(
    activity.groups.get('watering/a')?.entries.map((x) => rows[x.index].id),
    ['first', 'reply', 'followUp', 'stream'],
  )
  assert.equal(activity.groups.get('watering/b')?.title, 'Check a note')
  assert.equal(wateringActivity(rows, jobs).groups.size, 0)
})
test('consecutive Page receipts keep each destination and break at a personal message or a different receipt', () => {
  const receipt = (id: string, kind = 'page') => ({
    id,
    kind: 'orchestration_receipt',
    body: { id, kind, target: { kind: 'external', id } },
  })
  const rows = [
    receipt('p1'),
    receipt('p2'),
    { id: 'dm', kind: 'text', body: {} },
    receipt('p3'),
    receipt('m1', 'merge'),
    receipt('m2', 'merge'),
  ]
  const fold = (ownerChat: boolean) =>
    foldHandoffs({
      shell: {},
      talk: {
        tasks: [],
        consultations: [],
        liveMessages: new Map(),
        liveWork: new Map(),
        visibleEvents: new Map(),
        operatorTasks: new Map(),
        conversationTurns: new Map(),
      },
      work: {},
      lineup: { ownerChat, timeline: rows },
    } as unknown as Parameters<typeof foldHandoffs>[0])
  const { chatTimeline, receiptGroups } = fold(true)
  assert.deepEqual(
    chatTimeline.map((r) => r.id),
    ['p1', 'dm', 'p3', 'm1'],
  )
  assert.deepEqual(
    receiptGroups.get('p1')?.map((r) => r.target?.id),
    ['p1', 'p2'],
  )
  assert.deepEqual(
    receiptGroups.get('m1')?.map((r) => r.target?.id),
    ['m1', 'm2'],
  )
  assert(!fold(false).receiptGroups.has('p1'))
})
