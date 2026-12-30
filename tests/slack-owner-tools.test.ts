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
import { Pack } from '../runtime/store.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { agentPrincipal, bindDiagnostics } from '../runtime/toolkit/host.ts'
import { projectLookup } from '../runtime/toolkit/project.ts'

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
  const revoke = () => db.exec('delete from slack_owners')
  bindDiagnostics(async (op, args) => {
    calls.push(op)
    assert.equal(args.pack, p.id)
    if (op === 'mcpTools') return { tools: listed(false) }
    assert.equal(op, 'mcpCall')
    assert.equal(args.tool, 'ListIssues')
    if (args.arguments.revoke) revoke()
    if (args.arguments.expired) return { failure: 'sign_in' }
    return { result: { content: [{ type: 'text', text: 'VIS-123' }] } }
  })
  const kit = accountToolkit(p, c, new AbortController().signal)
  return { p, c, kit, calls, root, revoke, db, read: (input = {}) => kit.call('tools.call', { tool: list, input }) }
}

test('the paired owner DM can discover and read the Pack’s Linear issues, without granting writes', async (t) => {
  const { kit, calls, read, p, c } = await fixture(t)
  const found = await kit.call('tools.find', { query: 'Linear issues' })
  assert.equal(found.outcome, 'ok')
  assert.match(found.summary, /^Found linear-1234\.listissues\b/)
  const access = await kit.call('tools.find', { query: 'Linear MCP' })
  assert.match(access.summary, /^Found linear-1234\.listissues\b/)
  assert(!kit.tools.some((t) => t.id === write || t.id === 'mcp.connect'))
  const result = await read()
  assert.equal(result.outcome, 'ok', result.summary)
  assert.match(JSON.stringify(result.data), /VIS-123/)
  assert.equal((await kit.call(write, {})).outcome, 'denied')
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
  ['different server named Linear', { url: 'https://example.test/mcp' }],
] as const)
  test(name + ' never receives Linear tools', async (t) => {
    const { kit, read, calls } = await fixture(t, options)
    assert(!kit.tools.some((t) => t.id === list))
    assert.equal((await read()).outcome, 'denied')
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

test('a refreshed tool that can now write cannot be called from Slack', async (t) => {
  const { p, read, calls } = await fixture(t)
  p.run('update mcp_connections set checked=0')
  assert.equal((await read()).outcome, 'denied')
  assert.deepEqual(calls, ['mcpTools'])
  assert.equal(p.rows('select * from mcp_approvals').length, 0)
})

test('a shared-channel receipt cannot authorize a Linear read even with the same Slack user', async (t) => {
  const { read, calls, db } = await fixture(t)
  db.exec("update slack_dm_turns set channel='C123'")
  assert.equal((await read()).outcome, 'denied')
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
