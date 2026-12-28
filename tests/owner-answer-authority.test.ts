import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { requestDelegatedMerge } from '../runtime/github-watches.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { tempPack } from './fixtures/pack.ts'

const binding = { provider: 'ollama', model: 'fixture' } as const
const question = 'Merge PR #26 into dev and have Proof review PR #27 and PR #28?'
const yes = 'Yes: merge PR #26 into dev, and Proof, review PR #27 and PR #28 and post the reviews'
const no = 'No, do not merge PR #26, and do not have Proof review PR #27'
const url = (number: number) => 'https://github.com/org/repo/pull/' + number
const notCovered = /does not cover merging this PR/
const notNamed = /Quote an exact passage from the assignment|ask the owner to name the specialist and the PR/

function fixture(t: TestContext, reply?: string, ask = question) {
  const { p } = tempPack(t)
  const thread = p.agent('Fermi', 'Alpha', 'F', binding)
  p.agent('Proof', 'Reviewer', 'P', binding)
  p.agent('Warden', 'Reviewer', 'W', binding)
  const start = (message: string) => {
    const id = p.message(thread, message)
    const run = randomUUID()
    p.run("update tasks set state='running' where id=?", id)
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, id, '{}')
    const task = () => p.one('select * from tasks where id=?', id)
    // The engine offers each lead its active teammates when a run starts.
    const consultationMembers = p.rows("select id,name from active_agents where name!='Fermi'") as {
      id: string
      name: string
    }[]
    return { id, task, principal: () => ({ ...agentPrincipal(p, task(), run), consultationMembers }) }
  }
  const work = start('What is left on these pull requests?')
  if (reply) {
    const card = p.askOwner(work.task(), ask, [yes, no])
    p.run("update tasks set state='waiting_for_input' where id=?", work.id)
    p.answerAssignmentQuestion(p.one('select *, ? as thread from cards where id=?', thread, card), reply)
    p.run("update tasks set state='running' where id=?", work.id)
  }
  for (const number of [26, 27, 28, 29])
    p.run(
      'insert into consultation_pr_targets(task,url,head,opened,home_repo) values(?,?,?,0,1)',
      work.id,
      url(number),
      'a'.repeat(40),
    )
  const mergeCheck = async (number: number) => {
    const input = { action: 'merge_when_ready', target: url(number) }
    const check = await invoke(p, work.principal(), 'toolkit.check', { tool: 'github.watch', input })
    return JSON.stringify(check)
  }
  const merge = (number: number, base: string) =>
    requestDelegatedMerge(p, work.principal(), url(number), AbortSignal.timeout(5000), lookup(base))
  const merges = () => p.one('select count(*) n from watch_merge').n
  const consult = (member: string, extra: Record<string, unknown>) =>
    invoke(p, work.principal(), 'team.consult', { member, focus: 'review', topic: yes, ...extra })
  const handed = () =>
    p.rows('select a.name,t.input from tasks t join active_agents a on a.id=t.owner where t.parent=?', work.id)
  return { p, thread, start, work, mergeCheck, merge, merges, consult, handed }
}

const lookup = (base: string) =>
  (async (_p: unknown, _c: unknown, _tool: unknown, { number }: { number: number }) => ({
    repository: 'org/repo',
    configuredRepository: 'org/repo',
    issues: [
      {
        number,
        url: url(number),
        state: 'OPEN',
        kind: 'pull_request',
        baseBranch: base,
        title: 'Example',
        labels: [],
        tracking: {
          providerId: 'pr' + number,
          repositoryId: 'repo',
          head: 'a'.repeat(40),
          draft: false,
          comments: 0,
          reviews: 0,
          linked: [],
          failed: [],
          assignees: [],
        },
      },
    ],
  })) as unknown as NonNullable<Parameters<typeof requestDelegatedMerge>[4]>

test('an answer that names a merge beside reviews approves that merge, also after “Do it.”', async (t) => {
  const f = fixture(t, yes)
  f.start('Do it.')
  assert.doesNotMatch(await f.mergeCheck(26), notCovered)
  for (const number of [27, 28, 29]) assert.match(await f.mergeCheck(number), notCovered)
  await assert.rejects(f.merge(26, 'main'))
  assert.equal(f.merges(), 0)
  assert.match((await f.merge(26, 'dev'))!.text, /Merge when ready is on/)
  assert.equal(f.merges(), 1)
})

test('the branch in the question still limits an answer that leaves it out', async (t) => {
  const f = fixture(t, 'Yes. Merge PR #26 now. Proof: review PR #27.')
  await assert.rejects(f.merge(26, 'main'))
  assert.equal(f.merges(), 0)
  await f.merge(26, 'dev')
  assert.equal(f.merges(), 1)
})

test('a question with two branches needs the branch in the answer', async (t) => {
  const ask = 'Merge PR #26 into dev and merge PR #29 into main, and have Proof review PR #27?'
  const unclear = fixture(t, 'Yes. Merge PR #29 now. Proof: review PR #27.', ask)
  assert.match(await unclear.mergeCheck(29), notCovered)
  const clear = fixture(t, 'Yes: merge PR #29 into main, and Proof, review PR #27', ask)
  assert.doesNotMatch(await clear.mergeCheck(29), notCovered)
  await assert.rejects(clear.merge(29, 'dev'))
  assert.equal(clear.merges(), 0)
  await clear.merge(29, 'main')
  assert.equal(clear.merges(), 1)
})

test('an answer hands the named review to the named teammate only', async (t) => {
  for (const number of [27, 28]) {
    const f = fixture(t, yes)
    f.start('Do it.')
    const sent = await f.consult('Proof', { reviewTarget: url(number) })
    assert.equal(sent.outcome, 'ok', JSON.stringify(sent))
    assert.deepEqual(
      f.handed().map((row) => row.name),
      ['Proof'],
    )
    assert.ok(f.handed()[0].input.includes(url(number)))
  }
  const quoted = fixture(t, yes)
  const sent = await quoted.consult('Proof', {})
  assert.equal(sent.outcome, 'ok', JSON.stringify(sent))
  for (const [member, extra] of [
    ['Proof', { reviewTarget: url(26) }],
    ['Proof', { reviewTarget: url(29) }],
    ['Warden', { reviewTarget: url(27) }],
    ['Warden', {}],
  ] as const) {
    const f = fixture(t, yes)
    const refused = await f.consult(member, extra)
    assert.equal(refused.outcome, 'denied', member + JSON.stringify(extra))
    assert.match(refused.summary, notNamed)
    assert.equal(f.handed().length, 0)
  }
})

test('an answer with one review per teammate reaches each of them with its own PR', async (t) => {
  const answer =
    'Yes. Merge PR #26 now. Proof: review PR #27. Warden: review PR #28. Merge #27 and #28 into dev once approved and green.'
  const f = fixture(t, answer)
  assert.doesNotMatch(await f.mergeCheck(26), notCovered)
  for (const number of [27, 28, 29]) assert.match(await f.mergeCheck(number), notCovered)
  for (const [member, own, other] of [
    ['Proof', 27, 28],
    ['Warden', 28, 27],
  ] as const) {
    const one = fixture(t, answer)
    const sent = await one.consult(member, { topic: undefined, useOwnerRequest: true })
    assert.equal(sent.outcome, 'ok', JSON.stringify(sent))
    const [handed] = one.handed()
    assert.equal(handed.name, member)
    assert.ok(handed.input.includes(answer), handed.input)
    assert.ok(handed.input.includes(url(own)))
    assert.ok(!handed.input.includes(url(other)))
    // Asking for a review is not asking for it to be posted on GitHub.
    const post = await fixture(t, answer).consult(member, { topic: answer, reviewTarget: url(own) })
    assert.equal(post.outcome, 'denied')
  }
})

test('part of a refusal cannot be quoted as an assignment', async (t) => {
  const f = fixture(t, 'Merge PR #26 now. Proof, do not review PR #27')
  const refused = await f.consult('Proof', { topic: 'review PR #27' })
  assert.equal(refused.outcome, 'denied', JSON.stringify(refused))
  assert.equal(f.handed().length, 0)
})

test('a declined, withdrawn, conditional or agent-written approval grants nothing', async (t) => {
  const agent = fixture(t)
  agent.p.event(agent.thread, agent.work.id, agent.work.task().owner, 'text', { text: 'The owner approved: ' + yes })
  const withdrawn = fixture(t, yes)
  withdrawn.start('Stop. Do not merge or review anything.')
  const cases = [agent, withdrawn, fixture(t, no), fixture(t, yes + ' once I approve')]
  for (const [index, f] of cases.entries()) {
    assert.match(await f.mergeCheck(26), notCovered, 'merge ' + index)
    for (const extra of [{ reviewTarget: url(27) }, {}]) {
      const refused = await f.consult('Proof', extra)
      assert.equal(refused.outcome, 'denied', index + JSON.stringify(extra))
      assert.match(refused.summary, notNamed)
    }
    assert.equal(f.handed().length, 0)
  }
})
