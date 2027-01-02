import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import './fixtures/renderer.ts'
import test from 'node:test'
import { operatorLanes, operatorWork } from '../ui/operator-lane.ts'
import { followUpTask, latestFollowUps } from '../ui/work-follow-ups.ts'

const owner = (id: string, task: string | null, body: Record<string, unknown> = {}) =>
  ({ id, author: 'owner', kind: 'text', task, body: { text: id, ...body } })

test('a queued DM update gets one indicator, with a fallback outside the live row window', async () => {
  const { chatStatus } = await import('../ui/app/chatStatus.tsx')
  const job = { id: 'my', origin: 'ask', state: 'queued', revision: 2, appliedRevision: 1 }
  const status = (source: string) => chatStatus({
    shell: {},
    talk: {
      tasks: [], events: [], conversationTurns: new Map(), liveWork: new Map([['my', job]]),
      liveMessages: new Map([['slot', { source }]]),
    },
    work: { serialIssues: [] },
    lineup: { ownerChat: true },
    folding: { chatTimeline: [owner('ask', 'my'), { id: 'slot', kind: 'live_message' }, owner('edit', null, { steeredTask: 'my' })] },
    lanes: { dockedWork: [], dockedTask: () => false },
  } as unknown as Parameters<typeof chatStatus>[0]).followUps
  assert.equal(status('task/my').size, 0)
  assert.equal(status('task/different').get('edit'), job)
})

test('a follow-up added to open work gets the task’s status beside it, on the latest follow-up only', () => {
  const events = [
    owner('ask', 'w1'),
    { id: 'live', author: 'dibs', kind: 'live_message', task: 'w1', body: {} },
    { id: 'reply', author: 'dibs', kind: 'text', task: 'w1', body: { text: 'Working on it' } },
    owner('first-follow-up', 'w1'),
    owner('steered', null, { steeredTask: 'w1' }),
    owner('chat', null),
    owner('other-ask', 'w2'),
    owner('other-follow-up', 'w2'),
    owner('done-follow-up', 'w3'),
  ]
  const work = [
    { id: 'w1', origin: 'ask', state: 'queued' },
    { id: 'w2', origin: 'other-ask', state: 'running' },
    { id: 'w3', origin: 'done-ask', state: 'completed' },
  ]
  assert.equal(followUpTask(events[4]), 'w1')
  assert.equal(followUpTask(events[2]), undefined)
  const rows = latestFollowUps(events, work, task => task.id === 'w2')
  assert.deepEqual([...rows].map(([event, task]) => [event, task.id]), [['steered', 'w1']])
  const all = latestFollowUps(events, work, () => false)
  assert.deepEqual([...all.keys()], ['steered', 'other-follow-up'])
  assert.equal(latestFollowUps([owner('early', 'w1'), ...events.slice(0, 2)], work, () => false).size, 0)
})

test('an operator-started task’s status row folds into the operator lane', () => {
  const op = { lane: 'operator', operator: 'Claude Code' }
  const events = [
    owner('owner-ask', 'w0'),
    owner('op-ask', 'w1', op),
    { id: 'op-live', kind: 'live_message', body: {} },
    { id: 'op-receipt', author: 'dibs', kind: 'text', body: { text: 'Started.', ...op } },
    { id: 'owner-live', kind: 'live_message', body: {} },
  ]
  const byId = new Map(events.map(event => [event.id, event]))
  const lanes = operatorWork([{ id: 'w0', origin: 'owner-ask' }, { id: 'w1', origin: 'op-ask' }], byId)
  assert.deepEqual([...lanes], [['w1', 'Claude Code']])
  const runs = operatorLanes(events, new Map([['op-live', lanes.get('w1')!]]))
  assert.deepEqual(runs.get('op-live'), { head: 'op-ask', label: 'Claude Code', ids: ['op-ask', 'op-live', 'op-receipt'] })
  assert.equal(runs.get('owner-live'), undefined)
  assert.equal(runs.get('owner-ask'), undefined)
})

test('only personal work docks in a DM, and operator turns never take the personal reply indicator', async () => {
  const { useOperatorLanes } = await import('../ui/app/operatorLanes.tsx')
  const { chatStatus } = await import('../ui/app/chatStatus.tsx')
  const { foldHandoffs } = await import('../ui/app/foldHandoffs.ts')
  const jobs = [
    { id: 'my', origin: 'ask', state: 'running' },
    { id: 'op', origin: 'check', state: 'running' },
    { id: 'bg', origin: 'brief', state: 'running', assignmentKind: 'chief' },
  ]
  const events = [
    owner('ask', 'my'),
    owner('check', 'op', { lane: 'operator', operator: 'Desk' }),
    { id: 'brief', author: 'system', kind: 'text', task: 'bg', body: {} },
    ...jobs.map((job) => ({ id: job.id, kind: 'live_message', body: {} })),
  ]
  const visibleEvents = new Map(events.map((e) => [e.id, e]))
  const talk = {
    visibleEvents,
    events,
    tasks: [],
    consultations: [],
    conversationTurns: new Map([['check', { id: 'check', state: 'running' }]]),
    conversationWork: new Map(jobs.map((job) => [job.origin, job])),
    liveWork: new Map(jobs.map((job) => [job.id, job])),
    liveMessages: new Map(jobs.map((job) => [job.id, { source: 'task/' + job.id }])),
    operatorTasks: operatorWork(jobs, visibleEvents),
  }
  const input = {
    shell: {},
    talk,
    work: { serialIssues: [] },
    view: {},
    lineup: { timeline: events, ownerChat: true },
  } as unknown as Parameters<typeof foldHandoffs>[0] & Parameters<typeof useOperatorLanes>[0]
  const folding = foldHandoffs(input)
  const lanes = useOperatorLanes({ ...input, folding })
  assert.deepEqual(
    lanes.dockedWork.map((entry) => entry.task.id),
    ['my'],
  )
  assert.equal(lanes.operatorRuns.get('op')?.label, 'Desk')
  assert.equal(lanes.watering.byEvent.get('bg'), 'assignment/bg')
  const progress = chatStatus({ ...input, folding, lanes })
  assert.equal(progress.directWork?.task.id, 'my')
  assert.equal(progress.pendingReply, undefined)
})

test('a delegated Page stays with its assignment between personal Pages, even with no brief in view', async () => {
  const { chatTimelineEntries } = await import('../ui/app/chatTimeline.ts')
  const { foldHandoffs } = await import('../ui/app/foldHandoffs.ts')
  const { useOperatorLanes } = await import('../ui/app/operatorLanes.tsx')
  const jobs = [
    { id: 'bg', origin: 'brief', assignmentKind: 'chief' },
    { id: 'wh', origin: 'wh-brief', wateringHole: true },
    { id: 'dm', origin: 'ask' },
  ]
  const receipts = ['ask', 'brief', 'brief', 'wh-brief', 'other', 'ask'].map((sourceEvent, at) => ({
    id: 'page/' + at, at, sourceEvent, kind: 'page',
  }))
  const input = {
    shell: { thread: 'thread', ch: {}, data: { orchestration: { thread: { receipts } } } },
    talk: {
      events: [], tasks: [], consultations: [], visibleEvents: new Map(), operatorTasks: new Map(),
      liveMessages: new Map(), liveWork: new Map(jobs.map((job) => [job.id, job])),
      conversationWork: new Map(jobs.map((job) => [job.origin, job])),
    },
    work: { serialIssues: [], rounds: new Map() },
    view: {},
  } as unknown as Parameters<typeof chatTimelineEntries>[0] & Parameters<typeof useOperatorLanes>[0]
  const lineup = chatTimelineEntries(input)
  const folding = foldHandoffs({ ...input, lineup })
  const { watering } = useOperatorLanes({ ...input, lineup, folding })
  assert.equal(watering.byEvent.get('page/1'), 'assignment/bg')
  assert.equal(watering.byEvent.get('page/3'), 'watering/wh')
  assert.deepEqual(folding.receiptGroups.get('page/1')?.map((r) => r.id), ['page/1', 'page/2'])
  assert.deepEqual(folding.receiptGroups.get('page/4')?.map((r) => r.id), ['page/4', 'page/5'])
  assert.deepEqual(folding.chatTimeline.filter((e) => !watering.byEvent.has(e.id)).map((e) => e.id), ['page/0', 'page/4'])
})

test('checkpoints stay inline when a batch or a question replaces Work details', async () => {
  const { chatTimelineEntries } = await import('../ui/app/chatTimeline.ts')
  const lineup = (batch: boolean, pendingInput?: string) => chatTimelineEntries({
    shell: { thread: 'thread', ch: {} },
    talk: {
      events: [
        { id: 'slot', kind: 'live_message', body: {}, at: 1 },
        { id: 'checkpoint', task: 'job', author: 'system', kind: 'status', at: 2,
          body: { inputBudgetCheckpoint: { input: 1521000, budget: 1500000 } } },
      ],
      tuckedErrors: new Set(),
      liveMessages: new Map([['slot', { id: 'slot', source: 'task/job' }]]),
      liveWork: new Map([['job', { id: 'job', pendingInput }]]),
    },
    work: { serialIssues: batch ? [{batch: 'job'}] : [], rounds: new Map(), isBatchNarration: () => false },
  } as unknown as Parameters<typeof chatTimelineEntries>[0]).timeline
  const normal = lineup(false)
  assert.equal(normal.length, 1)
  assert.match(normal[0].checkpointText, /1521K/)
  for (const entries of [lineup(true), lineup(false, 'question')]) {
    assert.deepEqual(entries.map((e) => e.id), ['slot', 'checkpoint'])
    assert.match(entries[1].body.text, /1521K/)
  }
})

test('the latest owner follow-up renders its pending status and saved edit', async () => {
  const { entryFrame } = await import('../ui/app/entryFrame.tsx')
  const e = { ...owner('steer', 'my'), at: Date.now() }
  const render = (show: boolean) =>
    renderToStaticMarkup(
      entryFrame({
        e,
        slot: e,
        content: 'Please include the test result.',
        batchItems: [],
        shell: { member: () => undefined },
        view: {},
        navigation: {},
        actions: {},
        talk: { conversationTurns: new Map() },
        work: {},
        folding: {},
        agentApps: {},
        forwarding: { messageActions: { props: () => ({}), reaction: () => null } },
        paging: { previousTimeline: { current: { ids: new Set() } } },
        progress: {},
        followUp: show ? { state: 'queued', revision: 2, appliedRevision: 1 } : undefined,
      } as unknown as Parameters<typeof entryFrame>[0]),
    )
  const html = render(true)
  assert.ok(html.includes('Queued') && html.includes('Update saved'))
  assert.ok(!render(false).includes('Update saved'))
})
