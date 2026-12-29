import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { acceptConversationMessage, FastConversation } from '../runtime/fast-conversation.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { requestOwnerMerge } from '../runtime/github-watches.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import { approved, readPlainly } from './fixtures/owner-reader.ts'
import { until } from './fixtures/fast-conversation.ts'
import { tempPack } from './fixtures/pack.ts'

const url = 'https://github.com/org/repo/pull/47'
const lookup = (async () => ({
  configuredRepository: 'org/repo',
  issues: [
    {
      number: 47,
      url,
      state: 'OPEN',
      kind: 'pull_request',
      baseBranch: 'main',
      title: 'Example',
      labels: [],
      tracking: {
        providerId: 'pr47',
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
})) as unknown as NonNullable<Parameters<typeof requestOwnerMerge>[4]>

const shown = 'PR #47 is green and ready: ' + url

/** Types a message in the agent's own chat and lets the real chat turn decide what happens to it. */
async function type(t: TestContext, text: string, decide?: (task?: string) => object, busy = false) {
  const { p, threads } = tempPack(t, { agents: ['Bolt'] })
  const thread = threads.Bolt
  p.run("update pack_workspace set repository='org/repo' where id=1")
  const member = p.one('select owner from threads where id=?', thread).owner as string
  let open: string | undefined
  if (busy) {
    const first = p.message(thread, 'Get the docs tidied up')
    trackConversationWork(p, thread, first, 'Get the docs tidied up')
    open = first
    p.run("update tasks set state='running' where id=?", first)
  }
  p.event(thread, null, member, 'text', { text: shown })
  const key = randomUUID()
  const accepted = p.tx(() =>
    acceptConversationMessage(p, thread, key, text, decide ? {} : { connectedOwner: true, peopleOwner: true }),
  )
  if (!accepted.worker) {
    const chat = new FastConversation(
      new Set([p]),
      async () => {
        throw Error('Unexpected broker call')
      },
      () => {},
      async () => {
        assert.ok(decide, 'a signed-in owner’s request goes to work without asking a chat model')
        return { text: JSON.stringify(decide(open)) }
      },
    )
    chat.tick()
    await until(async () => p.one('select state from conversation_turns where id=?', accepted.id).state === 'completed')
  }
  return { p, thread, open }
}

async function merges(f: Awaited<ReturnType<typeof type>>, text: string, task: string) {
  const readings = readPlainly(f.p, () => approved(text))
  f.p.run("update tasks set state='running' where id=?", task)
  const row = f.p.one('select * from tasks where id=?', task)
  const run = randomUUID()
  f.p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, row.thread, row.id, '{}')
  const c = agentPrincipal(f.p, row, run)
  assert.equal(c.ownerMerge, true, 'the job has the merge tool')
  await requestOwnerMerge(f.p, c, { target: url }, AbortSignal.timeout(5000), lookup)
  assert.equal(f.p.rows('select 1 from watch_merge').length, 1, text)
  return readings[0].said
}

const orders = ['merge 47', 'ship it', 'yea get that in']

test('a merge order typed in a personal chat becomes a job that can merge', async (t) => {
  for (const text of orders)
    for (const decide of [undefined, () => ({ action: 'work', text: 'On it.' })]) {
      const f = await type(t, text, decide)
      const job = f.p.one('select id from tasks where thread=? and input=?', f.thread, text)
      const said = await merges(f, text, job.id)
      assert.equal(said[0].text, text)
      assert.equal(said[0].shown, decide ? shown : said[0].shown)
      assert.match(said[0].shown!, /PR #47/, 'the reader sees what “it” was')
    }
})

test('a merge order added to work that is already open lets that job merge', async (t) => {
  for (const text of orders) {
    const f = await type(t, text, (task) => ({ action: 'steer', task }), true)
    const said = await merges(f, text, f.open!)
    assert.equal(said.at(-1)!.text, text)
    assert.equal(said.at(-1)!.limitsOnly, undefined, 'it counts as part of the request')
  }
})
