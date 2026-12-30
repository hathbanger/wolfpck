import { NativeSubscriptionQuotaError } from '../runtime/provider-errors.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { JobBudgetError, Pack } from '../runtime/store.ts'
import { antigravityInputBytes, claudeInputBytes, contextPage, nativeManagedInputBudget } from '../runtime/managed-context.ts'
import { instructions, ownerReplyStyle, roleTitle } from '../runtime/prompts.ts'
import { publicCard } from '../runtime/teammate-profile.ts'
import { catalogTools, describedOnce, dynamicTools, modelSchema, sessionDynamicTools } from '../runtime/toolkit/native-wire.ts'
import { catalog } from '../runtime/toolkit/contracts.ts'
import { metered, recordThreadContext, threadOutgrown, threadRolloverTokens, turnCheckpointLimit, turnInputBudget, turnUsageTracker, type TurnCheckpoint } from '../runtime/model-usage.ts'
import { appServerTaskTurn } from '../runtime/codex-account.ts'
import { IncompleteAccountTurn } from '../runtime/account-errors.ts'
import { codexServer } from '../runtime/codex.ts'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import type { ChildProcess } from 'node:child_process'

const role = 'Be the owner’s first point of contact for product feedback on acme/wolfpack. ' +
  'Take screenshots, bug reports, rough ideas, and “this feels off” seriously. '.repeat(30)

function system() {
  return instructions({
    agent_name: 'Dibs', workshop_owner_choices: 'yes', role_name: role, pack_name: 'Wolfpack',
    membership_id: 'm', root_job_id: 'r', task_id: 't', owner_membership_id: 'm', objective: 'o',
    deliverable: 'd', acceptance_criteria: 'c', effective_capabilities: 'e', authorization_refs: 'a',
    task_state: 'running', authenticated_requester_ref: 'owner', root_budget_counters: '3 calls used',
  }, role)
}

test('the system prompt carries a long role once and drops unfilled record lines', () => {
  const text = system()
  assert.equal(text.split('Take screenshots, bug reports').length - 1, 30)
  assert.match(text, /serving as Be the owner’s first point of contact for product feedback on acme\/wolfpack in the Wolfpack Pack/)
  assert.doesNotMatch(text, /^[A-Z][A-Z ,/-]+: Unspecified$/m)
  assert.match(text, /^CURRENT STATE: running$/m)
  assert.ok(text.length - role.length < 24_000, String(text.length - role.length))
})

test('owner chat carries the shared owner voice and peer replies keep full precision', () => {
  const text = system()
  assert.ok(text.includes(ownerReplyStyle))
  assert.ok(ownerReplyStyle.length < 1_400, String(ownerReplyStyle.length))
  for (const rule of [/“On it\. I’m reading that task first\.”/, /only when something lands, when you need a specific decision or approval \(give the link and any deadline\)/,
    /say once that it only messages when something lands/, /up to about 1,200 characters/, /Keep commit SHAs, receipt and task IDs, tool names and teammate bookkeeping out of the message/,
    /Name a teammate only when the owner needs to know/, /Do not restate the request, narrate checks, reassure or add filler/, /Replies to teammates, handoffs and receipts keep their full precision/])
    assert.match(ownerReplyStyle, rule)
  const peer = instructions({ agent_name: 'Dibs', role_name: 'Reviewer', pack_name: 'Wolfpack', membership_id: 'm', root_job_id: 'r' }, 'Reviewer', true)
  assert.ok(!peer.includes(ownerReplyStyle))
})

test('a role title keeps the first sentence within its limit', () => {
  assert.equal(roleTitle('Triage'), 'Triage')
  assert.equal(roleTitle('Own triage. Then merge.'), 'Own triage')
  assert.ok(roleTitle('word '.repeat(100)).length <= 161)
})

test('teammate cards keep a bounded role summary', () => {
  const card = publicCard({ name: 'Bolt', role: 'Implement issues. ' + 'Read the handoff and verify the repository first. '.repeat(20),
    specialties: 'Builds', ownership: 'PRs', examples: [] } as any)
  assert.ok(card.role.length <= 281, String(card.role.length))
  assert.match(card.role, /^Implement issues\./)
  assert.equal(publicCard({ name: 'Iris', role: 'Review PRs.', specialties: '', ownership: '', examples: [] } as any).role, 'Review PRs.')
})

test('a field a tool repeats deeper in its input is explained once, where it first appears', () => {
  const field = (description: string) => ({ type: 'string', description })
  const input = {
    type: 'object',
    properties: {
      member: field('Who to ask.'),
      tier: field('How much effort.'),
      additional: { type: 'array', items: { type: 'object', properties: { member: field('Who to ask.'), tier: field('Effort for this one only.'), note: field('Extra words.') } } },
    },
  }
  const slim = describedOnce(input)
  const nested = slim.properties.additional.items.properties
  assert.equal(slim.properties.member.description, 'Who to ask.')
  assert.equal(nested.member.description, undefined)
  assert.equal(nested.tier.description, 'Effort for this one only.')
  assert.equal(nested.note.description, 'Extra words.')
  assert.equal(input.properties.additional.items.properties.member.description, 'Who to ask.')
  const consult = catalogTools.find(t => t.name === 'pack_team_consult')!.inputSchema as any
  assert.ok(consult.properties.tier.description)
  assert.equal(consult.properties.additional.items.properties.tier.description, undefined)
  assert.deepEqual(Object.keys(consult.properties.additional.items.properties).filter(name => !(name in consult.properties)), [])
})

test('model-facing tool schemas leave host-checked constraints to the host', () => {
  const wire = JSON.stringify(dynamicTools)
  assert.doesNotMatch(wire, /"\$schema"|"pattern":"|"minLength"|"minItems"/)
  assert.match(wire, /"maxLength"/)
  const ast = catalogTools.find(t => t.name === 'pack_coding_ast_grep')!
  assert.ok((ast.inputSchema as any).properties.pattern, 'a field named pattern survives')
  const full = JSON.stringify(Object.values(catalog).map(t => z.toJSONSchema(t.input)))
  const slim = JSON.stringify(Object.values(catalog).map(t => modelSchema(z.toJSONSchema(t.input))))
  assert.ok(slim.length < full.length * 0.85, `${slim.length} vs ${full.length}`)
  const wireBytes = Buffer.byteLength(wire)
  const legacyBytes = Buffer.byteLength(JSON.stringify(catalogTools))
  assert.ok(wireBytes < 85_000 / 2, String(wireBytes))
  assert.ok(legacyBytes < 85_000, String(legacyBytes))
  assert.doesNotMatch(wire, /pack_team_hire|pack_people_lookup|pack_people_suggest/)
  assert.doesNotMatch(JSON.stringify(catalogTools), /pack_team_hire/)
  assert.ok(sessionDynamicTools({tools: [{id: 'team.hire'}]}).some(tool => tool.name === 'pack_team_hire'))
  assert.ok(sessionDynamicTools({tools: [{id: 'people.lookup'}]}).some(tool => tool.name === 'pack_people_lookup'))
  assert.ok(!catalogTools.some(tool => tool.name === 'pack_wolfplan_report'))
  assert.ok(sessionDynamicTools({tools: [{id: 'wolfplan.report'}]}).some(tool => tool.name === 'pack_wolfplan_report'))
  assert.doesNotMatch(JSON.stringify(catalogTools), /pack_oracle_/)
  assert.deepEqual(sessionDynamicTools({tools: [{id: 'oracle.map'}, {id: 'oracle.change'}, {id: 'oracle.ask'}]}).map(tool=>tool.name),
    ['pack_oracle_map', 'pack_oracle_change', 'pack_oracle_ask'])
  assert.doesNotMatch(wire, /pack_workshop_model_metrics/)
  assert.doesNotMatch(JSON.stringify(catalogTools), /pack_workshop_model_metrics/)
  assert.ok(sessionDynamicTools({tools: [{id: 'workshop.model_metrics'}]}).some(tool => tool.name === 'pack_workshop_model_metrics'))
  assert.doesNotMatch(JSON.stringify(catalogTools), /pack_pages_unpublish/)
  assert.ok(sessionDynamicTools({tools: [{id: 'pages.unpublish'}]}).some(tool => tool.name === 'pack_pages_unpublish'))
  assert.doesNotMatch(wire, /pack_slack_channel/)
  assert.ok(sessionDynamicTools({tools: [{id: 'slack.channel'}]}).some(tool => tool.name === 'pack_slack_channel'))
  assert.doesNotMatch(wire, /pack_work_swarm_/)
  assert.doesNotMatch(JSON.stringify(catalogTools), /pack_work_swarm_/)
  assert.deepEqual(sessionDynamicTools({tools: [
    {id: 'work.swarm_read'}, {id: 'work.swarm_post'}, {id: 'work.swarm_wait'},
  ]}).map(tool=>tool.name), ['pack_work_swarm_read', 'pack_work_swarm_post', 'pack_work_swarm_wait'])
  assert.throws(() => catalog['pages.publish'].input.parse({ title: '\u0001', summary: 'short', sections: [] }))
})

test('a resumed thread past the rollover size starts fresh', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'context-'))
  const p = new Pack(join(root, 'packs'), randomUUID(), 'Context')
  t.after(() => { p.db.close(); rmSync(root, { recursive: true, force: true }) })
  const usage = turnUsageTracker()
  usage.observe({ total: { inputTokens: 30_000, outputTokens: 500, totalTokens: 30_500 }, last: { inputTokens: 30_000, outputTokens: 500, totalTokens: 30_500 } })
  usage.observe({ total: { inputTokens: 81_000, outputTokens: 900, totalTokens: 81_900 }, last: { inputTokens: 51_000, outputTokens: 400, totalTokens: 51_400 } })
  assert.equal(usage.context(), 51_400)
  assert.equal(threadOutgrown(p, 'thread-a'), false)
  recordThreadContext(p, 'thread-a', 20_000)
  assert.equal(threadOutgrown(p, 'thread-a'), false)
  recordThreadContext(p, 'thread-a', usage.context())
  assert.equal(threadOutgrown(p, 'thread-a'), threadRolloverTokens < 51_400)
  assert.equal(threadOutgrown(p, undefined), false)
})

function fakeAppServer(finishAt: number, stray = false, failCompaction = false, says = 'Review posted.') {
  const stdin = new PassThrough(), stdout = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdin, stdout }) as unknown as ChildProcess
  const thread = randomUUID()
  const methods: string[] = []
  const prompts: string[] = []
  let input = 0, turns = 0, work = 0, tool: (() => void) | undefined
  const send = (value: unknown) => stdout.write(JSON.stringify(value) + '\n')
  const notify = (method: string, params: Record<string, unknown>) => send({ method, params: { threadId: thread, ...params } })
  const spend = (turnId: string, tokens: number) => {
    input += tokens
    notify('thread/tokenUsage/updated', { turnId, tokenUsage: {
      total: { inputTokens: input, outputTokens: 0, totalTokens: input }, last: { inputTokens: tokens, outputTokens: 0, totalTokens: tokens } } })
  }
  createInterface({ input: stdin }).on('line', async line => {
    const msg = JSON.parse(line)
    if (!msg.method) { if (msg.id === 900) tool?.(); return }
    if (msg.id === undefined) return
    methods.push(msg.method)
    const reply = (result: unknown) => send({ id: msg.id, result })
    const turnId = 'turn-' + (turns + 1)
    if (msg.method === 'initialize') reply({})
    else if (msg.method === 'thread/start') reply({ thread: { id: thread } })
    else if (msg.method === 'turn/start') {
      turns++
      work++
      prompts.push(msg.params.input[0].text)
      reply({ turn: { id: turnId } })
      notify('turn/started', { turn: { id: turnId } })
      if (work === 1) {
        notify('item/completed', { turnId, item: { type: 'agentMessage', phase: 'commentary', text: 'PR head is abc123. Posting the review next.' } })
        const answered = new Promise<void>(ok => { tool = ok })
        send({ id: 900, method: 'item/tool/call', params: { threadId: thread, turnId, callId: 'call-1', tool: 'pack_github_issue_update', arguments: { action: 'review' } } })
        await answered
      }
      if (work < finishAt) {
        if (stray) notify('item/completed', { turnId, item: { type: 'agentMessage', text: 'Half done.' } })
        spend(turnId, turnInputBudget * 0.6)
        spend(turnId, turnInputBudget * 0.6)
      } else {
        spend(turnId, 30_000)
        if (says) notify('item/completed', { turnId, item: { type: 'agentMessage', phase: 'final_answer', text: says } })
        notify('turn/completed', { turn: { id: turnId, status: 'completed' } })
      }
    } else if (msg.method === 'turn/interrupt') {
      reply({})
      notify('turn/completed', { turn: { id: msg.params.turnId, status: 'interrupted' } })
    } else if (msg.method === 'thread/compact/start') {
      turns++
      reply({})
      notify('turn/started', { turn: { id: turnId } })
      if (failCompaction) {
        notify('turn/completed', { turn: { id: turnId, status: 'failed' } })
        return
      }
      notify('item/completed', { turnId, item: { type: 'contextCompaction', id: 'c' } })
      spend(turnId, 50_000)
      notify('turn/completed', { turn: { id: turnId, status: 'completed' } })
    } else send({ id: msg.id, error: { code: -32601, message: 'unexpected ' + msg.method } })
  })
  const open = (notifyHost: (method: string, params: any) => void, dynamic: (call: any) => Promise<unknown>) =>
    codexServer('unused', '.', '.', [], notifyHost, '.', dynamic, () => ({
      child, stop: () => { stdout.end(); child.emit('exit', 0); child.emit('close', 0) },
    }))
  return { thread, methods, prompts, open }
}

function budgetedTurn(finishAt: number, stray = false, failCompaction = false, says?: string, wordless = false) {
  const fake = fakeAppServer(finishAt, stray, failCompaction, says)
  const executed: { id: string; callId?: string }[] = []
  const checkpoints: TurnCheckpoint[] = []
  const opened: string[] = []
  const result = appServerTaskTurn({
    packDir: '.', owner: 'o', thread: 't', model: 'fixture', system: 's', deadline: Infinity, wordless,
    prompt: 'Review PR #12 and post one review.', signal: new AbortController().signal,
    reserve: () => {}, opened: id => opened.push(id), checkpoint: state => checkpoints.push(state),
    toolkit: { tools: [{ id: 'github.issue_update', description: 'Post', fields: {} }], nonce: 'n',
      call: async (id: string, _args: unknown, callId?: string) => {
        executed.push({ id, callId })
        return { id: 'receipt-7', outcome: 'ok', summary: 'Posted the review on PR #12.', data: null, next: null }
      } } as any,
  }, { opts: {}, open: fake.open })
  return { fake, executed, checkpoints, opened, result }
}

test('a Codex turn past its input budget compacts once and finishes without repeating its writes', async () => {
  const { fake, executed, checkpoints, opened, result } = budgetedTurn(2)
  const reply = await result
  assert.equal(reply.text, 'Review posted.')
  assert.equal(reply.id, fake.thread)
  assert.deepEqual(opened, [fake.thread])
  assert.deepEqual(fake.methods, ['initialize', 'thread/start', 'turn/start', 'turn/interrupt', 'thread/compact/start', 'turn/start'])
  assert.deepEqual(executed, [{ id: 'github.issue_update', callId: 'call-1' }])
  assert.deepEqual(checkpoints, [{ thread: fake.thread, checkpoint: 1, input: turnInputBudget * 1.2, budget: turnInputBudget, operations: 1 }])
  const resume = fake.prompts[1]
  assert.match(resume, /Review PR #12 and post one review\./)
  assert.match(resume, /PR head is abc123\. Posting the review next\./)
  assert.match(resume, /github\.issue_update: ok \(receipt receipt-7\) — Posted the review on PR #12\./)
  assert.match(resume, /do not run a completed write again/)
  assert.equal(reply.usage?.input, turnInputBudget * 1.2 + 80_000)
  assert.equal(reply.context, 30_000)
})

test('a failed compaction never announces that the task is continuing from a checkpoint', async () => {
  const { checkpoints, result } = budgetedTurn(2, false, true)
  await assert.rejects(result, /could not compact/)
  assert.deepEqual(checkpoints, [])
})

test('a completed Codex turn without a reply is an error, unless the job settles that itself', async () => {
  await assert.rejects(budgetedTurn(1, false, false, '').result, IncompleteAccountTurn)
  assert.equal((await budgetedTurn(1, false, false, '', true).result).text, '')
})

test('an interrupted turn never returns its partial text as the answer', async () => {
  const { fake, executed, result } = budgetedTurn(2, true)
  const reply = await result
  assert.equal(reply.text, 'Review posted.')
  assert.deepEqual(fake.methods, ['initialize', 'thread/start', 'turn/start', 'turn/interrupt', 'thread/compact/start', 'turn/start'])
  assert.equal(executed.length, 1)
})

test('a Codex turn that keeps overrunning stops after its last checkpoint and carries its usage', async () => {
  const { fake, executed, checkpoints, result } = budgetedTurn(Infinity)
  const error = await result.then(() => undefined, (e: unknown) => e)
  assert.ok(error instanceof IncompleteAccountTurn)
  assert.match(error.message, /input tokens across 3 checkpoints/)
  assert.equal(checkpoints.length, turnCheckpointLimit)
  assert.equal(fake.methods.filter(m => m === 'thread/compact/start').length, turnCheckpointLimit)
  assert.equal(fake.methods.filter(m => m === 'turn/interrupt').length, turnCheckpointLimit + 1)
  assert.match(fake.prompts.at(-1)!, /final checkpoint/)
  assert.equal(executed.length, 1)
  assert.ok(((error as { usage?: { input: number } }).usage?.input ?? 0) > turnInputBudget * turnCheckpointLimit)
})

test('native context admits required long evidence within the real provider envelope', () => {
  assert.equal(nativeManagedInputBudget(undefined, 20_000, 55_000), 32_000)
  assert.equal(nativeManagedInputBudget(claudeInputBytes, 20_000, 55_000), 59_000)
  assert.equal(nativeManagedInputBudget(antigravityInputBytes, 40_000, 55_000), antigravityInputBytes - 48_000)
  assert.equal(nativeManagedInputBudget(antigravityInputBytes, 20_000, 1_000), 32_000)
})

test('large scoped pages preserve exact unicode and reduce read calls', () => {
  const text = 'x'.repeat(999) + '😀' + '界'.repeat(16_000)
  const recover = (size: number) => {
    let next: number | null = 0, assembled = '', calls = 0
    do {
      const page = contextPage(text, next!, size)
      assembled += page.text
      next = page.next
      calls++
    } while (next !== null)
    assert.equal(assembled, text)
    return calls
  }
  assert.equal(recover(1000), 18)
  assert.equal(recover(8000), 3)
  assert.deepEqual(contextPage('😀x', 0, 1), {text:'😀', next:2})
})

test('a requested Codex stop during an RPC preserves usage and differs from a disconnect', async t => {
  const root = mkdtempSync(join(tmpdir(), 'stop-rpc-'))
  const p = new Pack(join(root, 'packs'), randomUUID(), 'Stop')
  t.after(() => { p.db.close(); rmSync(root, { recursive: true, force: true }) })
  for (const mode of ['disconnect', 'stop', 'stop after usage', 'usage during shutdown', 'budget']) {
    const control = new AbortController()
    const stdin = new PassThrough(), stdout = new PassThrough()
    const child = Object.assign(new EventEmitter(), { stdin, stdout }) as unknown as ChildProcess
    const threadId = randomUUID()
    const send = (value: unknown) => stdout.write(JSON.stringify(value) + '\n')
    const reportUsage = () => {
      const total = { inputTokens: 90, outputTokens: 10, totalTokens: 100 }
      send({ method:'thread/tokenUsage/updated', params:{ threadId, turnId:'t', tokenUsage:{ total, last:total } } })
    }
    const exit = () => {
      child.emit('exit', 1)
      setImmediate(() => {
        if (mode === 'usage during shutdown') reportUsage()
        stdout.end()
        child.emit('close', 1)
      })
    }
    createInterface({ input: stdin }).on('line', line => {
      const { id, method } = JSON.parse(line)
      if (id === undefined) return
      if (method === 'initialize') return send({ id, result: {} })
      if (method === 'thread/start') return send({ id, result: { thread: { id: threadId } } })
      send({ method:'turn/started', params:{ threadId, turn:{id:'t'} } })
      if (mode === 'stop after usage' || mode === 'budget') reportUsage()
      setImmediate(() => mode === 'disconnect' ? exit() : control.abort(mode === 'budget' ? new JobBudgetError() : undefined))
    })
    const run = metered(p, {surface:'task', provider:'codex-account', model:'fixture'}, () => appServerTaskTurn({
      packDir: '.', owner: 'o', thread: 't', model: 'fixture', system: 's', deadline: Infinity, prompt: 'Fixture.',
      signal: AbortSignal.any([control.signal]), reserve: () => {}, opened: () => {},
      toolkit: { tools: [], nonce: 'n', call: async () => { throw Error('unused') } } as any,
    }, { opts: {}, open: (notify, dynamic) => codexServer('unused', '.', '.', [], notify, '.', dynamic, () => ({
      child, stop: () => { if (mode !== 'disconnect') exit() },
    })) }))
    if (mode === 'disconnect') await assert.rejects(run, /Codex disconnected/)
    else {
      await assert.rejects(run, (error: Error) => {
        assert.equal(error.cause, control.signal.reason)
        return mode === 'budget' ? error instanceof JobBudgetError : error.name === 'AbortError'
      })
      assert.equal(Object.hasOwn(control.signal.reason, 'usage'), false)
    }
  }
  assert.deepEqual(p.rows('select outcome,total,measured from model_usage order by rowid').map(r => [r.outcome,r.total,r.measured]),
    [['failed',0,0],['stopped',0,0],['stopped',100,1],['stopped',100,1],['failed',100,1]])
})

test('a Codex limit is recognized from its error code when the usage windows arrive blank', async () => {
  const reset = Math.floor(Date.now() / 1000) + 86_400
  const attempt = (codexErrorInfo: string) => {
    const stdin = new PassThrough(), stdout = new PassThrough()
    const child = Object.assign(new EventEmitter(), { stdin, stdout }) as unknown as ChildProcess
    const threadId = randomUUID()
    const send = (value: unknown) => stdout.write(JSON.stringify(value) + '\n')
    createInterface({ input: stdin }).on('line', line => {
      const msg = JSON.parse(line)
      if (msg.id === undefined || !msg.method) return
      const reply = (result: unknown) => send({ id: msg.id, result })
      if (msg.method === 'thread/start') reply({ thread: { id: threadId } })
      else if (msg.method === 'account/rateLimits/read') reply({ rateLimits: { primary: { usedPercent: 100, windowDurationMins: 10_080, resetsAt: reset }, secondary: null } })
      else if (msg.method === 'turn/start') {
        reply({ turn: { id: 'turn-1' } })
        send({ method: 'turn/started', params: { threadId, turn: { id: 'turn-1' } } })
        send({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'premium', primary: null, secondary: null } } })
        send({ method: 'turn/completed', params: { threadId, turn: { id: 'turn-1', status: 'failed', error: { message: 'fixture', codexErrorInfo } } } })
      } else reply({})
    })
    return appServerTaskTurn({
      packDir: '.', owner: 'o', thread: 't', model: 'fixture', system: 's', deadline: Infinity, prompt: 'Fixture.',
      signal: new AbortController().signal, reserve: () => {}, opened: () => {},
      toolkit: { tools: [], nonce: 'n', call: async () => { throw Error('unused') } } as any,
    }, { opts: {}, open: (notify, dynamic) => codexServer('unused', '.', '.', [], notify, '.', dynamic, () => ({
      child, stop: () => { stdout.end(); child.emit('exit', 0); child.emit('close', 0) },
    })) })
  }
  await assert.rejects(attempt('usageLimitExceeded'), (error: unknown) =>
    error instanceof NativeSubscriptionQuotaError && error.provider === 'codex-account' && error.resetsAt === reset)
  await assert.rejects(attempt('serverOverloaded'), (error: unknown) =>
    error instanceof IncompleteAccountTurn && !(error instanceof NativeSubscriptionQuotaError))
})
