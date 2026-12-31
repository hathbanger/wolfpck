import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { chatRoutineList } from '../runtime/chat-routines.ts'
import { createOwnerRoutine } from '../runtime/owner-routines.ts'
import { nameRoutine, RoutineTitles } from '../runtime/routine-titles.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'

const claude = { provider: 'claude-code', model: 'sonnet' }
const codex = { provider: 'codex-account', model: 'gpt-6.2-astra' }

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'routine-titles-'))
  const p = new Pack(dir, randomUUID(), 'Titles')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const agent = (name: string, binding: object) => {
    const thread = p.agent(name, 'Engineer', name[0], binding as never)
    return { thread, member: p.one('select owner from threads where id=?', thread).owner as string }
  }
  const add = (member: string, instruction: string) =>
    createOwnerRoutine(p, { member, instruction, everyMinutes: 60, firstAt: Date.now() + 60_000, occurrences: null })
      .id as string
  const title = (id: string) => chatRoutineList(p, undefined, id)[0].title
  return { p, agent, add, title }
}

test('an agent names the routine it schedules, and the instruction stays whole', async (t) => {
  const { p, agent } = setup(t)
  const { thread } = agent('Tally', claude)
  const task = p.tx(() =>
    p.message(thread, 'Check the release evidence every day', true, undefined, false, undefined, undefined, undefined, {
      peopleOwner: true,
    }),
  )
  p.run("update tasks set state='running' where id=?", task)
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, thread, task)
  const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), run)
  const instruction = 'Read the current release and the latest verified evidence, then report what changed.'
  const made = await invoke(p, c, 'routine.chat' as never, {
    action: 'start',
    title: 'Daily release check.',
    instruction,
    everyMinutes: 1440,
  })
  assert.equal(made.outcome, 'ok', made.summary)
  const [routine] = chatRoutineList(p)
  assert.equal(routine.title, 'Daily release check')
  assert.equal(routine.instruction, instruction)
  const other = await invoke(p, c, 'routine.chat' as never, {
    action: 'start',
    title: 'Branch cleanup',
    instruction: 'Delete old branches.',
    everyMinutes: 1440,
  })
  assert.equal(other.outcome, 'ok', other.summary)
  assert.equal(chatRoutineList(p)[0].title, 'Daily release check')
})

test('an unnamed routine does not take the name of another one in the same request', async (t) => {
  const { p, agent } = setup(t)
  const { thread } = agent('Tally', claude)
  const task = p.tx(() =>
    p.message(thread, 'Check releases and branches daily', true, undefined, false, undefined, undefined, undefined, {
      peopleOwner: true,
    }),
  )
  p.run("update tasks set state='running' where id=?", task)
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, thread, task)
  const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), run)
  const start = (more: object) =>
    invoke(p, c, 'routine.chat' as never, { action: 'start', everyMinutes: 1440, ...more } as never)
  await start({ instruction: 'Check the release evidence.' })
  await start({ instruction: 'Delete old branches.', title: 'Branch cleanup' })
  assert.deepEqual(
    chatRoutineList(p).map((row) => [row.instruction, row.title]),
    [['Check the release evidence.', null]],
  )
})

test('routines without a title are named once, each by its own kind of account', async (t) => {
  const { p, agent, add, title } = setup(t)
  const one = add(agent('Tally', claude).member, 'Weekly review of recorded regressions across iOS and desktop.')
  const two = add(agent('Summit', codex).member, 'Check the issue queue and verify current states.')
  const local = add(agent('Moss', { provider: 'ollama', model: 'fixture' }).member, 'Water the plants.')
  const asked: string[] = []
  const accounts: string[] = []
  // The agent moved to another account since, but this chat still runs on the first one.
  p.run(
    'update agents set binding=? where id=?',
    JSON.stringify(claude),
    p.one("select id from agents where name='Moss'").id,
  )
  const titles = new RoutineTitles(async (_p, _member, account, _system, prompt) => {
    accounts.push(account)
    asked.push(prompt)
    return JSON.stringify({
      titles: [
        { number: 1, title: 'Weekly  reliability review.' },
        { number: 9, title: 'Nobody' },
      ],
    })
  })
  const now = Date.now()
  await titles.refresh(p, now)
  assert.equal(await titles.refresh(p, now + 1000), 0, 'not on every tick')
  await titles.refresh(p, now + 60_000)
  await titles.refresh(p, now + 120_000)
  assert.deepEqual(accounts.sort(), ['claude-code', 'codex-account'])
  assert.ok(asked.every((prompt) => JSON.parse(prompt).routines.length === 1))
  assert.deepEqual(
    [title(one), title(two), title(local)],
    ['Weekly reliability review', 'Weekly reliability review', null],
  )
})

test('a title that is too long is refused, and an unnamed routine is not asked about forever', async (t) => {
  const { p, agent, add, title } = setup(t)
  const id = add(agent('Tally', claude).member, 'Check the queue.')
  assert.equal(nameRoutine(p, id, 'x'.repeat(61)), false)
  let asked = 0
  const titles = new RoutineTitles(
    async () => (asked++, JSON.stringify({ titles: [{ number: 1, title: 'x'.repeat(61) }] })),
  )
  for (let i = 0; i < 6; i++) await titles.refresh(p, Date.now() + i * 60_000)
  assert.equal(asked, 3)
  assert.equal(title(id), null)
})

test('a failed account waits ten minutes, and a paused Pack asks nothing', async (t) => {
  const { p, agent, add, title } = setup(t)
  const id = add(agent('Tally', claude).member, 'Check the queue.')
  let down = true
  const titles = new RoutineTitles(async () => {
    if (down) throw Error('usage limit')
    return JSON.stringify({ titles: [{ number: 1, title: 'Queue check' }] })
  })
  const now = Date.now()
  p.run('update pack set paused=1')
  assert.equal(await titles.refresh(p, now), 0)
  p.run('update pack set paused=0')
  await assert.rejects(titles.refresh(p, now + 60_000), /usage limit/)
  down = false
  assert.equal(await titles.refresh(p, now + 120_000), 0)
  assert.equal(await titles.refresh(p, now + 12 * 60_000), 1)
  assert.equal(title(id), 'Queue check')
  nameRoutine(p, id, 'Another name')
  assert.equal(title(id), 'Queue check', 'the first name stays')
})
