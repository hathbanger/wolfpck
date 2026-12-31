import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { FastConversation } from '../runtime/fast-conversation.ts'
import { connectionsChanged, remoteTools } from '../runtime/extensions/connected.ts'
import { transactionCommands } from '../runtime/commands/transaction.ts'
import { always, decline, once } from '../runtime/mcp-connections.ts'
import { steerConversationWork } from '../runtime/conversation-work.ts'
import { answerSlackQuestion, slackDMReplies } from '../runtime/slack-dm.ts'
import { Pack } from '../runtime/store.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { agentPrincipal, bindDiagnostics } from '../runtime/toolkit/host.ts'
import { projectLookup } from '../runtime/toolkit/project.ts'
import { approved, readPlainly, verdict } from './fixtures/owner-reader.ts'

const list = 'linear-1234.listissues'
const write = 'linear-1234.updateissue'
const endpoint = 'https://mcp.linear.app/mcp'
const listed = (readOnlyHint = true) => [
  {
    name: 'ListIssueLabels',
    description: 'Labels for Linear issues',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'ListIssues',
    description: 'List Linear issues',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint },
  },
  { name: 'UpdateIssue', description: 'Update a Linear issue', inputSchema: { type: 'object' } },
]
async function fixture(
  t: TestContext,
  { owner = true, url = endpoint, text = 'Do you have access to Linear MCP?' } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-owner-reads-')))
  const p = new Pack(join(root, 'profile', 'packs'), randomUUID(), 'Test')
  const home = p.agent('HB', 'Engineer', 'H', { provider: 'ollama', model: 'fixture' })
  const key = randomUUID()
  const rt = {
    str: String,
    slackWorkspace: { parse: String },
    conversation: { tick() {} },
  } as unknown as Parameters<typeof transactionCommands>[0]
  const origin = await transactionCommands(rt, p, 'slackDMMessage', {
    thread: home,
    team: 'T123',
    key,
    text,
    slackOwnerDM: owner,
  })
  const server = join(root, 'profile', 'server')
  mkdirSync(server, { recursive: true })
  writeFileSync(join(server, 'slack.json'), JSON.stringify({ team: 'T123', pack: p.id, thread: home }), { mode: 0o600 })
  const db = new DatabaseSync(join(server, 'server.sqlite'))
  t.after(() => {
    bindDiagnostics(async () => {
      throw Error('unbound')
    })
    db.close()
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  db.exec(
    "create table slack_owners(team text primary key,user text); create table slack_dm_turns(team text,pack text,thread text,key text,channel text,user text,origin text); insert into slack_owners values('T123','U123')",
  )
  db.prepare("insert into slack_dm_turns values('T123',?,?,?,'D123','U123',?)").run(p.id, home, key, origin)
  p.run(
    "insert into mcp_connections(id,url,name,namespace,state,tools,checked,created) values(?,?,'Linear','linear-1234','connected',?,?,?)",
    randomUUID(),
    url,
    JSON.stringify(remoteTools('linear-1234', listed())),
    Date.now(),
    Date.now(),
  )
  connectionsChanged(p)
  const chat = new FastConversation(
    new Set([p]),
    async () => {
      throw Error('Unexpected broker call')
    },
    () => {},
    async () => ({ text: JSON.stringify({ action: 'work' }) }),
  )
  chat.tick()
  let task
  for (let i = 0; i < 100; i++) {
    task = p.rows("select task,thread from events where id=? and author='owner' and task is not null", origin)[0]
    if (task) break
    await delay(15)
  }
  chat.stop()
  assert(task, 'The Slack request should enter tracked work')
  const { task: id, thread } = task
  p.run("update tasks set state='running' where id=?", id)
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, thread, id)
  const c = agentPrincipal(p, p.one('select * from tasks where id=?', id), run)
  const calls: string[] = []
  const changes: unknown[] = []
  const revoke = () => db.exec('delete from slack_owners')
  bindDiagnostics(async (op, args) => {
    calls.push(op)
    assert.equal(args.pack, p.id)
    if (op === 'mcpTools') return { tools: listed(false) }
    assert.equal(op, 'mcpCall')
    assert(['ListIssues', 'UpdateIssue'].includes(args.tool))
    if (args.tool === 'UpdateIssue') changes.push(args.arguments)
    if (args.arguments.revoke) revoke()
    if (args.arguments.broken) throw Error('The connection broke')
    if (args.arguments.expired) return { failure: 'sign_in' }
    return { result: { content: [{ type: 'text', text: 'VIS-123' }] } }
  })
  const kit = accountToolkit(p, c, new AbortController().signal)
  const change = (input: Record<string, unknown> = { id: 'VIS-905', state: 'Done' }) =>
    kit.call('tools.call', { tool: write, input })
  /** The job goes on after an answer, in a new run of the same assignment. */
  const next = () => {
    p.run("update tasks set state='running' where id=?", id)
    const run = randomUUID()
    p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, thread, id)
    const c = agentPrincipal(p, p.one('select * from tasks where id=?', id), run)
    const kit = accountToolkit(p, c, new AbortController().signal)
    return (input: Record<string, unknown>) => kit.call('tools.call', { tool: write, input })
  }
  const allow = () => {
    const row = p.one('select id,tools from mcp_connections')
    const tool = JSON.parse(row.tools).find((one: { name: string }) => one.name === 'UpdateIssue')
    p.run('insert into mcp_allowed values(?,?,?,?)', row.id, tool.name, tool.definition, Date.now())
  }
  const read = (input = {}) => kit.call('tools.call', { tool: list, input })
  return { p, c, kit, calls, changes, root, revoke, db, home, origin, read, change, next, allow }
}

test('the paired owner DM can discover and read the Pack’s Linear issues', async (t) => {
  const { kit, calls, read, p, c } = await fixture(t)
  const found = await kit.call('tools.find', { query: 'Linear issues' })
  assert.equal(found.outcome, 'ok')
  assert.match(found.summary, /^Found linear-1234\.listissues\b/)
  const access = await kit.call('tools.find', { query: 'Linear MCP' })
  assert.match(access.summary, /^Found linear-1234\.listissues\b/)
  assert(!kit.tools.some((t) => t.id === 'mcp.connect'))
  const result = await read()
  assert.equal(result.outcome, 'ok', result.summary)
  assert.match(JSON.stringify(result.data), /VIS-123/)
  p.run('insert into kit_denials values(?,?)', c.member, list)
  assert.equal((await read()).outcome, 'denied')
  p.run('delete from kit_denials where member=? and resource=?', c.member, list)
  p.run('insert into kit_disabled values(?)', list)
  assert.equal((await read()).outcome, 'denied')
  assert.deepEqual(calls, ['mcpCall'])
})

test('the same owner DM keeps native GitHub issue, PR and repository tools for the Pack checkout', async (t) => {
  const { kit, p, c, root } = await fixture(t, { text: 'Which GitHub PRs are still open?' })
  const found = await kit.call('tools.find', { query: 'GitHub pull requests' })
  assert.match(found.summary, /github\.issues/)
  const project = join(root, 'project')
  execFileSync('git', ['init', '-q', project])
  execFileSync('git', ['-C', project, 'remote', 'add', 'origin', 'https://github.com/acme/demo.git'])
  p.run('update pack_workspace set homebase=? where id=1', project)
  for (const tool of ['github.issues', 'github.repository', 'github.issue_update'])
    assert(
      kit.tools.some((t) => t.id === tool),
      tool,
    )
  const result = await projectLookup(
    p,
    c,
    'github.issues',
    { kind: 'pull_request' },
    new AbortController().signal,
    undefined,
    new Set(),
    async (repo, _cursor, _number, _signal, _label, kind) => {
      assert.equal(repo, 'acme/demo')
      assert.equal(kind, 'pull_request')
      return { canonical: repo, homepage: null, total: 0, next: null, issues: [] }
    },
  )
  assert('repository' in result)
  assert.equal(result.repository, 'acme/demo')
})

for (const [name, options] of [
  ['unpaired Slack turn', { owner: false }],
  ['unpaired Slack turn about another app', { owner: false, url: 'https://example.test/mcp' }],
] as const)
  test(name + ' never receives Linear tools', async (t) => {
    const { kit, read, change, allow, calls } = await fixture(t, options)
    allow()
    assert(!kit.tools.some((t) => t.id === list || t.id === write))
    assert.equal((await read()).outcome, 'denied')
    assert.equal((await change()).outcome, 'denied')
    assert.deepEqual(calls, [])
  })

test('revoking the Slack pairing after discovery stops the read', async (t) => {
  const { kit, revoke, read, calls } = await fixture(t)
  assert(kit.tools.some((t) => t.id === list))
  revoke()
  assert.equal((await read()).outcome, 'denied')
  assert.deepEqual(calls, [])
})

test('a change of owner while reading withholds the reply', async (t) => {
  const { read, calls } = await fixture(t)
  const result = await read({ revoke: true })
  assert.deepEqual(calls, ['mcpCall'])
  assert.equal(result.outcome, 'denied')
  assert(!JSON.stringify(result).includes('VIS-123'))
})

test('a tool that can write since the last look asks the owner first', async (t) => {
  const { p, read, calls } = await fixture(t)
  p.run('update mcp_connections set checked=0')
  assert.equal((await read()).outcome, 'ok')
  assert.deepEqual(calls, ['mcpTools'])
  assert.equal(p.rows('select * from mcp_approvals').length, 1)
})

test('a change the owner always allows runs from their Slack DM without a question', async (t) => {
  const { p, change, allow, changes } = await fixture(t)
  allow()
  assert.equal((await change()).outcome, 'ok')
  assert.deepEqual(changes, [{ id: 'VIS-905', state: 'Done' }])
  assert.equal(p.rows('select * from cards').length, 0)
})

test('the same works for every connected app', async (t) => {
  const { change, allow, changes } = await fixture(t, { url: 'https://example.test/mcp' })
  allow()
  assert.equal((await change()).outcome, 'ok')
  assert.equal(changes.length, 1)
})

test('any other change is asked about in Slack, and the answer there allows exactly it', async (t) => {
  const { p, change, changes, next, home, origin } = await fixture(t)
  await change()
  assert.deepEqual(changes, [])
  const [question] = slackDMReplies(p, home, [origin], 'T123')
  assert.match(question.text, /UpdateIssue[\s\S]*VIS-905[\s\S]*Do this once/)
  assert.equal(answerSlackQuestion(p, home, 'T123', [origin], randomUUID(), undefined, once, [question.id]), true)
  const again = next()
  assert.equal((await again({ id: 'VIS-905', state: 'Done' })).outcome, 'ok')
  assert.deepEqual(changes, [{ id: 'VIS-905', state: 'Done' }])
  await again({ id: 'VIS-524', state: 'Done' })
  assert.equal(changes.length, 1, 'another change is another question')
})

test('choosing always in Slack allows the tool from then on', async (t) => {
  const { p, change, changes, next, home, origin } = await fixture(t)
  await change()
  const [question] = slackDMReplies(p, home, [origin], 'T123')
  answerSlackQuestion(p, home, 'T123', [origin], randomUUID(), undefined, always, [question.id])
  const again = next()
  await again({ id: 'VIS-905', state: 'Done' })
  await again({ id: 'VIS-524', state: 'Done' })
  assert.equal(changes.length, 2)
})

test('an allowed change does not run once the Slack pairing is gone', async (t) => {
  const { change, allow, revoke, changes } = await fixture(t)
  allow()
  revoke()
  assert.equal((await change()).outcome, 'denied')
  assert.deepEqual(changes, [])
})

test('a change that went out while the pairing ended is not sent again', async (t) => {
  const { p, change, allow, next, db, changes } = await fixture(t)
  allow()
  const input = { id: 'VIS-905', state: 'Done', revoke: true }
  assert.equal((await change(input)).outcome, 'unknown')
  db.exec("insert into slack_owners values('T123','U123')")
  const again = await next()(input)
  assert.notEqual(again.outcome, 'ok')
  assert.equal(changes.length, 1)
  assert.equal(p.rows('select * from cards').length, 0)
})

for (const text of ['Just look at VIS-905, don’t change anything.', 'Read-only: check VIS-905.'])
  test('an always allowed change still asks after “' + text + '”', async (t) => {
    const { p, change, allow, changes } = await fixture(t, { text })
    allow()
    await change()
    assert.deepEqual(changes, [])
    assert.equal(p.rows("select * from cards where kind='input'").length, 1)
  })

test('“don’t change anything” written while the job runs makes an allowed change ask', async (t) => {
  const { p, c, change, allow, changes } = await fixture(t, { text: 'Move VIS-905 to Done in Linear' })
  allow()
  const { task, thread } = p.one(
    'select w.task,w.thread from conversation_work w join segments s on s.task=w.task where s.id=?',
    c.run,
  )
  const text = 'Actually just look, don’t change anything.'
  const event = randomUUID()
  p.run(
    "insert into events(id,thread,task,author,kind,body,at) values(?,?,null,'owner','text',?,?)",
    event,
    thread,
    JSON.stringify({ text, slackOwnerDM: 1 }),
    Date.now(),
  )
  steerConversationWork(p, thread, task, text, event)
  await change()
  assert.deepEqual(changes, [])
})

test('“don’t change anything” as the answer to another question makes an allowed change ask', async (t) => {
  const { p, c, allow, changes, next, home, origin } = await fixture(t, { text: 'Move VIS-905 to Done in Linear' })
  allow()
  const task = p.one('select t.* from tasks t join segments s on s.task=t.id where s.id=?', c.run)
  p.askOwner(task, 'Is Done the right state?')
  p.finish(task, 'waiting_for_input')
  const [question] = slackDMReplies(p, home, [origin], 'T123')
  const words = 'No, don’t change anything. Just look.'
  answerSlackQuestion(p, home, 'T123', [origin], randomUUID(), undefined, words, [question.id])
  await next()({ id: 'VIS-905', state: 'Done' })
  assert.deepEqual(changes, [])
})

for (const [answer, sent] of [
  ['No. And hold VIS-905 too.', 0],
  ['Do not do this', 1],
] as const)
  test(`after a yes, “${answer}” on another card sends ${sent}`, async (t) => {
    const { p, change, changes, next, home, origin } = await fixture(t)
    await change()
    const [question] = slackDMReplies(p, home, [origin], 'T123')
    answerSlackQuestion(p, home, 'T123', [origin], randomUUID(), undefined, once, [question.id])
    const mine = p.one("select c.* from cards c where c.state='submitted'")
    const { thread } = p.one(
      "select thread from events where author='owner' and json_extract(body,'$.request')=?",
      mine.id,
    )
    const other = randomUUID()
    p.run(
      "insert into cards(id,task,kind,scope,state) values(?,?,'input',?,'submitted')",
      other,
      mine.task,
      JSON.stringify({ question: 'Close VIS-524?', answers: [once, decline] }),
    )
    p.event(thread, null, 'owner', 'text', { text: answer, request: other })
    readPlainly(p, () => verdict('held', answer))
    await next()({ id: 'VIS-905', state: 'Done' })
    assert.equal(changes.length, sent)
  })

test('a change that broke off while it was sent is not sent again', async (t) => {
  const { change, allow, next, changes } = await fixture(t)
  allow()
  const input = { id: 'VIS-905', state: 'Done', broken: true }
  assert.equal((await change(input)).outcome, 'unknown')
  assert.notEqual((await next()(input)).outcome, 'ok')
  assert.equal(changes.length, 1)
})

test('“always” in a read-only job allows that one change and nothing more', async (t) => {
  const { p, change, changes, next, home, origin } = await fixture(t, { text: 'Read-only: check VIS-905.' })
  await change()
  const [question] = slackDMReplies(p, home, [origin], 'T123')
  answerSlackQuestion(p, home, 'T123', [origin], randomUUID(), undefined, always, [question.id])
  await next()({ id: 'VIS-905', state: 'Done' })
  assert.equal(changes.length, 1)
  assert.equal(p.rows('select * from mcp_allowed').length, 0)
})

for (const [answer, decision, sent] of [
  [once, 'held', 0],
  [always, 'held', 0],
  [always, 'approved', 1],
] as const)
  test(`after “${answer}”, later words that read as ${decision} send ${sent}`, async (t) => {
    const { p, change, changes, next, home, origin } = await fixture(t)
    await change()
    const [question] = slackDMReplies(p, home, [origin], 'T123')
    answerSlackQuestion(p, home, 'T123', [origin], randomUUID(), undefined, answer, [question.id])
    const { thread } = p.one(
      "select thread from events where author='owner' and json_extract(body,'$.request') is not null",
    )
    const later = 'Hang on a second.'
    p.event(thread, null, 'owner', 'text', { text: later })
    readPlainly(p, () => (decision === 'held' ? verdict('held', later) : approved(answer)))
    await next()({ id: 'VIS-905', state: 'Done' })
    assert.equal(changes.length, sent)
    assert.equal(p.rows('select * from mcp_allowed').length, 0, 'what came after was only read for this change')
  })

test('a shared-channel receipt cannot authorize anything in Linear even with the same Slack user', async (t) => {
  const { read, change, allow, calls, db } = await fixture(t)
  allow()
  db.exec("update slack_dm_turns set channel='C123'")
  assert.equal((await read()).outcome, 'denied')
  assert.equal((await change()).outcome, 'denied')
  assert.deepEqual(calls, [])
})

test('an expired or disconnected Linear session keeps its normal setup path', async (t) => {
  const { p, read, calls } = await fixture(t)
  assert.equal((await read({ expired: true })).outcome, 'setup_required')
  assert.equal(p.one('select state from mcp_connections').state, 'needs_sign_in')
  p.run("update mcp_connections set state='disconnected'")
  connectionsChanged(p)
  assert.equal((await read()).outcome, 'denied')
  assert.deepEqual(calls, ['mcpCall'])
})
