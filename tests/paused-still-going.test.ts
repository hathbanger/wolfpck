import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { acceptConversationMessage, FastConversation } from '../runtime/fast-conversation.ts'
import type { Pack } from '../runtime/store.ts'
import { until } from './fixtures/fast-conversation.ts'
import { tempPack } from './fixtures/pack.ts'

const plain = 'Paused “Review the assignment” and its descendants.'
const url = (number: number) => `https://github.com/example/demo/pull/${number}`

function watch(p: Pack, thread: string, number: number, on: { repairs?: boolean; merge?: boolean; status?: string }) {
  const id = uuid()
  p.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      select ?,owner,id,'example/demo',?,?,'[]','{"state":"OPEN"}',?,0,0 from threads where id=?`,
    id,
    number,
    url(number),
    on.status ?? 'watching',
    thread,
  )
  if (on.repairs) p.run('insert into watch_care(watch) values(?)', id)
  if (on.merge) p.run("insert into watch_merge(watch,consent,base,detail) values(?,'consent','main','Fixture')", id)
}

function schedule(p: Pack, task: string, instruction: string, every = 60) {
  p.run(
    `insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,first_at,next_at)
      select ?,owner,thread,id,?,?,0,? from tasks where id=?`,
    uuid(),
    instruction,
    every,
    Date.now() + 60_000,
    task,
  )
}

function runningJob(t: TestContext) {
  const { p, threads } = tempPack(t, { agents: ['Bolt', 'Tally'] })
  const thread = threads.Bolt
  const work = (title: string) => {
    const { id } = p.tx(() => acceptConversationMessage(p, thread, uuid(), '/goal ' + title, {}))
    trackConversationWork(p, thread, id, title)
    return id
  }
  const task = work('Move the importer')
  return {
    p,
    thread,
    task,
    work,
    other: threads.Tally,
    async pause(text = 'Leave the importer for now') {
      const chat = new FastConversation(
        new Set([p]),
        async () => assert.fail('No tool is needed'),
        () => assert.fail('Nothing is cancelled'),
        async () => ({ text: JSON.stringify({ action: 'pause', task }) }),
      )
      const { id } = p.tx(() => acceptConversationMessage(p, thread, uuid(), text, {}))
      chat.tick()
      await until(async () => p.one('select state from conversation_turns where id=?', id).state === 'completed')
      assert.equal(p.rows('select 1 from task_pauses where task=?', task).length, 1)
      return String(
        p.one(
          `select json_extract(body,'$.text') text from events where thread=? and author!='owner' and kind='text'
            and json_extract(body,'$.conversationTurn')=?`,
          thread,
          id,
        ).text,
      )
    },
  }
}

for (const text of ['Leave the importer for now', 'pause'])
  test(`pausing names what still goes on by itself and how to stop it (“${text}”)`, async (t) => {
    const f = runningJob(t)
    watch(f.p, f.thread, 17, { repairs: true, merge: true })
    watch(f.p, f.thread, 18, { repairs: true })
    schedule(f.p, f.task, 'Report the import errors')
    const reply = await f.pause(text)
    assert.ok(reply.startsWith(plain))
    assert.ok(reply.includes(`[#17](${url(17)}) (repairs and merge when ready), [#18](${url(18)}) (repairs)`))
    assert.ok(reply.includes('“Report the import errors” (scheduled)'))
    assert.match(reply, /To stop any of it, tell me which, or turn it off in Routines/)
  })

test('more than three are counted', async (t) => {
  const f = runningJob(t)
  for (const number of [17, 18, 19]) watch(f.p, f.thread, number, { merge: true })
  schedule(f.p, f.task, 'Report the import errors')
  const reply = await f.pause()
  assert.match(reply, /: 3 pull requests being repaired or merged and 1 scheduled check or report\./)
  assert.doesNotMatch(reply, /#17/)
})

test('the reply stays as it is when nothing of this job or chat acts by itself', async (t) => {
  const f = runningJob(t)
  watch(f.p, f.thread, 17, {})
  watch(f.p, f.thread, 18, { repairs: true, merge: true, status: 'stopped' })
  watch(f.p, f.other, 19, { repairs: true, merge: true })
  schedule(f.p, f.work('Something else'), 'Report on something else')
  schedule(f.p, f.task, 'Stopped report')
  f.p.run("update chat_routines set stopped=1,next_at=null where instruction='Stopped report'")
  assert.equal(await f.pause(), plain)
})
