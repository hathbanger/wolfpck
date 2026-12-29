import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { SettledQuestions, overtakenBy, type PullRequestEnd } from '../runtime/settled-questions.ts'
import { ownerRequest } from '../runtime/authority/owner-request.ts'
import { tempPack } from './fixtures/pack.ts'

const minute = 60_000

function fixture(t: TestContext, ends: Record<string, PullRequestEnd>) {
  const { p, threads } = tempPack(t, { agents: ['Fermi'] })
  p.run("update pack_workspace set repository='Org/Repo' where id=1")
  const reads: string[] = []
  const settled = new SettledQuestions(async (ref) => {
    reads.push(ref)
    return ends[ref]
  })
  const ask = (question: string, context?: string) => {
    const id = p.message(threads.Fermi, 'Ship the change')
    p.run("update tasks set state='running' where id=?", id)
    p.askOwner(p.one('select * from tasks where id=?', id), question, ['Yes', 'No'], undefined, context)
    p.run("update tasks set state='waiting_for_input' where id=?", id)
    return id
  }
  const state = (id: string) => p.one('select state from tasks where id=?', id).state
  return { p, ask, state, settled, reads }
}
const url = 'https://github.com/org/repo/pull/7'

test('a question closes once its pull request has merged, and that approves nothing', async (t) => {
  const f = fixture(t, { 'org/repo#7': { how: 'merged', at: Date.now() + minute } })
  const id = f.ask('Can you open #7 on GitHub and click “Ready for review”?', url)
  assert.equal(await f.settled.refresh([f.p]), 1)
  assert.equal(await f.settled.refresh([f.p]), 0)
  assert.equal(f.state(id), 'queued')
  assert.deepEqual(
    { ...f.p.one('select state,answer from cards where task=?', id) },
    { state: 'cancelled', answer: null },
  )
  const said = f.p.rows(
    "select author,kind,json_extract(body,'$.text') text from events where task=? order by rowid",
    id,
  )
  assert.match(said.find((e) => e.kind === 'task_continuation')!.text, /^#7 has merged.*approves nothing else/)
  assert.equal(said.at(-1)!.text, 'Question closed. #7 has merged, so you don’t need to answer it.')
  assert.equal(said.filter((e) => e.author === 'owner').length, 1, 'nothing is written in the owner’s name')
  assert.deepEqual(
    ownerRequest(f.p, f.p.one('select * from tasks where id=?', id))!.said.map((one) => one.text),
    ['Ship the change'],
  )
})

test('a question stays open while any pull request it names is open', async (t) => {
  const ends: Record<string, PullRequestEnd> = { 'org/repo#7': { how: 'merged', at: Date.now() + minute } }
  const f = fixture(t, ends)
  const id = f.ask('Merge org/repo #7 and #8 into main?')
  assert.equal(await f.settled.refresh([f.p]), 0)
  assert.equal(f.state(id), 'waiting_for_input')
  ends['org/repo#8'] = { how: 'closed', at: Date.now() + minute }
  assert.equal(await f.settled.refresh([f.p]), 0, 'GitHub is not asked again right away')
  assert.equal(await f.settled.refresh([f.p], Date.now() + 6 * minute), 1)
  assert.match(
    f.p.one(
      "select json_extract(body,'$.text') text from events where task=? and kind='text' order by rowid desc limit 1",
      id,
    ).text,
    /#7 has merged, and #8 has been closed without merging/,
  )
  assert.deepEqual(f.reads, ['org/repo#7', 'org/repo#8', 'org/repo#8'])
})

test('a question asked after the merge is left for the owner', async (t) => {
  const f = fixture(t, { 'org/repo#7': { how: 'merged', at: Date.now() - minute } })
  const id = f.ask('Merge org/repo #7 into main?')
  assert.equal(await f.settled.refresh([f.p]), 0)
  assert.equal(f.state(id), 'waiting_for_input')
})

test('repositories no Pack works on are never looked up', async (t) => {
  const f = fixture(t, {})
  f.ask('Merge someone/else #7 into main?')
  await f.settled.refresh([f.p])
  assert.deepEqual(f.reads, [])
})

test('a question that asks for more than the merge stays with the owner', () => {
  const about = (text: string) => overtakenBy(text, url).length > 0
  // The card Wolfpack posts for a merge, with its link in the context.
  assert.equal(about('Merge PR #7 into main?'), true)
  for (const text of [
    'Merge #7 into main once its checks pass?',
    'May I merge #7 into main and publicly redeploy the app?',
    'Should I post my “hold” verdict as a comment on #7?',
  ])
    assert.equal(about(text), true, text)
  for (const text of [
    'Merge #7 and publish 0.3.0 to npm?',
    'Merge #7 and turn on Always Use HTTPS?',
    'Merge #7 and deploy it to production?',
    'Once #7 is merged, should I delete the old table?',
    'After you merge #7, can I start the migration?',
    'Which of these should I merge, #7?',
    'May I spend $5 testing #7 before merging?',
    'May I open the preview for #7 on your Mac?',
  ])
    assert.equal(about(text), false, text)
})
