import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { tempPack } from './fixtures/pack.ts'
import { replyFeedback, setReplyFeedback } from '../runtime/reply-feedback.ts'
import { replyVerdicts } from '../runtime/reply-verdicts.ts'
import { therapyCommand } from '../runtime/agent-therapy.ts'
import { evidencePoints, gradeSubmission } from '../runtime/workshop/evidence-points.ts'
import { installModelEvaluations } from '../runtime/workshop/model-evaluations.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { evaluate } from '../scripts/rsi/evaluate.ts'
import { mayRun } from '../server/roles.ts'

const day = 86400000
function fixture(t: TestContext) {
  const f = tempPack(t, { agents: ['Ada', 'Lin'] })
  const p = f.p,
    thread = f.threads.Ada
  const member = p.one('select owner from threads where id=?', thread).owner
  const task = p.message(thread, 'private question')
  const say = (job = task) => p.event(thread, job, member, 'text', { text: 'private response' })
  const score = () => evidencePoints([p], 7).wolves.find((w) => w.id === member)!
  return { p, thread, task, member, say, score, f }
}

test('ratings are neutral about success, and no evidence earns no grade', () => {
  assert.equal(gradeSubmission({ at: 0, attempted: true, focus: 'context' }).grade, null)
  for (const review of replyVerdicts) {
    assert.deepEqual(gradeSubmission({ at: 0, review }), { wolf: 0, review: 1, grade: 'C' })
    for (const proof of ['succeeded', 'blocked'] as const) {
      assert.deepEqual(gradeSubmission({ at: 0, review, proof }), { wolf: 1, review: 1, grade: 'B' })
      assert.deepEqual(gradeSubmission({ at: 0, review, proof, attempted: true }), { wolf: 3, review: 1, grade: 'A' })
      assert.deepEqual(
        gradeSubmission({ at: 0, review, focus: 'verification', proof, attempted: true, comparison: true }),
        { wolf: 3, review: 3, grade: 'A+' },
      )
    }
  }
  for (const role of ['viewer', 'member', 'operator'] as const) assert.equal(mayRun(role, 'workshopEvidence'), false)
})

test('one review per job survives a reopen, protects newer reasons, and follows visibility', (t) => {
  const { p, f, score, say, thread } = fixture(t)
  const event = say(),
    base = { thread, event, verdict: 'missed', expected: null }
  const rate = (input: object) => setReplyFeedback(p, undefined, { ...base, ...input })
  rate({})
  const before = JSON.parse(p.one('select evidence from reply_feedback').evidence)
  const reason = { expected: 'missed', focus: 'verification', expectedFocus: null }
  assert.throws(() => rate({ ...reason, focus: 'free form' }))
  assert.throws(() => rate({ ...reason, verdict: null }))
  rate(reason)
  const saved = p.one('select * from reply_feedback')
  assert.deepEqual(JSON.parse(saved.evidence), { ...before, feedbackFocus: 'verification' })
  rate(reason)
  assert.deepEqual(p.one('select * from reply_feedback'), saved)
  assert.throws(() => rate({ ...reason, focus: 'context' }), /changed/)
  assert.throws(() => rate({ expected: 'missed', verdict: null }), /changed/)
  for (let n = 0; n < 4; n++) rate({ event: say(), verdict: 'nailed' })
  const result = score()
  assert.equal(result.review, 3)
  assert.equal(result.jobs, 1)
  assert.equal(result.issues, 1)
  assert.equal(result.recent[0].focus, 'verification')
  assert.doesNotMatch(JSON.stringify(result), /private|response|question|feedbackFocus/)
  const other = fixture(t)
  assert.deepEqual(
    evidencePoints([p, p, other.p], 7)
      .wolves.filter((w) => w.name === 'Ada')
      .map((w) => w.review)
      .sort(),
    [0, 3],
  )
  const reopened = f.reopen()
  assert.equal(replyFeedback(reopened, thread).find((r) => r.event === event)?.focus, 'verification')
  setReplyFeedback(reopened, undefined, { ...base, expected: 'missed', expectedFocus: 'verification', focus: null })
  assert.equal(evidencePoints([reopened], 7).wolves.find((w) => w.name === 'Ada')?.review, 1)
  reopened.run('insert into hidden_messages(event) select event from reply_feedback')
  assert.equal(evidencePoints([reopened], 7).wolves.find((w) => w.name === 'Ada')?.review, 0)
})

test('reasons inform offline evaluation and private Therapy review, and undo removes the example', async (t) => {
  const { p, f, thread, say, member, score } = fixture(t)
  const rate = (event: string, focus: string) =>
    setReplyFeedback(p, undefined, { thread, event, expected: null, verdict: 'missed', focus })
  rate(say(), 'accuracy')
  const event = say(p.message(thread, 'another question'))
  rate(event, 'verification')
  const list = async () =>
    (
      (await therapyCommand(p, 'therapyList', { member }, async () => {
        throw Error('unexpected model call')
      })) as { feedback: { key: string; reasons: string[] }[] }
    ).feedback
  const [first] = await list()
  assert.deepEqual(first.reasons.sort(), ['Answer accuracy', 'Checking the result'])
  assert.equal(evaluate(f.dir, Date.now() + 100).periods[0].feedback[0].reasons.verification, 1)
  const update = { thread, event, expected: 'missed', expectedFocus: 'verification' }
  setReplyFeedback(p, undefined, { ...update, verdict: 'missed', focus: 'context' })
  assert.notEqual((await list())[0].key, first.key)
  setReplyFeedback(p, undefined, { ...update, expectedFocus: 'context', verdict: null })
  assert.equal((await list()).length, 0)
  assert.equal(score().review, 3)
  p.run('update events set at=at-? where id in (select event from reply_feedback)', 8 * day)
  assert.equal(score().review, 0)
})

async function check(p: ReturnType<typeof fixture>['p'], attempted: boolean, confirmed: boolean) {
  const task = p.claim()!,
    run = uuid()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, task.thread, task.id)
  const agent = agentPrincipal(p, task, run)
  const read = () => invoke(p, agent, 'pack.query', { sql: 'select 1 as fixture' })
  const attempt = attempted ? (await read()).id : undefined
  const receipt = (await read()).id
  const result = await invoke(p, agent, 'work.proof', {
    target: 'private target',
    attempt,
    status: confirmed ? 'confirmed' : 'unconfirmed',
    evidence: [receipt],
    observation: 'private observation',
  })
  assert.equal(result.outcome, 'ok', result.summary)
  p.run("update tasks set state='completed' where id=?", task.id)
  return { receipt, run }
}

test('a real unconfirmed check can pair with a miss, but foreign, failed or expired reads never count', async (t) => {
  const { p, thread, say, score, f } = fixture(t)
  const { receipt, run } = await check(p, true, false)
  setReplyFeedback(p, undefined, { event: say(), thread, expected: null, verdict: 'missed', focus: 'verification' })
  const result = score()
  assert.equal(result.paired, 1)
  assert.equal(result.unconfirmed, 1)
  assert.equal(result.recent[0].grade, 'A+')
  assert.doesNotMatch(JSON.stringify(result), /private|target|observation/)
  const original = p.one('select member from kit_activity where id=?', receipt).member
  p.run('update kit_activity set member=(select owner from threads where id=?) where id=?', f.threads.Lin, receipt)
  assert.equal(score().wolf, 0)
  p.run("update kit_activity set member=?,outcome='failed' where id=?", original, receipt)
  assert.equal(score().wolf, 0)
  p.run("update kit_activity set outcome='ok' where id=?", receipt)
  assert.equal(score().wolf, 3)
  p.run("insert into source_context values(?, 'missing','1','missing')", run)
  assert.equal(score().wolf, 0)
})

test('only the three best checks per wolf and UTC day earn XP, all remain counted', async (t) => {
  const { p, thread, score } = fixture(t)
  for (let i = 0; i < 5; i++) {
    if (i) p.message(thread, 'check')
    await check(p, i >= 3, true)
  }
  assert.equal(score().checks, 5)
  assert.equal(score().wolf, 7)
  p.run('update kit_activity set at=at-? where rowid=(select min(rowid) from kit_activity)', day)
  assert.equal(score().wolf, 8)
})

test('a scheduled comparison requires two different bindings, visible replies and measured calls', (t) => {
  const { p, task, thread, member, score } = fixture(t)
  const now = Date.now(),
    routine = uuid()
  installModelEvaluations(p)
  p.run(
    "insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,occurrences,first_at,next_at) values(?,?,?,?,'compare',60,3,?,?)",
    routine,
    member,
    thread,
    task,
    now,
    now,
  )
  p.run('insert into chat_routine_ticks values(?,?,1)', task, routine)
  p.run('insert into chat_routine_tick_schedule values(?,?)', task, now)
  p.run(
    "insert into model_evaluation_records values(?, 'case',?,null,?,null,'gauge_recorded',?,?)",
    task,
    member,
    uuid(),
    JSON.stringify({ cases: 1, baseline: { attempted: 1 }, candidate: { attempted: 1 } }),
    now,
  )
  const answer = (name: string) => {
    const chat = p.agent(name, 'Worker', 'W', { provider: 'ollama', model: name })
    const child = p.message(chat, 'fixture')
    p.run('update tasks set parent=? where id=?', task, child)
    const worker = p.one('select owner from tasks where id=?', child).owner
    const reply = p.event(chat, child, worker, 'text', { text: 'answer' })
    p.run(
      'insert into consultations(child,request,answer) values(?,?,?)',
      child,
      p.event(thread, task, member, 'text', { text: 'fixture' }),
      reply,
    )
    p.run(
      'insert into model_evaluation_workers values(?,?)',
      child,
      JSON.stringify({ provider: 'ollama', model: name }),
    )
    p.run(
      "insert into model_usage(id,at,member,task,surface,provider,model,outcome) values(?,?,?,?,'task','ollama',?,'ok')",
      uuid(),
      now,
      worker,
      child,
      name,
    )
    p.run("update tasks set state='completed'")
    return reply
  }
  answer('One')
  assert.equal(score().wolf, 0)
  const reply = answer('Two')
  assert.equal(score().wolf, 3)
  p.run('update model_usage set measured=0')
  assert.equal(score().wolf, 0)
  p.run('update model_usage set measured=1')
  p.run('insert into hidden_messages(event) values(?)', reply)
  assert.equal(score().wolf, 0)
})
