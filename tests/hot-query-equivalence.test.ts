import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { actionReceipts } from '../runtime/orchestration-receipts.ts'
import { conversationTask, conversationTasks, conversationTasksById, recordConversationDelivery, trackConversationMerges, trackConversationWork } from '../runtime/conversation-work.ts'
import { recordModelUsage, recordRateLimits, spendReport, usageReport, type Pricing } from '../runtime/model-usage.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { pendingCanaryProposal } from '../runtime/workshop/skill-canary.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'hot-query-'))
  const p = new Pack(dir, randomUUID(), 'Fixture')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Ada', 'fixture', 'F', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  return { p, thread, member }
}

test('receipt expiry functions match membership in the expired_context list', t => {
  const { p, thread, member } = fixture(t)
  const tasks = ['direct', 'via-segment', 'via-kit', 'current'].map(() => p.message(thread, 'Work'))
  const [direct, viaSegment, viaKit, current] = tasks
  p.run("insert into segments(id,thread,task) values('seg-old',?,?),('seg-ok',?,?)", thread, viaSegment, thread, current)
  p.run("insert into source_context values(?,'missing','v1','guide.md'),('seg-old','missing','v1','guide.md'),('','missing','v1','guide.md')", direct)
  p.run("insert into kit_epoch values(?,'kit',2)", member)
  p.run("insert into kit_exposure values(?,?,'kit',1)", viaKit, member)
  p.run("insert into kit_exposure values(?,?,'kit',2)", current, member)
  const list = JSON.stringify(p.rows('select distinct context from expired_context where context is not null').map(r => r.context))
  for (const id of [...tasks, 'seg-old', 'seg-ok', '', null, 'never-seen']) {
    const old = p.one(`select coalesce(?1,'') in (select value from json_each(?2)) expired,
      ?1 in (select value from json_each(?2)) or exists(select 1 from segments s where s.task=?1 and s.id in (select value from json_each(?2))) task`, id, list)
    const now = p.one("select context_expired(coalesce(?1,'')) expired,expired_task(?1) task", id)
    assert.equal(now.expired, old.expired, 'context ' + id)
    assert.equal(now.task, old.task === null ? 0 : old.task, 'task ' + id)
  }
  assert.deepEqual(tasks.map(id => p.one('select expired_task(?) e', id).e), [1, 1, 1, 0])
})

test('page receipts disappear when their task context expires', t => {
  const { p, thread, member } = fixture(t)
  const task = p.message(thread, 'Publish the summary')
  p.run("insert into pages(token,member,task,title,body,published) values('tok',?,?,'Summary','body',1)", member, task)
  const rows = p.rows.bind(p)
  const pagePlans: string[] = []
  p.rows = (query, ...args) => {
    if (query.includes('from pages p') && query.includes('ranked as')) {
      pagePlans.push(...rows('explain query plan ' + query, ...args).map(row => row.detail))
    }
    return rows(query, ...args)
  }
  assert.deepEqual(actionReceipts(p)[thread]?.receipts.map(r => r.id), ['page/tok'])
  p.rows = rows
  const pageScan = pagePlans.findIndex(step => step.startsWith('SCAN p ') || step.startsWith('SEARCH p '))
  const taskLookup = pagePlans.findIndex(step => /SEARCH t USING (?:COVERING )?INDEX sqlite_autoindex_tasks_1/.test(step))
  assert.ok(pageScan >= 0 && taskLookup > pageScan, pagePlans.join('\n'))
  p.run("insert into kit_epoch values(?,'kit',2)", member)
  p.run("insert into kit_exposure values(?,?,'kit',1)", task, member)
  assert.equal(actionReceipts(p)[thread]?.receipts.length ?? 0, 0)
})

test('conversation work retry state is identical with the outbox state index and uses it', t => {
  const { p, thread, member } = fixture(t)
  const ids = ['First', 'Second'].map(text => trackConversationWork(p, thread, p.message(thread, text), text))
  p.run("update tasks set state='interrupted' where id in (?,?)", ...ids)
  const root = p.one('select root from tasks where id=?', ids[0]).root
  p.run("insert into outbox(id,body,state) values('pending',?,'attempting'),('done',?,'persisted')",
    JSON.stringify({ root, kind: 'question' }), JSON.stringify({ root: p.one('select root from tasks where id=?', ids[1]).root, kind: 'question' }))
  const withIndex = conversationTasks(p)
  assert.deepEqual(withIndex.map(w => [w.id, w.canRetry]).sort(), ids.map(id => [id, id === ids[0] ? 0 : 1]).sort())
  const plan = p.rows("explain query plan select 1 from outbox o where json_extract(o.body,'$.root')=? and o.state in ('unknown','attempting','awaiting_receipt')", root)
  assert.ok(plan.some(r => /outbox_by_state/.test(r.detail)), JSON.stringify(plan))
  p.db.exec('drop index outbox_by_state')
  assert.deepEqual(conversationTasks(p), withIndex)
  for (const id of [...ids, randomUUID()])
    assert.deepEqual(conversationTask(p, thread, member, id), conversationTasks(p, thread, member).find(w => w.id === id))
  assert.equal(conversationTask(p, thread, randomUUID(), ids[0]), undefined)
})

const pricing: Pricing = {
  prices: [
    { provider: 'anthropic', model: 'claude-sonnet-5-5', input: 2, cached: 0.1, output: 10 },
    { provider: 'codex-account', model: '*', input: 1, cached: 0.1, output: 8 },
    { provider: 'codex-account', model: 'gpt-6.2-sol', input: 2, cached: 0.2, output: 12 },
    { provider: 'ollama', model: '*', input: 0, cached: 0, output: 0 },
  ],
  billing: { anthropic: 'token', ollama: 'token', openrouter: 'token' },
}

function seedUsage(p: Pack, member: string, at: number) {
  const rows: [string, string, number, number, number, number | undefined, string][] = [
    ['anthropic', 'claude-sonnet-5-5', 1_000_000, 400_000, 100_000, undefined, 'task'],
    ['anthropic', 'claude-sonnet-5-5', 3_000, 5_000, 10, undefined, 'chat'],
    ['codex-account', 'gpt-6.2-sol', 900_000, 800_000, 20_000, undefined, 'handoff'],
    ['codex-account', 'gpt-6.1-terra', 50_000, 0, 5_000, undefined, 'task'],
    ['openai', 'gpt-6.2-sol', 2_000, 1_000, 300, undefined, 'chat'],
    ['openrouter', 'qwen/qwen-4-max', 10_000, 0, 1_000, 0.5, 'task'],
    ['ollama', 'llama3.2:3b', 5_000, 0, 500, undefined, 'task'],
  ]
  rows.forEach(([provider, model, input, cached, output, cost, surface], i) => p.run(
    `insert into model_usage(id,at,member,task,surface,provider,model,input,cached,output,total,outcome,cost) values(?,?,?,?,?,?,?,?,?,?,?,'ok',?)`,
    randomUUID(), at - i * 60_000, member, i % 2 ? null : randomUUID(), surface, provider, model, input, cached, output, input + output, cost ?? null))
}

function unmaterialized(p: Pack) {
  const rows = p.rows.bind(p), one = p.one.bind(p)
  const plain = (q: string) => q.replaceAll(' as materialized (', ' as (')
  p.rows = (q, ...a) => rows(plain(q), ...a)
  p.one = (q, ...a) => one(plain(q), ...a)
  return () => { p.rows = rows; p.one = one }
}

test('pricing reports match the unmaterialized pricing query and materialize the price lists once', t => {
  const { p, member } = fixture(t)
  const until = 1_797_768_000_000
  seedUsage(p, member, until - 1_000)
  const windows = { today: until - 3_600_000, week: until - 7 * 86_400_000 }
  const priced = usageReport(p, until - 86_400_000, until, pricing)
  const spend = spendReport(p, windows, until, pricing)
  const same = { ...pricing, prices: [...pricing.prices, { provider: 'unused', model: 'none', input: 1, cached: 1, output: 1 }] }
  const restore = unmaterialized(p)
  const original = usageReport(p, until - 86_400_000, until, same)
  const originalSpend = spendReport(p, windows, until, same)
  restore()
  assert.deepEqual(priced, original)
  assert.deepEqual(spend, originalSpend)
  assert.ok(priced.totals.billed > 0 && priced.totals.equivalent > 0 && priced.totals.unpriced > 0)
  const seen: string[] = []
  const one = p.one.bind(p)
  p.one = (q, ...a) => { if (q.includes('with pr(')) seen.push(p.rows('explain query plan ' + q, ...a).map(r => r.detail).join('\n')); return one(q, ...a) }
  spendReport(p, { today: until - 60_000_000 }, until, pricing)
  p.one = one
  assert.match(seen[0], /MATERIALIZE pr/)
  assert.doesNotMatch(seen[0], /SCAN json_each VIRTUAL TABLE INDEX \d+: LEFT-JOIN/)
})

test('pricing reports are reused until usage, pricing or the minute bucket changes', t => {
  const { p, member } = fixture(t)
  const until = 1_797_768_000_000
  seedUsage(p, member, until - 1_000)
  let priced = 0
  const one = p.one.bind(p), rows = p.rows.bind(p)
  p.one = (q, ...a) => { if (q.includes('with pr(')) priced++; return one(q, ...a) }
  p.rows = (q, ...a) => { if (q.includes('with pr(')) priced++; return rows(q, ...a) }
  const windows = { today: until - 3_600_000 }
  const first = spendReport(p, windows, until, pricing)
  const calls = priced
  assert.deepEqual(spendReport(p, { today: until - 3_600_000 + 1 }, until + 1, pricing), first)
  assert.equal(priced, calls)
  const report = usageReport(p, until - 86_400_000, until, pricing)
  const reportCalls = priced
  recordRateLimits(p, 'codex-account', { windows: [{ name: 'primary', usedPercent: 40 }] })
  const again = usageReport(p, until - 86_400_000, until, pricing)
  assert.equal(priced, reportCalls)
  assert.deepEqual(again.totals, report.totals)
  assert.deepEqual(again.rateLimits.map((r: any) => r.provider), ['codex-account'])
  recordModelUsage(p, { member, surface: 'task', provider: 'anthropic', model: 'claude-sonnet-5-5', outcome: 'ok', tokens: { input: 1_000_000, cached: 0, output: 0, reasoning: 0, total: 1_000_000 } })
  const later = Date.now()
  const grown = spendReport(p, { today: until - 3_600_000 }, later, pricing)
  assert.ok(priced > reportCalls)
  assert.ok(Math.abs(grown.today.billed - first.today.billed - 2) < 1e-9)
  const before = priced
  spendReport(p, { today: until - 3_600_000 }, later + 60_000, pricing)
  assert.ok(priced > before)
  const repriced = priced
  spendReport(p, { today: until - 3_600_000 }, later + 60_000, { ...pricing, billing: { ...pricing.billing, anthropic: 'subscription' } })
  assert.ok(priced > repriced)
})

test('moving an exact reporting bound within a cache minute includes and excludes the correct usage', t => {
  const { p, member } = fixture(t)
  const now = 1_797_768_000_000
  seedUsage(p, member, now + 100)
  const low = now - 60_000
  const before = usageReport(p, low, now + 10, pricing)
  const after = usageReport(p, low, now + 200, pricing)
  assert.equal(after.totals.calls, before.totals.calls + 1)
  assert.equal(after.until, now + 200)
  assert.deepEqual(usageReport(p, low, now + 10, pricing), before)
  const first = spendReport(p, { today: low }, now + 10, pricing)
  const next = spendReport(p, { today: low }, now + 200, pricing)
  assert.ok(next.today.billed > first.today.billed)
  assert.deepEqual(spendReport(p, { today: low }, now + 10, pricing), first)

  const inclusive = usageReport(p, now + 100, now + 200, pricing)
  const excluded = usageReport(p, now + 101, now + 200, pricing)
  assert.equal(inclusive.totals.calls, 1)
  assert.equal(excluded.totals.calls, 0)
  assert.equal(excluded.since, now + 101)
  assert.equal(spendReport(p, { today: now + 101 }, now + 200, pricing).today.billed, 0)
  assert.ok(spendReport(p, { today: now + 100 }, now + 200, pricing).today.billed > 0)
})

test('cached usage returns exact requested times and changes series resolution at the duration boundary', t => {
  const { p, member } = fixture(t)
  const now = 1_797_768_000_000
  seedUsage(p, member, now - 1_000)
  const since = now - 6 * 3_600_000
  const exact = usageReport(p, since, now, pricing)
  const longer = usageReport(p, since, now + 1, pricing)
  assert.equal(exact.bucket, 300_000)
  assert.equal(longer.bucket, 3_600_000)
  assert.equal(longer.until, now + 1)
  assert.equal(usageReport(p, since + 1, now + 2, pricing).since, since + 1)
})

test('cached usage reflects a renamed member and steered task without new model calls', t => {
  const { p, thread, member } = fixture(t)
  const task = p.message(thread, 'Original task')
  const now = 1_797_768_000_000
  p.run(`insert into model_usage(id,at,member,task,surface,provider,model,input,total,outcome)
    values(?,?,?,?,?,?,?,?,?,'ok')`, randomUUID(), now, member, task, 'task', 'anthropic', 'claude-sonnet-5-5', 100, 100)
  const read = () => usageReport(p, now - 60_000, now, pricing)
  assert.equal(read().topTasks[0].input, 'Original task')
  p.run('update tasks set input=? where id=?', 'Revised task', task)
  assert.equal(read().topTasks[0].input, 'Revised task')
  p.run('update agents set name=? where id=?', 'Renamed', member)
  const report = read()
  assert.equal(report.byMember[0].label, 'Renamed')
  assert.equal(report.topTasks[0].member, 'Renamed')
  assert.equal(report.recent[0].member, 'Renamed')
})

const deliveryProjection = `select w.task id,
  json_extract(d.delivery,'$.state') deliveryState,json_extract(d.delivery,'$.detail') deliveryDetail,
  (select e.kind from conversation_work_events e where e.task=w.task order by e.seq desc limit 1) updateKind,
  (select e.payload from conversation_work_events e where e.task=w.task order by e.seq desc limit 1) updatePayload,
  max(coalesce((select e.at from conversation_work_events e where e.task=w.task order by e.seq desc limit 1),w.created),
    coalesce(json_extract(d.delivery,'$.updated'),w.created)) updatedAt
  from conversation_work w left join (select id,(select json_object('state',o.state,'detail',o.detail,'updated',o.updated)
    from conversation_delivery_status o where o.task=tracked.id
    order by case state when 'unverified' then 1 when 'blocked' then 2 when 'waiting' then 3 else 4 end,updated desc,operation limit 1) delivery
    from tasks tracked) d on d.id=w.task order by w.rowid desc`

test('conversation work reads each delivery and latest update once with the same result', t => {
  const { p, thread, member } = fixture(t)
  const ids = ['Ship it', 'Merge it', 'Report it', 'Quiet'].map(text => trackConversationWork(p, thread, p.message(thread, text), text))
  const [shipped, merged, reported] = ids
  recordConversationDelivery(p, shipped, 'publish/a', 'verified', 'Published.')
  recordConversationDelivery(p, shipped, 'publish/b', 'waiting', 'Waiting for the destination.')
  recordConversationDelivery(p, reported, 'report/a', 'unverified', 'Receipt missing.')
  recordConversationDelivery(p, reported, 'report/b', 'blocked', 'Blocked.')
  p.run("update conversation_deliveries set updated=5 where task=?", reported)
  const watch = randomUUID()
  p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,'example/fixture',7,'https://github.com/example/fixture/pull/7','[]',?,'watching',42,0)`, watch, member, thread, JSON.stringify({ state: 'OPEN', head: 'a'.repeat(40) }))
  trackConversationMerges(p, merged, [watch], 'b'.repeat(40))
  const expected: Row[] = p.rows(deliveryProjection).map(r => ({ ...r, updatePayload: JSON.parse(r.updatePayload ?? '{}') }))
  const pick = (rows: Record<string, unknown>[]) => rows.map(({ id, deliveryState, deliveryDetail, updateKind, updatePayload, updatedAt }) => ({ id, deliveryState, deliveryDetail, updateKind, updatePayload, updatedAt }))
  const all = conversationTasks(p)
  assert.deepEqual(pick(all), expected)
  assert.deepEqual(all.map(w => w.deliveryState), [null, 'unverified', 'blocked', 'waiting'])
  const byId = (a: Row, b: Row) => String(a.id).localeCompare(String(b.id))
  assert.deepEqual(pick(conversationTasksById(p, [merged, reported])).sort(byId), expected.filter(r => r.id === merged || r.id === reported).sort(byId))
  for (const id of ids) assert.deepEqual(conversationTask(p, thread, member, id), all.find(w => w.id === id))
  const plan = p.rows('explain query plan select count(*) from conversation_delivery_status').map(r => r.detail)
  assert.ok(!plan.some(d => /SCAN t\b/.test(d)), JSON.stringify(plan))
})

const canarySql = `select p.* from improvement_proposals p join improvement_reviews r on r.id=p.review
  join dexter_sources s on s.pack=r.pack
  join dexter_review_access a on a.task=p.task and a.pack=r.pack
  where p.status='pending' and p.name in (select value from json_each(?))
  and r.pack in (select value from json_each(?))
  and p.base=coalesce((select generation from skill_heads h where h.scope=p.scope and h.owner=p.owner and h.name=p.name),0)
  and not exists(select 1 from skill_canary_jobs j where j.proposal=p.id)
  order by p.created,p.id limit 1`

function reviewFixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'hot-query-'))
  const packs0 = new Set<Pack>(), p = createWorkshop(dir, packs0, developmentCheckout)
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  installSkillTables(p)
  installReviews(p)
  const thread = p.agent('Ada', 'fixture', 'F', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const packs = [randomUUID(), randomUUID()]
  p.run('insert into dexter_sources values(?)', packs[0])
  const review = (pack: string, snapshot: object, created: number) => {
    const task = p.message(thread, 'Review'), id = randomUUID()
    p.run('insert into improvement_reviews values(?,?,?,?,?,?,?,?,?)', id, pack, randomUUID(), member, randomUUID(), JSON.stringify(snapshot), task, 'done', created)
    p.run('insert into dexter_jobs(task,retry_after) values(?,0)', task)
    return { id, task }
  }
  return { p, thread, member, packs, review }
}

test('the pending canary proposal is the same when proposals drive the lookup', t => {
  const { p, packs, review } = reviewFixture(t)
  const propose = (pack: string, snapshot: object, name: string, status: string, created: number) => {
    const r = review(pack, snapshot, created), id = randomUUID()
    p.run(`insert into improvement_proposals(id,review,task,problem,evidence,package,scope,owner,name,base,benefit,verification,status,created)
      values(?,?,?,'p','e','{}','pack','owner',?,0,'b','v',?,?)`, id, r.id, r.task, name, status, created)
    return id
  }
  const enrolled = { messages: [] }
  propose(packs[0], enrolled, 'verify-desktop-renderer-change', 'published', 1)
  propose(packs[0], { incident: 'x', messages: [] }, 'verify-desktop-renderer-change', 'pending', 2)
  propose(packs[1], enrolled, 'verify-candidate-review-handoff', 'pending', 3)
  propose(packs[0], enrolled, 'unrelated', 'pending', 4)
  const later = propose(packs[0], enrolled, 'verify-candidate-review-handoff', 'pending', 6)
  const earlier = propose(packs[0], enrolled, 'verify-desktop-renderer-change', 'pending', 5)
  p.run('insert into dexter_sources values(?)', packs[1])
  const foreign = p.one("select p.id from improvement_proposals p join improvement_reviews r on r.id=p.review where r.pack=?", packs[1]).id
  p.run('update improvement_proposals set created=0 where id=?', foreign)
  const shapes = JSON.stringify(['verify-candidate-review-handoff', 'verify-desktop-renderer-change'])
  for (const available of [[], [packs[0]], [packs[1]], packs]) {
    assert.deepEqual(pendingCanaryProposal(p, available), p.rows(canarySql, shapes, JSON.stringify(available))[0], JSON.stringify(available))
  }
  assert.equal(pendingCanaryProposal(p, packs)?.id, foreign)
  assert.equal(pendingCanaryProposal(p, [packs[0]])?.id, earlier)
  p.run("update improvement_proposals set status='published' where id=?", earlier)
  assert.equal(pendingCanaryProposal(p, [packs[0]])?.id, later)
  assert.deepEqual(pendingCanaryProposal(p, packs), p.rows(canarySql, shapes, JSON.stringify(packs))[0])
  const orig = p.rows.bind(p); let plan: string[] = []
  p.rows = (q, ...a) => { if (q.includes('improvement_proposals p')) plan = orig('explain query plan ' + q, ...a).map(r => r.detail); return orig(q, ...a) }
  pendingCanaryProposal(p, packs)
  p.rows = orig
  assert.match(plan[0], /SEARCH p USING INDEX improvement_proposal_status/)
  assert.ok(!plan.some(d => /^SCAN (r|s)\b/.test(d)), JSON.stringify(plan))
})

test('the earlier same-request review is identical with the request index and uses it', t => {
  const { p, member, packs, review } = reviewFixture(t)
  const shared = (text: string, at: number) => ({ messages: [{ author: 'owner', text, at }] })
  review(packs[0], shared('Fix the build', 10), 10)
  review(packs[0], shared('Fix the build', 30), 30)
  review(packs[0], shared('Fix the build', 90), 90)
  review(packs[0], shared('Something else', 20), 20)
  review(packs[1], shared('Fix the build', 40), 40)
  const sql = `select snapshot from improvement_reviews where pack=? and member=? and source!=?
    and json_extract(snapshot,'$.messages[0].text')=? and json_extract(snapshot,'$.messages[0].at') < ?
    order by json_extract(snapshot,'$.messages[0].at') desc limit 1`
  const read = (pack: string, text: string, before: number) => p.rows(sql, pack, member, 'other', text, before)
  const cases: [string, string, number][] = [[packs[0], 'Fix the build', 50], [packs[0], 'Fix the build', 5], [packs[0], 'Something else', 100], [packs[1], 'Fix the build', 100], [packs[0], 'Missing', 100]]
  const withIndex = cases.map(c => read(...c))
  assert.equal(JSON.parse(withIndex[0][0].snapshot).messages[0].at, 30)
  const plan = p.rows('explain query plan ' + sql, packs[0], member, 'other', 'Fix the build', 50)
  assert.ok(plan.some(r => /improvement_review_request/.test(r.detail)), JSON.stringify(plan))
  p.db.exec('drop index improvement_review_request')
  assert.deepEqual(cases.map(c => read(...c)), withIndex)
})
