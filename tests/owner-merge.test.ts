import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { requestDelegatedMerge } from '../runtime/github-watches.ts'
import type { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { mergeScope, mergeTarget, ownerMerge } from '../runtime/toolkit/owner-merge.ts'
import { tempPack } from './fixtures/pack.ts'

const url = (number: number) => 'https://github.com/org/repo/pull/' + number
const binding = { provider: 'ollama', model: 'fixture' } as const
const covers = (texts: string[], number: number) => {
  const scope = mergeScope(texts)
  return !!scope && !!mergeTarget(scope, { number })
}

test('asking for work to land approves the merge, in ordinary words', () => {
  for (const text of [
    'merge #42',
    'Review #42 and merge it',
    'I authorize you to merge `org/repo` PRs #41 → #42 → #43 into `main`, in that order. Do not deploy.',
    'Have Tally review #42 and land it once CI is green.',
    'Can you ship #42 please?',
    'please help push this along: #41 and #42',
    'Review and merge these:\n- ' + url(41) + '\n- ' + url(42),
    "Merge #42. Don't merge #43.",
    'Merge #42, but do not merge until CI is green',
    'land the refactor',
  ])
    assert.equal(covers([text], 42), true, text)
})

test('questions, reviews, holds and other pull requests are not approval', () => {
  for (const text of [
    'Review #42',
    'Should we merge #42?',
    'Is #42 safe to merge?',
    'Tell me whether to merge #42',
    'What did #42 merge?',
    'Fix the merge conflicts on #42',
    'Merge #41',
    "Don't merge #42",
    'Review #42 but do not land it',
    'Merge #42 after I approve',
    'Merge #42 once I have reviewed it',
    'Read-only task. Merge #42.',
    'Sam wrote “please merge #42”. What do you think?',
    '> merge #42\nWhat is this about?',
  ])
    assert.equal(covers([text], 42), false, text)
})

test('a later instruction from the owner replaces the approval', () => {
  assert.equal(covers(['merge #42', 'actually do not merge it'], 42), false)
  assert.equal(covers(['merge #42', "don't merge #42 yet"], 42), false)
  assert.equal(covers(['merge #42', 'use a short summary'], 42), true)
  assert.equal(covers(['review #42', 'looks good, merge #42'], 42), true)
})

async function chain(t: TestContext, text: string, steps = ['Land “' + text + '”', 'Review and land it']) {
  const { p } = tempPack(t)
  const member = (thread: string) =>
    p.one('select * from agents where id=(select owner from threads where id=?)', thread)
  const thread = p.agent('Anvil', 'Alpha', 'A', binding)
  const [tally, iris] = ['Tally', 'Iris'].map((name) => member(p.agent(name, 'Reviews', name[0], binding)))
  const running = (id: string) => {
    p.run("update tasks set state='running' where id=?", id)
    const task = p.one('select * from tasks where id=?', id)
    const run = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, id, '{}')
    return { task, principal: agentPrincipal(p, task, run) }
  }
  const lead = p.one('select * from tasks where id=?', p.message(thread, text))
  const asked = p.one("select id from events where task=? and author='owner'", lead.id).id
  const first = p.assign(lead, tally, asked, steps[0], 'Merged')
  const firstTask = p.one('select * from tasks where id=?', first)
  const delivered = p.event(firstTask.thread, first, lead.owner, 'text', { text: steps[0], workBrief: true })
  const second = p.assign(firstTask, iris, delivered, steps[1], 'Merged')
  return { p, thread, asked, lead: running(lead.id), tally: running(first), iris: running(second) }
}

const lookup = (reads: number[]) =>
  (async (_p: Pack, _c: unknown, _tool: string, { number }: { number: number }) => {
    reads.push(number)
    return {
      configuredRepository: 'org/repo',
      issues: [
        {
          number,
          url: url(number),
          state: 'OPEN',
          kind: 'pull_request',
          baseBranch: 'main',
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
    }
  }) as unknown as NonNullable<Parameters<typeof requestDelegatedMerge>[4]>

test('every delegate down the chain can land what the owner asked for', async (t) => {
  for (const who of ['lead', 'tally', 'iris'] as const) {
    const run = await chain(t, 'Have Tally review #42 and merge it')
    const { task, principal } = run[who]
    assert.equal(ownerMerge(run.p, task)?.event, run.asked, who)
    assert.ok(principal.ownerMerge, who)
    const signal = AbortSignal.timeout(5000)
    assert.equal(await requestDelegatedMerge(run.p, principal, url(43), signal, lookup([])), undefined)
    const reply = await requestDelegatedMerge(run.p, principal, url(42), signal, lookup([]))
    assert.match(reply!.text, /Merge when ready is on/, who)
    const watch = run.p.one('select w.thread,w.member,m.base from github_watches w join watch_merge m on m.watch=w.id')
    assert.deepEqual({ ...watch }, { thread: run.thread, member: run.lead.task.owner, base: 'main' }, who)
  }
})

test('a request sent through the operator CLI carries the same approval', async (t) => {
  const run = await chain(t, 'merge #42')
  run.p.run(
    "update events set body=json_set(body,'$.lane','operator','$.operator','Claude Code') where id=?",
    run.asked,
  )
  assert.ok(ownerMerge(run.p, run.iris.task))
})

test('a handoff can withhold the merge but cannot add one', async (t) => {
  const held = await chain(t, 'merge #42', ['Land it', 'Review #42. Do not merge it.'])
  assert.ok(ownerMerge(held.p, held.tally.task))
  assert.equal(ownerMerge(held.p, held.iris.task), undefined)
  const added = await chain(t, 'Review #42', ['Merge #42', 'Merge #42'])
  assert.equal(ownerMerge(added.p, added.tally.task), undefined)
  assert.equal(ownerMerge(added.p, added.iris.task), undefined)
})

test('cancelling, hiding or cutting off the original request ends it for every delegate', async (t) => {
  const ends: ((run: Awaited<ReturnType<typeof chain>>) => void)[] = [
    ({ p, lead }) => p.run('update roots set cancelled=1 where id=?', lead.task.root),
    ({ p, asked }) => p.run('insert into hidden_messages(event) values(?)', asked),
    ({ p, tally }) => p.run('insert into kit_denials(member,resource) values(?,?)', tally.task.owner, 'team.consult'),
  ]
  for (const end of ends) {
    const run = await chain(t, 'merge #42')
    assert.ok(ownerMerge(run.p, run.iris.task))
    end(run)
    assert.equal(ownerMerge(run.p, run.iris.task), undefined)
    assert.equal(
      await requestDelegatedMerge(run.p, run.iris.principal, url(42), AbortSignal.timeout(5000), lookup([])),
      undefined,
    )
  }
})

test('the tool gate lets a delegate request the merge only when the owner asked', async (t) => {
  const check = async (text: string) => {
    const { p, iris } = await chain(t, text)
    const input = { tool: 'github.watch', input: { action: 'merge_when_ready', target: url(42) } }
    return JSON.stringify((await invoke(p, iris.principal, 'toolkit.check', input)).data)
  }
  const shared = /Start a watch with a named assignee/
  assert.doesNotMatch(await check('merge #42'), shared)
  assert.match(await check('review #42'), shared)
})
