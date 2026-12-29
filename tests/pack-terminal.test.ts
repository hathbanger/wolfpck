import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { stripTerminalSequences, type Terminal } from '@earendil-works/pi-tui'
import type { Remembered } from '../server/tui/client.ts'
import { openTerminal } from '../server/tui/app.ts'
import { conversations, find, lines, parseInput, waiting } from '../server/tui/model.ts'
import { safe } from '../server/tui/theme.ts'

const [packId, nova, iris, novaChat, irisChat, groupChat] = Array.from({ length: 6 }, () => randomUUID())
const binding = JSON.stringify({ provider: 'ollama', model: 'maker/fixture', effort: 'high' })

function snapshot() {
  return {
    rev: 1,
    pack: { id: packId, name: 'Demo', paused: 0 },
    sidebarOrder: [iris],
    resident: undefined as undefined | { member: string },
    agents: [
      { id: nova, name: 'Nova', role: 'Lead', binding, color: '#ff8800' },
      { id: iris, name: 'Iris', role: 'Reviewer', binding, color: null },
    ],
    threads: [
      { id: novaChat, owner: nova, peer: null, surface: null },
      { id: irisChat, owner: iris, peer: null, surface: null },
      { id: groupChat, owner: nova, peer: null, surface: null },
    ],
    groups: [{ id: groupChat, members: JSON.stringify([nova, iris]), title: '' }],
    tasks: [] as Record<string, unknown>[],
    cards: [] as Record<string, unknown>[],
    operations: [] as Record<string, unknown>[],
    conversationWork: [] as Record<string, unknown>[],
    conversationTurns: [] as Record<string, unknown>[],
  }
}
const view = (value: ReturnType<typeof snapshot>) => value as unknown as Parameters<typeof conversations>[0]
const event = (author: string, text: string, extra = {}) => ({
  id: randomUUID(),
  thread: novaChat,
  task: null,
  author,
  kind: 'text',
  body: { text },
  at: Date.now(),
  ...extra,
})

class Screen implements Terminal {
  output = ''
  input: (data: string) => void = () => {}
  columns = 100
  rows = 40
  kittyProtocolActive = false
  start(onInput: (data: string) => void) {
    this.input = onInput
  }
  stop() {}
  async drainInput() {}
  write(data: string) {
    this.output += data
  }
  moveBy() {}
  hideCursor() {}
  showCursor() {}
  clearLine() {}
  clearFromCursor() {}
  clearScreen() {}
  setTitle() {}
  setProgress() {}
  setProgramStatus() {}
  get text() {
    return stripTerminalSequences(this.output)
  }
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await delay(10)
  }
  assert.fail(`Never happened: ${what}`)
}

async function open(c: TestContext, state = snapshot(), events: ReturnType<typeof event>[] = []) {
  const sent: { action: string; args: Record<string, any> }[] = []
  const screen = new Screen()
  const failures: string[] = []
  let remembered: Remembered = { threads: { [packId]: novaChat } }
  let left = false
  const app = openTerminal(
    {
      async call(_method, _path, body) {
        const { action, args } = body as (typeof sent)[number]
        if (action === 'packs') return { result: [{ id: packId, name: 'Demo', paused: 0 }] }
        if (action === 'snapshot') return { result: state }
        if (action === 'history') return { result: { events: events.filter((e) => e.thread === args.thread) } }
        sent.push({ action, args })
        const failure = failures.shift()
        if (failure) throw Error(failure)
        return { result: true }
      },
      watch: (signal) => new Promise((done) => signal.addEventListener('abort', () => done())),
      remembered: () => remembered,
      remember: (value) => {
        remembered = structuredClone(value)
      },
    },
    {
      terminal: screen,
      onExit: () => {
        left = true
      },
    },
  )
  c.after(() => app.close())
  await app.ready
  const type = (text: string) => {
    for (const key of text) screen.input(key)
  }
  return {
    app,
    screen,
    sent,
    failures,
    type,
    enter: () => screen.input('\r'),
    left: () => left,
    remembered: () => remembered,
  }
}

test('the team list follows the sidebar, names groups by their members and shows who needs you', () => {
  const state = snapshot()
  state.tasks.push(
    { id: 't', owner: nova, thread: novaChat, state: 'waiting_for_input' },
    { id: 'u', owner: iris, thread: irisChat, state: 'running' },
  )
  assert.deepEqual(
    conversations(view(state)).map((c) => [c.name, c.kind, c.activity, c.model]),
    [
      ['Iris', 'agent', 'working', 'fixture high'],
      ['Nova', 'agent', 'needs-you', 'fixture high'],
      ['Nova, Iris', 'group', 'idle', ''],
    ],
  )
})

test('questions and approvals wait for you until their work ends', () => {
  const state = snapshot()
  state.tasks.push(
    { id: 't', owner: nova, thread: novaChat, state: 'waiting_for_input' },
    { id: 'done', owner: nova, thread: novaChat, state: 'cancelled' },
  )
  state.cards.push(
    {
      id: 'c',
      task: 't',
      kind: 'input',
      state: 'pending',
      version: 2,
      scope: { question: 'Which one?', answers: ['A', 'B'] },
    },
    { id: 'old', task: 'done', kind: 'input', state: 'pending', version: 1, scope: { question: 'Stale?' } },
    { id: 's', task: 't', kind: 'secret', state: 'pending', version: 1, scope: { label: 'API key' } },
  )
  state.operations.push(
    {
      id: 'o',
      task: 't',
      kind: 'team.assignment',
      state: 'pending',
      args: { member: iris, question: 'Review it', criteria: 'A verdict' },
    },
    { id: 'big', task: 't', kind: 'note.create', state: 'pending', args: { body: 'x'.repeat(5000) } },
  )
  assert.deepEqual(
    waiting(view(state)).map((w) => [w.id, w.kind, w.version]),
    [
      ['c', 'question', 2],
      ['s', 'app', 1],
      ['o', 'approval', 0],
      ['big', 'app', 0],
    ],
  )
  assert.equal(waiting(view(state))[2].detail, 'Review it\nDone when: A verdict\nTo: Iris')
})

test('input separates commands, switches and messages', () => {
  const people = [{ name: 'Nova' }, { name: 'Noor' }, { name: 'Iris' }]
  assert.deepEqual(parseInput('/steer  use  Postgres', people), {
    type: 'command',
    name: 'steer',
    rest: 'use  Postgres',
  })
  assert.deepEqual(parseInput('@iris', people), { type: 'switch', to: 'Iris' })
  assert.deepEqual(parseInput('@iris look at this', people), { type: 'message', text: '@iris look at this' })
  assert.deepEqual(parseInput('/goal release: ship it', people), { type: 'message', text: '/goal release: ship it' })
  assert.deepEqual(parseInput('/usr/local/bin is missing', people), {
    type: 'message',
    text: '/usr/local/bin is missing',
  })
  assert.deepEqual(parseInput('/stpo', people), { type: 'unknown', name: 'stpo' })
  assert.equal(find(people, 'no'), undefined)
  assert.equal(find(people, 'nov')?.name, 'Nova')
})

test('messages from a script are not shown as yours, and escape codes never reach the terminal', () => {
  const shown = lines(
    {
      events: [
        event('owner', 'mine'),
        { ...event('owner', 'x'), body: { text: 'theirs', lane: 'operator', operator: 'Deploy bot' } },
        event(nova, 'hi'),
        { ...event(nova, 'no'), hidden: 1 },
      ],
    } as never,
    [{ id: nova, name: 'Nova' }],
  )
  assert.deepEqual(
    shown.map((l) => [l.author, l.name]),
    [
      ['you', 'You'],
      ['operator', 'Deploy bot'],
      ['agent', 'Nova'],
    ],
  )
  assert.equal(safe('a\x1b]0;title\x07\x1b[2Jb\x9b31m\u202ec\n\td'), 'ab31mc\n\td')
})

test('a message goes out as yours, and a retry after a failure reuses its key', async (c) => {
  const t = await open(c, snapshot(), [event(nova, 'Ready when **you** are')])
  await until(() => t.screen.text.includes('Ready when you are'), 'the conversation')
  t.failures.push('The server is busy.')
  t.type('ship it')
  t.enter()
  await until(() => t.screen.text.includes('Not sent: The server is busy.'), 'the failure')
  await delay(20)
  t.enter()
  await until(() => t.sent.length === 2, 'the retry')
  assert.deepEqual(t.sent[0], t.sent[1])
  assert.deepEqual(
    { ...t.sent[0].args, key: '' },
    { pack: packId, thread: novaChat, key: '', text: 'ship it', connectedOwner: true },
  )
  t.type('@iris')
  t.screen.input('\x1b')
  t.enter()
  await until(() => t.remembered().threads[packId] === irisChat, 'the switch')
  assert.equal(t.sent.length, 2)
  t.app.close()
  await until(t.left, 'leaving')
})

test('a written answer goes to the question, and leaving takes two presses', async (c) => {
  const state = snapshot()
  state.tasks.push({ id: 't', owner: nova, thread: novaChat, state: 'waiting_for_input' })
  state.cards.push({
    id: 'c',
    task: 't',
    kind: 'input',
    state: 'pending',
    version: 3,
    scope: { question: 'Which database?', answers: ['Postgres'] },
  })
  const t = await open(c, state)
  await until(() => t.screen.text.includes('Nova asks: Which database?'), 'the question')
  t.type('/inbox ')
  t.enter()
  await until(() => t.screen.text.includes('Write an answer'), 'the choices')
  t.screen.input('\x1b[B')
  t.enter()
  await until(() => t.screen.text.includes('Answering Nova'), 'answer mode')
  t.type('SQLite')
  t.enter()
  await until(() => t.sent.length === 1, 'the answer')
  assert.deepEqual(t.sent[0], {
    action: 'answerInput',
    args: { pack: packId, id: 'c', version: 3, answer: 'SQLite', typed: true, connectedOwner: true },
  })
  await delay(20)
  t.screen.input('\x03')
  await delay(30)
  assert.equal(t.left(), false)
  t.screen.input('\x03')
  await until(t.left, 'leaving')
})

test('escape stops work only on the second press', async (c) => {
  const state = snapshot()
  state.tasks.push({ id: 'w', owner: nova, thread: novaChat, state: 'running' })
  state.conversationWork.push({
    id: 'w',
    thread: novaChat,
    owner: nova,
    agent: 'Nova',
    title: 'Build it',
    displayTitle: null,
    state: 'running',
    thought: null,
    activeTool: null,
    updatedAt: Date.now(),
  })
  const t = await open(c, state)
  t.screen.input('\x1b')
  await until(() => t.screen.text.includes('Press esc again to stop Nova'), 'the warning')
  assert.equal(t.sent.length, 0)
  t.screen.input('\x1b')
  await until(() => t.sent.length === 1, 'the stop')
  assert.deepEqual(t.sent[0], { action: 'conversationCancel', args: { pack: packId, thread: novaChat, id: 'w' } })
  t.app.close()
  await until(t.left, 'leaving')
})
