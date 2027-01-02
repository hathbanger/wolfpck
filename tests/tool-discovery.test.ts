import test from 'node:test'
import assert from 'node:assert/strict'
import { beginInvocation, settleInvocation } from '../runtime/toolkit/invocation.ts'
import { randomUUID } from 'node:crypto'
import { validateToolArguments, type Tool } from '@earendil-works/pi-ai'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { access, agentPrincipal, invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import { rememberReviewTarget } from '../runtime/pr-review-handoff.ts'
import { accountToolkit, piToolkit, taskDirectTools } from '../runtime/toolkit/adapters.ts'
import { catalog } from '../runtime/toolkit/contracts.ts'
import { coreTools, dynamicTools, modelSchema, registered, sessionDynamicTools, toolCall, toolFind, toolSurface } from '../runtime/toolkit/native-wire.ts'
import { recordThreadSurface, threadSurface } from '../runtime/model-usage.ts'
import type { Principal } from '../runtime/toolkit/contracts.ts'

type Row = Record<string, any>

function setup(input = 'Look around the Pack') {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-discovery-')))
  const packs = join(base, 'packs')
  mkdirSync(packs, { recursive: true })
  const p = new Pack(packs, randomUUID(), 'North')
  const thread = p.agent('Alice', 'Designer', 'W', { provider: 'ollama', model: 'qwen3:8b' })
  const member = p.one('select owner from threads where id=?', thread).owner as string
  p.tx(() => p.message(thread, input))
  const task = p.claim()!
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, thread, task.id)
  const principal = agentPrincipal(p, task, run)
  return { p, member, principal, close: () => { p.db.close(); rmSync(base, { recursive: true, force: true }) } }
}

const meta = new Set([toolFind, toolCall])
const signal = () => new AbortController().signal

function reachable(principal: Principal, p: Pack) {
  const kit = accountToolkit(p, principal, signal())
  const available = kit.tools.map(t => t.id).filter(id => !meta.has(id))
  const exposed = new Set(sessionDynamicTools(kit).map(spec => registered(spec.name)))
  return { kit, available, exposed }
}

test('a broad session exposes core tools directly and reaches every other available tool through discovery', async (t) => {
  const { p, principal, close } = setup()
  t.after(close)
  const { kit, available, exposed } = reachable(principal, p)
  assert.ok(available.length > 20, String(available.length))
  assert.ok(exposed.has(toolFind) && exposed.has(toolCall))
  assert.ok(!exposed.has('pages.list'))
  for (const id of exposed) assert.ok(meta.has(id) || coreTools.has(id) || id.startsWith('council.') || available.includes(id))
  assert.ok([...exposed].every(id => meta.has(id) || available.includes(id)), 'nothing unavailable is exposed')

  const listing = await kit.call(toolFind, {})
  assert.equal(listing.outcome, 'ok')
  const index = (listing.data as Row).index.map((x: Row) => x.id)
  assert.deepEqual(new Set(index), new Set(available))

  const found = await kit.call(toolFind, { tools: ['pages.list'], query: 'publish a page' })
  const tools = (found.data as Row).tools as Row[]
  assert.equal(tools[0].id, 'pages.list')
  assert.equal(tools[0].direct, false)
  assert.ok(tools[0].input.properties)
  assert.ok(tools.some(x => x.id === 'pages.publish'))

  const before = p.one("select count(*) n from kit_activity where tool='pages.list'").n
  const viaCall = await kit.call(toolCall, { tool: 'pages.list', input: {} })
  assert.equal(viaCall.outcome, 'ok', viaCall.summary)
  assert.equal(p.one("select count(*) n from kit_activity where tool='pages.list'").n, before + 1)
  assert.equal(p.one("select count(*) n from kit_activity where tool like 'tools.%'").n, 0)

  const legacy = await kit.call('pages.list', {})
  assert.equal(legacy.outcome, 'ok', 'a resumed thread that persisted the full catalog still dispatches by name')

  const prefixed = await kit.call(toolCall, { tool: 'pack_pages_list', input: {} })
  assert.equal(prefixed.outcome, 'ok')
  const unknown = await kit.call(toolCall, { tool: 'pages.delete', input: {} })
  assert.equal(unknown.outcome, 'denied')
  assert.match(unknown.summary, /tools\.find/)
})

test('revoked grants and narrow contexts are neither advertised nor callable through discovery', async (t) => {
  const { p, member, principal, close } = setup()
  t.after(close)
  p.run('insert into kit_denials(member,resource) values(?,?)', member, 'pages.list')
  const { kit, available } = reachable(principal, p)
  assert.ok(!available.includes('pages.list'))
  const found = await kit.call(toolFind, { tools: ['pages.list'] })
  assert.ok(!((found.data as Row).tools as Row[]).some(x => x.id === 'pages.list'))
  assert.match(found.summary, /Unavailable on this turn: pages\.list/)
  const recorded = () => p.rows('select k.tool,k.outcome,r.code from kit_activity k left join toolkit_refusals r on r.invocation=k.id').map((row) => ({ ...row }))
  assert.deepEqual(recorded(), [])
  assert.equal((await kit.call(toolCall, { tool: 'pages.list', input: {} })).outcome, 'denied')
  assert.deepEqual(recorded(), [{ tool: 'pages.list', outcome: 'denied', code: 'member_off' }], 'only the refusal is recorded')

  const contexts: [string, Principal][] = [
    ['goal recipient', { ...principal, goalRecipient: true } as Principal],
    ['care', { ...principal, care: { watch: 'w', url: 'https://github.com/example/demo/pull/1', task: 't' } } as Principal],
    ['guest read', { ...principal, telegramGuestLevel: 'read' } as Principal],
    ['shared', { ...principal, privateAccess: false } as Principal],
    ['delegate', { ...principal, workHandoff: true, scheduled: true } as Principal],
  ]
  for (const [name, c] of contexts) {
    const { kit, available, exposed } = reachable(c, p)
    const listed = ((await kit.call(toolFind, {})).data as Row).index.map((x: Row) => x.id)
    assert.deepEqual(new Set(listed), new Set(available), name + ' lists exactly its available tools')
    for (const id of available) assert.ok(exposed.has(id as never) || exposed.has(toolCall), name + ' keeps ' + id)
    for (const id of exposed) assert.ok(meta.has(id) || (available as string[]).includes(id), name + ' does not expose ' + id)
    if (available.length <= 20) assert.deepEqual(new Set([...exposed].filter(id => !meta.has(id))), new Set(available), name + ' exposes every tool directly')
  }
})

test('exact unavailable tool discovery provides actionable readiness without dispatch or exposing schemas', async (t) => {
  const { p, member, principal, close } = setup()
  t.after(close)
  p.run('insert into kit_denials(member,resource) values(?,?)', member, 'pages.list')
  p.run('insert into kit_disabled(tool) values(?)', 'pages.publish')
  const { kit } = reachable(principal, p)
  const before = p.one('select count(*) n from kit_activity').n
  const found = await kit.call(toolFind, { query: 'pack_pages_list', tools: ['pages.publish', 'gog.drive', 'pages.missing'] })
  const data = found.data as Row
  assert.deepEqual(data.missing, ['pages.publish', 'gog.drive', 'pages.missing', 'pages_list'])
  assert.deepEqual(data.tools, [])
  const reasons = Object.fromEntries(data.unavailable.map((entry: Row) => [entry.id, entry]))
  assert.equal(reasons['pages.list'].reason, 'grant')
  assert.match(reasons['pages.list'].detail, /participant.*lacks the pages.list grant/)
  assert.match(reasons['pages.publish'].detail, /disabled for this Pack/)
  assert.equal(reasons['gog.drive'].outcome, 'setup_required')
  assert.match(reasons['gog.drive'].detail, /Connect this integration/)
  assert.equal(reasons['pages.missing'].reason, 'unknown')
  assert.ok(data.unavailable.every((entry: Row) => !entry.input && !entry.schema))
  const setupNeeded = await kit.call(toolCall, { tool: 'gog.drive', input: {} })
  assert.equal(setupNeeded.outcome, 'setup_required')
  const denied = await kit.call(toolCall, { tool: 'pages.list', input: {} })
  assert.equal(denied.outcome, 'denied')
  assert.equal((denied.data as Row).reason, 'grant')
  assert.deepEqual(
    p.rows('select tool,outcome from kit_activity order by rowid').map(({ tool, outcome }) => [tool, outcome]),
    [['gog.drive', 'setup_required'], ['pages.list', 'denied']],
    'the two calls are recorded as refused, and no tool runs',
  )
  const managed = piToolkit(p, principal, signal()).find(tool => tool.name === 'pack_tools_find')!
  const response = await managed.execute('find-denied', { tools: ['pages.list'] }, undefined, undefined, {} as never)
  const managedData = JSON.parse((response.content[0] as { text: string }).text).data
  assert.equal(managedData.unavailable[0].reason, 'grant')
  assert.equal(p.one('select count(*) n from kit_activity').n, before + 2, 'looking a tool up records nothing')
})

test('split PR tools fix their action and retain the original grant', async (t) => {
  const { p, member, principal, close } = setup()
  t.after(close)
  const { kit } = reachable(principal, p)
  const ids = ['github.pr_inspect', 'github.pr_check', 'github.pr_open', 'github.pr_update']
  const found = (await kit.call(toolFind, { tools: ids })).data as Row
  assert.deepEqual(new Set(found.tools.map((entry: Row) => entry.id)), new Set(ids))
  for (const entry of found.tools) assert.equal(entry.input.properties.action, undefined)
  const wrongAction = await invoke(p, principal, 'github.pr_inspect', { action: 'open' })
  assert.notEqual(wrongAction.outcome, 'ok')
  assert.match(wrongAction.summary, /unexpected fields/)
  const preflight = await kit.call('toolkit.check', { tool: 'github.pr_inspect', input: { action: 'open' } })
  assert.equal((preflight.data as Row).status, 'needs_input')
  p.run('insert into kit_denials(member,resource) values(?,?)', member, 'github.pull_request')
  for (const id of ids) {
    const denied = await kit.call(toolCall, { tool: id, input: {} })
    assert.equal(denied.outcome, 'denied', denied.summary)
  }
})

test('split PR tools record the same public action as the tool they replace', (t) => {
  const { p, principal, close } = setup()
  t.after(close)
  const effect = (interfaceTool: string, input: Row) => {
    const inv = beginInvocation(
      {
        p,
        c: principal,
        tool: 'github.pull_request' as any,
        interfaceTool: interfaceTool as any,
        input,
        signal: new AbortController().signal,
        token: undefined,
      } as Parameters<typeof beginInvocation>[0],
      100,
    )
    settleInvocation(inv)
    return p.rows('select effect from outside_effects where invocation=?', inv.key)[0]?.effect
  }
  assert.equal(effect('github.pull_request', { action: 'update' }), 'publish')
  assert.equal(effect('github.pr_open', {}), 'publish')
  assert.equal(effect('github.pr_update', {}), 'publish')
  assert.equal(effect('github.pr_inspect', {}), undefined)
  assert.equal(effect('github.pr_check', {}), undefined)
})

test('PR review discovery, arguments and preflight share the assigned action, PR and head', async (t) => {
  const url = 'https://github.com/example/demo/pull/7'
  const head = 'a'.repeat(40)
  const { p, principal, close } = setup('Please have Bob post a formal GitHub review on '+url+'.')
  t.after(close)
  const thread = p.agent('Bob','Reviewer','R',{provider:'ollama',model:'fixture'})
  const bob = p.one('select owner from threads where id=?',thread).owner
  const leadTask = p.one('select t.* from tasks t join segments s on s.task=t.id where s.id=?',principal.run)
  const lead = agentPrincipal(p,leadTask,principal.run,[{id:bob,name:'Bob'}])
  rememberReviewTarget(p,lead,url,head,false,false)
  const sent = await invoke(p,lead,'team.consult',{member:'Bob',topic:'post a formal GitHub review',focus:'review',reviewTarget:url})
  assert.equal(sent.outcome,'ok',sent.summary)
  const child = (sent.data as Row).child
  const envelope = JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=?",child).body)
  p.receive(bob,p.one('select peer from agents where id=?',lead.member).peer,envelope)
  const peer = p.claim()!
  assert.equal(peer.id,child)
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,peer.thread,child)
  const reviewer = agentPrincipal(p,peer,run)
  assert.deepEqual({...reviewer.prReview},{child,url,head})
  const kit = accountToolkit(p, reviewer, signal())
  const tool = 'github.issue_update'
  const found = await kit.call(toolFind, { tools:[tool] })
  const input = ((found.data as Row).tools as Row[])[0].input
  const list = () => kit.call('toolkit.list',{operation:tool})
  const listed = (await list()).data as Row
  assert.deepEqual(listed.tools.find((entry:Row)=>entry.id===tool).input,input)
  assert.deepEqual(kit.tools.find(entry=>entry.id===tool)?.fields,modelSchema(input,true).properties)
  assert.deepEqual(input.properties.action.enum, ['diff','review'])
  assert.deepEqual(input.properties.target.enum, [url])
  assert.deepEqual(input.properties.revision.enum, [head])
  assert.deepEqual(new Set(input.required),new Set(['action','target','revision']))

  const check = (args:Row) => kit.call('toolkit.check',{tool,input:args})
  assert.equal(((await check({action:'diff',target:url,revision:head})).data as Row).status,'available')
  const review = {action:'review',verdict:'ready',target:url,revision:head,body:'Verified the assigned revision.'}
  const unread = await check(review)
  assert.equal((unread.data as Row).status,'failed')
  assert.match(unread.summary,/last page/)
  const deniedReview = await kit.call(toolCall,{tool,input:review})
  assert.equal(deniedReview.outcome,'failed')
  assert.equal(deniedReview.summary,unread.summary)
  p.run('update consultation_pr_reviews set base=?,diff_page=0,diff_offset=0 where child=?','b'.repeat(40),child)
  assert.equal(((await check(review)).data as Row).status,'available')
  for (const args of [
    {action:'inspect',target:url,revision:head},
    {action:'diff',target:url.replace('/7','/8'),revision:head},
    {action:'review',target:url,revision:'b'.repeat(40)},
    {action:'review',target:url+'#pullrequestreview-1',revision:head},
    {action:'diff',target:url},
  ]) {
    const preflight = await check(args)
    const dispatch = await kit.call(toolCall,{tool,input:args})
    assert.equal((preflight.data as Row).status,'denied')
    assert.equal(dispatch.outcome,'denied')
    // Repeated refusals add advice after the same explanation.
    assert.ok(dispatch.summary.startsWith(preflight.summary), dispatch.summary)
  }

  await toolkitCommand(p,'toolkitAccess',{member:reviewer.member,resource:tool,enabled:false})
  const revoked = await list()
  assert.equal(revoked.outcome,'ok',revoked.summary)
  assert.ok(!(revoked.data as Row).tools.some((entry:Row)=>entry.id===tool))
  const args = {action:'diff',target:url,revision:head}
  assert.equal(((await check(args)).data as Row).category,'grant')
  assert.equal((await kit.call(toolCall,{tool,input:args})).outcome,'denied')
})

test('the Pi adapter exposes the same direct set and runs discovered tools', async (t) => {
  const { p, principal, close } = setup()
  t.after(close)
  const tools = piToolkit(p, principal, signal())
  const names = new Set(tools.map(x => x.name))
  assert.ok(names.has('pack_tools_find') && names.has('pack_tools_call') && !names.has('pack_pages_list'))
  const call = tools.find(x => x.name === 'pack_tools_call')!
  const response = await call.execute(randomUUID(), { tool: 'pages.list', input: {} }, undefined, undefined, {} as never)
  const packet = response.content[0]
  assert.equal(JSON.parse(packet.type === 'text' ? packet.text : '').outcome, 'ok')
})

test('teammate identity inputs agree across direct tools, exact and ranked discovery, and the host', async t => {
  const {p,principal,close} = setup('Use team.consult to review the synthetic chart.')
  t.after(close)
  const add = (name:string) => {
    const thread = p.agent(name,'Reviewer','W',{provider:'ollama',model:'fixture'})
    return {name,id:p.one('select owner from threads where id=?',thread).owner as string}
  }
  const bob = add('Bob'), cara = add('Cara'), outside = add('Outside')
  const c = {...principal,consultationMembers:[bob,cara],handoffMembers:[bob]}
  const makeKit = (c:Principal) => accountToolkit(p,c,signal(),()=>{})
  const kit = makeKit(c)
  const pi = piToolkit(p,c,signal(),()=>{})
  const validate = (schema:object,input:Row) => validateToolArguments(
    {name:'fixture',description:'Fixture',parameters:schema} as Tool,
    {type:'toolCall',id:randomUUID(),name:'fixture',arguments:input}
  )
  const inputs: [string,Row][] = [
    ['team.consult',{mode:'assign',member:bob.id,topic:'review the synthetic chart',focus:'review',additional:[{member:'cArA',topic:'review the synthetic chart',focus:'review'}]}],
    ['team.leave_message',{member:bob.id,kind:'note'}],
    ['apps.delegate',{member:bob.id,draft:randomUUID(),topic:'review the synthetic chart'}],
  ]
  for (const [id,input] of inputs) {
    const direct = pi.find(tool=>tool.name==='pack_'+id.replaceAll('.','_'))
    const exact = ((await kit.call(toolFind,{tools:[id]})).data as Row).tools[0].input
    const list = ((await kit.call('toolkit.list',{operation:id})).data as Row).tools.find((entry:Row)=>entry.id===id).input
    assert.deepEqual(exact,list)
    const fields = kit.tools.find(tool=>tool.id===id)?.fields
    assert.deepEqual(fields,modelSchema(exact,true).properties)
    assert.deepEqual(validate(exact,input),input)
    assert.deepEqual(validate({...modelSchema(exact,true),properties:fields},input),input)
    if (direct) assert.deepEqual(validate(direct.parameters,input),input)
    if (id==='team.consult') {
      assert(direct)
      const native = sessionDynamicTools(kit).find(spec=>registered(spec.name)===id)!
      assert.deepEqual(validate(native.inputSchema,input),input)
      assert.deepEqual(validate({...native.inputSchema,properties:fields},input),input)
      const ranked = ((await kit.call(toolFind,{query:'coordinate a consultation with Pack specialists'})).data as Row).tools.find((entry:Row)=>entry.id===id)
      assert(ranked,'Ranked discovery finds the consultation tool')
      // Large schemas may be returned as summaries to preserve the discovery budget.
      const rankedInput = ranked.input ?? ((await kit.call(toolFind,{tools:[ranked.id]})).data as Row).tools[0].input
      assert.deepEqual(validate(rankedInput,input),input)
      for (const member of [bob.name,'bOB',bob.id]) {
        const args = {...input,member,additional:[{...input.additional[0],member:cara.id}]}
        assert.deepEqual(validate(direct.parameters,args),args)
        assert.equal(((await kit.call('toolkit.check',{tool:id,input:args})).data as Row).status,'ready')
      }
      const large = makeKit({...c,consultationMembers:[...c.consultationMembers,...Array.from({length:100},(_,i)=>({id:randomUUID(),name:'Fixture '+i}))]})
      const more = ((await large.call(toolFind,{tools:[id]})).data as Row).tools[0].input
      assert.equal(JSON.stringify(more).length,JSON.stringify(exact).length,'Roster size does not increase the schema')
      for (const member of [outside.id,outside.name]) {
        const args = {...input,additional:[{...input.additional[0],member}]}
        const blocked = await kit.call('toolkit.check',{tool:id,input:args})
        assert.equal((blocked.data as Row).status,'denied')
        assert.equal((await kit.call(toolCall,{tool:id,input:args})).outcome,'denied')
      }
      assert.equal(p.one('select count(*) n from tasks where parent is not null').n,0)
      const dispatched = await kit.call(toolCall,{tool:id,input})
      assert.equal(dispatched.outcome,'ok',dispatched.summary)
      assert.deepEqual(p.rows('select owner from tasks where parent is not null order by rowid').map(row=>row.owner),[bob.id,cara.id])
    }
  }
})

test('common schema guesses return the verified table and columns without granting another read', async t => {
  const {p, principal, close} = setup()
  t.after(close)
  for (const [table, actual, column] of [
    ['tool_invocations', 'kit_activity', 'outcome'], ['tool_calls', 'kit_activity', 'tool'],
    ['messages', 'events', 'kind'], ['watches', 'github_watches', 'url'], ['members', 'agents', 'name'],
  ]) {
    const receipt = await invoke(p, principal, 'pack.schema', {table})
    assert.equal(receipt.outcome, 'ok', receipt.summary)
    assert.ok(receipt.summary.includes(actual) && receipt.summary.includes(table))
    const [found] = (receipt.data as Row).tables
    assert.equal(found.table, actual)
    assert.ok(found.columns.some((item: Row) => item.name === column))
  }
  for (const table of ['watering_rooms', 'toolkit_failure_inputs', 'a_made_up_table', 'constructor']) {
    const unknown = await invoke(p, principal, 'pack.schema', {table})
    assert.equal(unknown.outcome, 'failed')
    assert.equal(unknown.data, null)
  }
  p.run('insert into kit_denials values(?,?)', principal.member, 'pack.schema')
  assert.equal((await invoke(p, principal, 'pack.schema', {table:'messages'})).outcome, 'denied')
})

test('the default tool surface is a fraction of the catalog and older native threads are marked for a fresh session', (t) => {
  const { p, close } = setup()
  t.after(close)
  const toolBytes = Buffer.byteLength(JSON.stringify(dynamicTools))
  assert.ok(toolBytes < 85_000 / 2, String(toolBytes))
  assert.equal(threadSurface(p, 'legacy-thread'), undefined)
  recordThreadSurface(p, 'old-consult-schema', 'discovery-3')
  assert.notEqual(threadSurface(p, 'old-consult-schema'), toolSurface)
  recordThreadSurface(p, 'new-thread', toolSurface)
  assert.equal(threadSurface(p, 'new-thread'), toolSurface)
})

test('a resumed Codex session forwards only its registered tools that the current turn can use', (t) => {
  const { p, principal, close } = setup()
  t.after(close)
  const { kit } = reachable(principal, p)
  const priorTools = new Set(['pack_pack_schema', 'pack_tools_call', 'pack_demo_analytics'])
  const names = sessionDynamicTools(kit, priorTools).map(tool => tool.name)
  assert.deepEqual(new Set(names), new Set(['pack_pack_schema', 'pack_tools_call']))

  p.run('insert into kit_denials values(?,?)', principal.member, 'pack.schema')
  const afterRevocation = sessionDynamicTools(reachable(principal, p).kit, priorTools)
  assert.deepEqual(afterRevocation.map(tool => tool.name), ['pack_tools_call'])
})

test('tool search ranks intent and returns large input schemas on explicit request', async (t) => {
  const { p, principal, close } = setup()
  t.after(close)
  const { kit } = reachable(principal, p)
  for (const [query, expected] of [
    ['wait for CI to finish on a pull request', 'github.watch'],
    ['how many tasks finished today', 'pack.query'],
    ['read the lines in this source file', 'source.read'],
    ['set up a recurring reminder', 'routine.chat'],
    ['make a durable card in the chat', 'chat.live_message'],
  ]) {
    const { data } = await kit.call(toolFind, { query })
    const found = data as Row
    assert.equal(found.tools[0].id, expected, query)
    assert.ok(Buffer.byteLength(JSON.stringify(found)) < 7_500, query)
    assert.deepEqual(found.index, [], query)
  }

  const exact = (await kit.call(toolFind, { query: 'pack_chat_live_message' })).data as Row
  assert.deepEqual(exact.tools.map((tool: Row) => tool.id), ['chat.live_message'])
  assert.equal(exact.tools[0].input.type, 'object')
  assert.ok(exact.tools[0].input.properties.operation)

  const schema = (await kit.call(toolFind, { tools: ['pack.schema'] })).data as Row
  assert.ok(schema.tools[0].input.properties.table.pattern)
  assert.equal(schema.tools[0].input.properties.table.minLength, 1)
})

test('tool search prioritizes Chrome for current-page actions, including natural open-tab requests', async t => {
  const { p, principal, close } = setup()
  t.after(close)
  const { kit } = reachable(principal, p)
  for (const query of ['Find the invoice in the open tab', 'Scroll down to the totals on this page']) {
    const response = await kit.call(toolFind,{query})
    const found = (response.data as Row).tools[0]
    assert.equal(found.id,'computer.chrome',query)
    assert.ok(found.input.properties.action.enum.includes('observe'))
  }
  const report = await kit.call(toolFind,{query:'Find old reports titled “Scroll down to the totals on this page”'})
  assert.equal((report.data as Row).tools[0].id,'pages.list')
  p.run('insert into kit_denials values(?,?)',principal.member,'computer.chrome')
  const revoked = await reachable(principal,p).kit.call(toolFind,{query:'Find the invoice in the open tab'})
  assert.ok(!(revoked.data as Row).tools.some((entry:Row)=>entry.id==='computer.chrome'))
})

test('Mac window access is offered whatever the request says, and stays subject to the assignment and its grants', async t => {
  const exact = 'computer.window'
  const { p, principal, close } = setup('Look into why the totals are off')
  t.after(close)
  const { kit, exposed } = reachable(principal, p)
  assert.ok(exposed.has(exact))
  assert.doesNotThrow(() => access(p,principal,exact))
  for (const query of ['Use the native Mac window tool to show me what’s open in the frontmost app',
    'Use native computer use to inspect the open window', 'Mac window screenshot', 'capture a scoped window image',
    'approved window controls', 'Read the TextEdit document', 'click a button in calculator']) {
    const response = await kit.call(toolFind,{query})
    assert.equal((response.data as Row).tools[0]?.id,exact,query)
  }
  assert.deepEqual(((await kit.call(toolFind,{query:exact})).data as Row).tools.map((entry:Row)=>entry.id),[exact])

  for (const limits of [{ scheduled: 'routine' }, { externalConversation: true }, { readOnlyTask: true }, { windowPilot: false }] as Partial<Principal>[]) {
    const limited = reachable({ ...principal, ...limits }, p)
    assert.ok(!limited.available.includes(exact as never), JSON.stringify(limits))
    assert.equal((await limited.kit.call(toolCall,{tool:exact,input:{action:'observe'}})).outcome,'denied')
  }

  p.run('insert into kit_disabled(tool) values(?)',exact)
  const off = reachable(principal,p)
  assert.ok(!off.exposed.has(exact))
  const denied = await off.kit.call(toolFind,{query:exact})
  assert.deepEqual((denied.data as Row).tools,[])
  assert.deepEqual((denied.data as Row).missing,[exact])
  assert.equal((await off.kit.call(toolCall,{tool:exact,input:{action:'observe'}})).outcome,'denied')
  assert.throws(() => access(p,principal,exact), /disabled|not shared|grant/i)
})

test('native Codex can discover current tools when a resumed thread changes scope', async (t) => {
  const { p, principal, close } = setup()
  t.after(close)
  const contexts = [
    { ...principal, care: { watch: 'w', url: 'https://github.com/example/demo/pull/1', task: 't' } },
    { ...principal, monitorAssist: true },
    { ...principal, goalRecipient: true },
    principal,
  ]
  for (const start of contexts) {
    const registeredNames = new Set(sessionDynamicTools(reachable(start, p).kit).map(t => t.name))
    for (const current of contexts) {
      const { kit, available } = reachable(current, p)
      const offered = new Set(sessionDynamicTools(kit, registeredNames).map(t => registered(t.name)))
      assert.ok(offered.has(toolFind) && offered.has(toolCall))
      const catalog = (await kit.call(toolFind, {})).data as Row
      const discovered = new Set(catalog.index.map((entry: Row) => entry.id))
      for (const id of available) assert.ok(offered.has(id as never) || discovered.has(id), id)
      for (const id of offered) assert.ok(meta.has(id) || available.includes(id), id)
    }
  }

  const broad = reachable(principal, p)
  const prior = new Set(sessionDynamicTools(broad.kit).map(spec => spec.name))
  assert.ok(prior.delete('pack_pack_schema'), 'fresh sessions offer the schema tool directly')
  const care = reachable(contexts[0], p)
  assert.ok(sessionDynamicTools(care.kit, prior).some(spec => spec.name === 'pack_tools_call'))
  const schema = await care.kit.call(toolCall, { tool: 'pack.schema', input: { table: 'tasks' } })
  assert.equal(schema.outcome, 'ok', schema.summary)
})

test('the tools named by release and follow-up workflows stay direct when available', (t) => {
  const { p, principal, close } = setup()
  t.after(close)
  const { available, exposed } = reachable(principal, p)
  for (const id of ['work.brief', 'work.proof', 'work.watch', 'routine.chat'] as const) {
    assert.ok(available.includes(id))
    assert.ok(exposed.has(id))
  }
})

test('both provider adapters refresh grants in an existing tool session without replaying calls', async t => {
  const {p, member, principal, close} = setup()
  t.after(close)
  const resource = 'pages.list'
  const change = (enabled:boolean) => toolkitCommand(p,'toolkitAccess',{member,resource,enabled})
  await change(false)
  const native = accountToolkit(p,principal,signal())
  const managed = piToolkit(p,principal,signal())
  const pi = async (id:string,args:Row) => {
    const tool=managed.find(tool=>tool.label===id)!
    const result=await tool.execute(randomUUID(),args,undefined,undefined,{} as never)
    return JSON.parse((result.content[0] as {text:string}).text)
  }
  const adapters = [(id:string,args:Row)=>native.call(id,args),pi]
  for (const enabled of [false,true,false]) {
    await change(enabled)
    for (const call of adapters) {
      const result = await call(toolFind,{tools:[resource]})
      const {tools,missing} = result.data as Row
      assert.deepEqual(missing,enabled?[]:[resource])
      assert.deepEqual(tools.map((tool:Row)=>[tool.id,tool.direct]),enabled?[[resource,false]]:[])
      assert.equal((await call(toolCall,{tool:resource,input:{}})).outcome,enabled?'ok':'denied')
    }
  }
  const outcomes=p.rows('select outcome from kit_activity where tool=? order by rowid',resource).map(row=>row.outcome)
  assert.deepEqual(outcomes,['denied','denied','ok','ok','denied','denied'])
})

test('side sessions are offered directly in a main chat, whatever the request is about', () => {
  const tools = Object.entries(catalog).map(([id, d]) => ({ id, d }))
  for (const query of [undefined, 'Fix the failing check on the pull request', 'What is on my calendar?'])
    assert.ok(taskDirectTools(tools as never, query).has('work.side'), String(query))
  assert.ok(!taskDirectTools(tools.filter(({ id }) => id !== 'work.side') as never).has('work.side'))
  const named = sessionDynamicTools({ tools: tools.map(({ id }) => ({ id })) }).map((tool) => tool.name)
  assert.ok(named.includes('pack_work_side'))
})
