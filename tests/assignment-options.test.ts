import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { appServerTaskTurn } from '../runtime/codex-account.ts'
import { Engine } from '../runtime/engine.ts'
import { accountToolkit, piToolkit } from '../runtime/toolkit/adapters.ts'
import type { Principal, Row } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, checkCommandSource } from '../runtime/toolkit/host.ts'
import { sessionDynamicTools } from '../runtime/toolkit/native-wire.ts'
import { tempPack } from './fixtures/pack.ts'

const url = 'https://github.com/example/project/issues/7'
const pr = 'https://github.com/example/project/pull/12'
const head = 'a'.repeat(40)
const inspect = ['inspect']
const review = [...inspect, 'check']
const repair = [...review, 'update']

test('discovery, direct, and registered tools agree with each assignment and preserve owner options', async (t) => {
  const { p, threads } = tempPack(t, { agents: ['Lead', 'Scout'] })
  p.message(threads.Lead, 'Investigate the sidebar report.')
  const task = p.claim()!,
    run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, task.thread, task.id)
  const principal = agentPrincipal(p, task, run, [
    { id: p.one('select owner from threads where id=?', threads.Scout).owner, name: 'Scout' },
  ])
  const restricted = { privateAccess: false, workspaceAssignment: false }
  const build = { ...restricted, issueBuild: { url, task: 'job', repository: 'example/project', base: 'main' } }
  const care = { care: { watch: 'w', task: 'j', url: pr } }
  const readOnly = { readOnlyScope: 'task' as const, readOnlyTask: true }
  const dependency = { ...restricted, workHandoff: true }
  const signal = new AbortController().signal
  async function options(fields: Partial<Principal>, id: string, field: string, expected: string[]) {
    const c = { ...principal, ...fields }
    const kit = accountToolkit(p, c, signal, () => {})
    const found = await kit.call('tools.find', { tools: [id] })
    const listing = await kit.call('toolkit.list', { operation: id })
    const schema = (found.data as Row)?.tools?.find((item: Row) => item.id === id)?.input
    assert.ok(schema, id + ' missing from discovery')
    assert.deepEqual((listing.data as Row)?.tools?.find((item: Row) => item.id === id)?.input, schema, listing.summary)
    const name = 'pack_' + id.replaceAll('.', '_')
    const native = sessionDynamicTools(kit, new Set([name]))[0]
    const direct = piToolkit(p, c, signal, () => {}).find((tool) => tool.name === name)
    const views = [schema.properties, kit.tools.find((tool) => tool.id === id)?.fields, native?.inputSchema.properties]
    if (direct) views.push((direct.parameters as Row).properties)
    for (const view of views) assert.deepEqual((view as Row)?.[field]?.enum, expected, id + ' ' + field)
    return { kit, schema, c }
  }
  const check = await options({ ...restricted, ...readOnly }, 'computer.run', 'location', ['inputs'])
  assert.equal(checkCommandSource(p, check.c, 'computer.run', {}).useWorkspace, false)
  assert.equal(
    (
      await check.kit.call('tools.call', {
        tool: 'computer.run',
        input: { command: 'pwd', args: [], location: 'workspace' },
      })
    ).outcome,
    'denied',
  )
  const issue = await options(build, 'github.issue_update', 'action', ['inspect', 'comment'])
  for (const input of [
    { action: 'close', target: url },
    { action: 'comment', target: url + '0', body: 'Elsewhere' },
  ]) {
    const refused = await issue.kit.call('tools.call', { tool: 'github.issue_update', input })
    assert.equal(refused.outcome, 'denied', refused.summary)
  }
  await options({ ...build, ...readOnly }, 'github.issue_update', 'action', inspect)
  await options(care, 'github.issue_update', 'action', ['inspect', 'diff', 'comment', 'resolve_thread'])
  await options(care, 'github.pull_request', 'action', repair)
  const reviewed = await options({ batchReview: { url: pr, head } }, 'github.pull_request', 'action', review)
  assert.deepEqual(reviewed.schema.properties.target.enum, [pr])
  assert.deepEqual(reviewed.schema.properties.revision.enum, [head])
  assert.ok(!reviewed.schema.properties.edits)
  const alias = await options({ batchReview: { url: pr, head } }, 'github.pr_check', 'revision', [head])
  assert.ok(alias.schema.required.includes('target'))
  assert.ok(!alias.schema.properties.reuseDraft)
  assert.ok(!alias.kit.tools.some((t) => t.id === 'github.pr_update' || t.id === 'github.pr_open'))
  const limited = await options(readOnly, 'team.consult', 'mode', ['ask', 'assign'])
  for (const fields of [limited.schema.properties, limited.schema.properties.additional.items.properties]) {
    assert.ok(!fields.focus.enum.includes('implement'))
    assert.ok(!fields.reviewTarget)
  }
  await options({ batchRepair: { url: pr, head } }, 'github.pull_request', 'action', repair)
  const worker = await options(dependency, 'team.consult', 'mode', ['ask'])
  assert.ok(worker.schema.required.includes('member'))
  assert.ok(!worker.schema.properties.additional)
  const builder = await options(build, 'team.consult', 'focus', ['revision', 'fact', 'constraint', 'review'])
  assert.ok(!builder.schema.properties.issueTarget)
  const owner = await options({}, 'computer.run', 'location', ['workspace', 'inputs'])
  assert.ok(owner.c.privateAccess)
  await options({}, 'github.pull_request', 'action', ['inspect', 'check', 'open', 'update'])
  const consult = await owner.kit.call('tools.find', { tools: ['team.consult', 'github.issue_update'] })
  const tools = (consult.data as Row).tools
  assert.ok(tools.find((item: Row) => item.id === 'team.consult').input.properties.focus.enum.includes('implement'))
  assert.ok(tools.find((item: Row) => item.id === 'github.issue_update').input.properties.action.enum.includes('close'))
})

test('the account app server refreshes changed options on the same task and resumes an unchanged registration', async (t) => {
  const { p, threads } = tempPack(t, {
    agents: ['Lead', 'Scout'],
    binding: { provider: 'codex-account', model: 'fixture' },
  })
  const task = p.message(threads.Lead, 'Investigate the sidebar report.')
  const root = p.one('select root from tasks where id=?', task).root
  const received: string[][] = []
  const calls: string[] = []
  const engine = new Engine(
    new Set([p]),
    async () => {
      throw Error('Unexpected broker call')
    },
    undefined,
    {
      available: () => true,
      turn: async (input) => {
        const threadId = input.prior ?? randomUUID()
        return appServerTaskTurn(input, {
          opts: {},
          open: (notify) => ({
            init: async () => {},
            close: async () => null,
            exited: new Promise<number>(() => {}),
            async rpc(method, args) {
              if (method === 'thread/start' || method === 'thread/resume') {
                calls.push(method)
                if (method === 'thread/start') {
                  const tools = (args as Row).dynamicTools
                  const issue = tools.find((item: Row) => item.name === 'pack_github_issue_update')
                  received.push(issue.inputSchema.properties.action.enum)
                }
                return { thread: { id: threadId } }
              }
              assert.equal(method, 'turn/start')
              const turnId = randomUUID()
              notify('turn/started', { threadId, turn: { id: turnId } })
              notify('item/completed', {
                threadId,
                turnId,
                item: { type: 'agentMessage', text: 'Checked the sidebar report.' },
              })
              notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
              return {}
            },
          }),
        })
      },
    },
  )
  for (const scope of [null, 'task', 'task', null]) {
    if (calls.length) {
      p.run("update tasks set state='blocked' where id=?", task)
      p.run('update roots set read_only_scope=? where id=?', scope, root)
      p.retry(task)
    }
    const job = p.claim()!
    assert.equal(job.id, task)
    await engine.run(p, job, new AbortController())
    assert.equal(
      p.one('select state from tasks where id=?', task).state,
      'completed',
      JSON.stringify(p.rows("select body from events where task=? and kind='error'", task)),
    )
  }
  assert.deepEqual(calls, ['thread/start', 'thread/start', 'thread/resume', 'thread/start'])
  assert.ok(received[0].includes('close'))
  assert.deepEqual(received[1], ['inspect', 'diff'])
  assert.deepEqual(received[2], received[0])
})
