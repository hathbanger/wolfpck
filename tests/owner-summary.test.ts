import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { conversationTasks, syncConversationLiveMessage, trackConversationWork } from '../runtime/conversation-work.ts'
import { alphaOwnsTask, explicitDetail, fallbackSummary, ownerSummary, summarizeAlphaResults, summaryWordLimit, taskBeats, validateSummary, words } from '../runtime/owner-summary.ts'
import { Pack } from '../runtime/store.ts'
import { syncKeys, syncSeq } from '../runtime/sync-feed.ts'

const longReport = [
  'I fixed the refund rounding bug and the whole suite passes: 122 tests, 0 failures, with `npm test`.',
  '**Cause:** `toCents` in `src/refunds/round.ts` did `Math.round(amount * 100)`, and `1.005 * 100` is `100.49999999999999` in floating point, so it rounded to 100 instead of 101.',
  '**Fix:** round to 15 significant digits first. Spot checks: 1.005 → 101, 2.675 → 268, 19.99 → 1999. Only that file changed.',
  'PR: https://github.com/example/ledgerd/pull/41 at `3f28bef6` is open.',
  'Nothing was merged or deployed.',
].join('\n\n')
const link = 'https://github.com/example/ledgerd/pull/41'

function setup(request = 'The refund rounding test is failing. Fix it.', alpha = true) {
  const p = new Pack(mkdtempSync(join(tmpdir(), 'owner-summary-')), uuid())
  const thread = p.agent('Juno', 'Alpha', 'J', { provider: 'openai', model: 'execution-fixture' })
  const task = p.message(thread, request)
  trackConversationWork(p, thread, task, request)
  const owner = String(p.one('select owner from tasks where id=?', task).owner)
  if (alpha) setPackAlpha(p, owner)
  const finish = (text: string, state = 'completed') => {
    const id = p.event(thread, task, owner, 'text', { text })
    p.run('update tasks set state=? where id=?', state, task)
    return id
  }
  const steer = (text: string) => {
    const event = p.event(thread, task, 'owner', 'text', { text })
    const revision = Number(p.one('select revision from conversation_work where task=?', task).revision) + 1
    p.run('insert into conversation_instructions values(?,?,?,?)', task, revision, event, text)
    p.run('update conversation_work set revision=? where task=?', revision, task)
  }
  const row = () => conversationTasks(p, thread).find(r => r.id === task) as any
  return { p, thread, task, owner, finish, steer, row }
}

const model = (reply: string | (() => Promise<string>)) => {
  const calls: string[] = []
  return { calls, complete: { model: 'light-fixture', run: async (prompt: string) => { calls.push(prompt); return typeof reply === 'string' ? reply : reply() } } }
}

test('explicit detail, format and tone requests keep the full reply; incidental mentions and later steering do not', () => {
  for (const ask of [
    'I want the full, detailed history of payment webhook retries. Be thorough.',
    'Formal tone, please, and exactly three bullet points: what card fees do we charge?',
    'walk me through how the deploy works',
    'give me a table of open PRs',
  ]) assert.equal(explicitDetail(ask), true, ask)
  for (const ask of ['hey, you around?', 'clean up the fees thing', 'The refund rounding test is failing. Fix it.', 'Check the details page loads after the deploy.', 'Give me a status on ledgerd: what is broken right now?'])
    assert.equal(explicitDetail(ask), false, ask)
  assert.equal(explicitDetail('Fix the rounding test.', ['Actually, give me the full write-up when you are done.']), true)
  assert.equal(explicitDetail('Walk me through the whole release.', ['Keep it short.']), false)
})

test('a summary cannot upgrade a negated or missing claim from the report', () => {
  const repro = { result: 'PR #41 at abc1234 is open. Nothing was merged or deployed. CI passed. https://example.test/pull/41', title: 'Review the PR', outcome: 'finished' as const }
  const bad = validateSummary('PR #41 merged and deployed. https://example.test/pull/41', repro)
  assert.equal(bad.ok, false)
  assert.match(bad.reasons.join(), /claim "merge" not asserted/)
  assert.match(bad.reasons.join(), /claim "deploy" not asserted/)
  assert.equal(validateSummary('PR #41 is open and CI passed; nothing merged or deployed. https://example.test/pull/41', repro).ok, true)
  assert.match(validateSummary('Pushed the fix. https://example.test/pull/41', repro).reasons.join(), /claim "push" not asserted/)
  assert.equal(validateSummary('Couldn’t push: no GitHub remote.', { result: 'No remote configured, so nothing was pushed.', title: 'Push', outcome: 'failed' }).ok, true)
})

test('validation rejects invented numbers and references, lost links and success claims on failures', () => {
  const record = { result: longReport, title: 'Fix the refund rounding test', outcome: 'finished' as const }
  assert.deepEqual(validateSummary(`Fixed refund rounding; the suite passes, 122 tests. PR ${link} is open, nothing merged.`, record), { ok: true, reasons: [] })
  assert.match(validateSummary(`Fixed it; all 130 tests pass. ${link}`, record).reasons.join(), /unknown number 130/)
  assert.match(validateSummary(`Fixed it in #52. ${link}`, record).reasons.join(), /unknown reference #52/)
  assert.match(validateSummary('Fixed refund rounding; 122 tests pass.', record).reasons.join(), /missing deliverable link/)
  assert.match(validateSummary(`Fixed rounding. ${link}`, { ...record, outcome: 'failed' }).reasons.join(), /claims success for failed/)
  assert.match(validateSummary(Array(summaryWordLimit + 1).fill('word').join(' '), { result: '', title: '', outcome: 'finished' }).reasons.join(), /over 60 words/)
  assert.match(validateSummary('- Fixed it\n- Tests pass', { result: 'Fixed it. Tests pass.', title: '', outcome: 'finished' }).reasons.join(), /structured markup/)
})

test('a short reply is used verbatim without a model call', async () => {
  const { p, finish, row } = setup()
  finish('Fixed refund rounding; all 122 tests pass.')
  const m = model('unused')
  const s = await ownerSummary(p, row(), m.complete)
  assert.equal(s?.method, 'verbatim')
  assert.equal(s?.text, 'Fixed refund rounding; all 122 tests pass.')
  assert.equal(m.calls.length, 0)
})

test('a long report gets one grounded summary, saved once per result beside the unchanged full record', async () => {
  const { p, finish, row } = setup()
  const result = finish(longReport)
  const m = model(`Fixed refund rounding; the suite passes, 122 tests. PR ${link} is open, nothing merged.`)
  const first = await ownerSummary(p, row(), m.complete)
  assert.equal(first?.method, 'model')
  assert.equal(first?.model, 'light-fixture')
  assert.ok(first!.words <= summaryWordLimit)
  assert.match(m.calls[0], /The recorded state is "finished"/)
  assert.deepEqual(await ownerSummary(p, row(), m.complete), first)
  assert.equal(m.calls.length, 1)
  assert.equal(p.one("select json_extract(body,'$.text') text from events where id=?", result).text, longReport)
  assert.equal(p.one('select count(*) n from conversation_owner_summaries').n, 1)
})

test('concurrent requests for the same result share one model call', async () => {
  const { p, finish, row } = setup()
  finish(longReport)
  let release!: (v: string) => void
  const m = model(() => new Promise<string>(r => { release = r }))
  const both = Promise.all([ownerSummary(p, row(), m.complete), ownerSummary(p, row(), m.complete)])
  await new Promise(r => setImmediate(r))
  release(`Fixed refund rounding; the suite passes, 122 tests. PR ${link} is open, nothing merged.`)
  const [a, b] = await both
  assert.equal(m.calls.length, 1)
  assert.deepEqual(a, b)
  assert.equal(p.one('select count(*) n from conversation_owner_summaries').n, 1)
})

test('a result hidden, superseded or cancelled while the model runs is never saved', async () => {
  for (const change of ['hide', 'supersede', 'cancel', 'reassign'] as const) {
    const { p, thread, task, owner, finish, row } = setup()
    const result = finish(longReport)
    const m = model(async () => {
      if (change === 'hide') p.run('insert into hidden_messages(event) values(?)', result)
      if (change === 'supersede') p.event(thread, task, owner, 'text', { text: 'Corrected: the PR is closed.' })
      if (change === 'cancel') p.run('update conversation_work set cancel_requested=? where task=?', Date.now(), task)
      if (change === 'reassign') setPackAlpha(p, String(p.one('select owner from threads where id=?', p.agent('Bolt', 'Engineer', 'B', { provider: 'openai', model: 'execution-fixture' })).owner))
      return `Fixed refund rounding; the suite passes, 122 tests. PR ${link} is open, nothing merged.`
    })
    assert.equal(await ownerSummary(p, row(), m.complete), null, change)
    assert.equal(p.one('select count(*) n from conversation_owner_summaries').n, 0, change)
  }
})

test('an ungrounded draft falls back to a factual line instead of truncating', async () => {
  const { p, finish, row } = setup()
  finish(longReport)
  const s = await ownerSummary(p, row(), model(`Fixed it, merged and deployed to 3 regions. ${link}`).complete)
  assert.equal(s?.method, 'fallback')
  assert.equal(s?.text, 'Finished: The refund rounding test is failing. Fix it. Full record is on the card.')
  for (const complete of [undefined, { model: 'x', run: async () => { throw Error('provider down') } }]) {
    const other = setup()
    other.finish(longReport)
    assert.equal((await ownerSummary(other.p, other.row(), complete))?.method, 'fallback')
  }
})

test('explicit detail keeps the full reply, and steering to short returns to a summary', async () => {
  const detailed = setup('I want the full, detailed history of webhook retries. Be thorough.')
  detailed.finish(longReport)
  const m = model('unused')
  const s = await ownerSummary(detailed.p, detailed.row(), m.complete)
  assert.equal(s?.method, 'full')
  assert.equal(s?.text, longReport)
  assert.equal(m.calls.length, 0)
  const steered = setup('I want the full, detailed history of webhook retries. Be thorough.')
  steered.steer('Actually just give me the short version.')
  steered.finish(longReport)
  assert.equal((await ownerSummary(steered.p, steered.row()))?.method, 'fallback')
})

test('work outside the canonical Alpha personal chat gets no summary', async () => {
  const { p, task, finish, row } = setup(undefined, false)
  p.agent('Bolt', 'Engineer', 'B', { provider: 'openai', model: 'execution-fixture' })
  finish(longReport)
  assert.equal(alphaOwnsTask(p, task), false)
  assert.equal(await ownerSummary(p, row()), null)
})

test('a new result after a retry gets its own summary without touching the earlier one', async () => {
  const { p, finish, row } = setup()
  const first = finish('Fixed refund rounding; all 122 tests pass.')
  await ownerSummary(p, row())
  p.run('update tasks set state=? where id=?', 'running', row().id)
  const second = finish('Re-ran it: still 122 tests, 0 failures.')
  await ownerSummary(p, row())
  assert.deepEqual(p.rows('select result from conversation_owner_summaries').map(r => r.result).sort(), [first, second].sort())
})

test('fallback lines report the real outcome and stay within the limit', () => {
  assert.equal(fallbackSummary({ title: 'Push main and open a PR', deliveryDetail: null }, 'failed'), 'Didn’t land: Push main and open a PR. Full record is on the card.')
  assert.equal(fallbackSummary({ title: 'Merge #41', deliveryDetail: 'Waiting for a verified merge of PR #41' }, 'unverified'), 'Work finished, delivery unconfirmed: Merge #41. Waiting for a verified merge of PR #41. Full record is on the card.')
  assert.ok(words(fallbackSummary({ title: 'x '.repeat(55), deliveryDetail: 'y '.repeat(30) }, 'verified')) <= summaryWordLimit)
})

test('twelve events collapse to the latest seven beats in order, ending with the outcome', () => {
  const { p, thread, task, owner, finish } = setup()
  const root = String(p.one('select root from tasks where id=?', task).root)
  let at = Date.now() + 1000
  const tool = (name: string, outcome = 'ok') => p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
    values(?,'agent',?,?,?,?,?,?,'fixture',1,?,?,?)`, uuid(), owner, owner, thread, uuid(), root, name, at++, at++, outcome)
  for (const [name, outcome] of [['source.read'], ['source.read'], ['source.read'], ['workspace.edit'], ['computer.run'], ['github.pull_request'], ['workspace.push', 'setup_required'],
    ['computer.run'], ['pages.publish'], ['connections.send', 'unknown'], ['github.issues'], ['computer.run']] as [string, string?][]) tool(name, outcome)
  finish(longReport)
  const beats = taskBeats(p, thread, task)
  assert.equal(beats.length, 7)
  assert.deepEqual(beats.map(b => b.text), ['Push failed (setup required).', 'Ran commands.', 'Page publish attempted.', 'Message send: outcome unconfirmed.', 'Checked GitHub.', 'Ran commands.', 'Finished.'])
  assert.deepEqual(beats.map(b => b.tone), ['fail', 'ok', 'info', 'unconfirmed', 'ok', 'ok', 'ok'])
  assert.deepEqual(taskBeats(p, thread, task), beats)
  assert.ok(beats.every(b => words(b.text) <= 12))
  assert.deepEqual(taskBeats(p, uuid(), task), [])
  assert.deepEqual(taskBeats(p, thread, task, 20).slice(0, 2).map(b => b.text), ['Picked it up.', 'Read the code (3×).'])
})

test('delivery success needs a verified receipt; a failed task ends on its reason', () => {
  const done = setup()
  done.finish(longReport)
  done.p.run("insert into conversation_deliveries values(?,?,?,?,?)", done.task, 'merge', 'waiting', 'Waiting for a verified merge of PR #41.', Date.now())
  assert.notEqual(taskBeats(done.p, done.thread, done.task).at(-1)!.source.kind, 'outcome')
  done.p.run("update conversation_deliveries set state='verified',detail='Verified merge of PR #41.' where task=?", done.task)
  assert.deepEqual(taskBeats(done.p, done.thread, done.task).at(-1), { ...taskBeats(done.p, done.thread, done.task).at(-1)!, text: 'Done: Verified merge of PR #41.', tone: 'ok' })
  const failed = setup()
  failed.p.event(failed.thread, failed.task, failed.owner, 'error', { text: 'The homebase has no GitHub remote. Add one and retry.' })
  failed.p.run("update tasks set state='failed' where id=?", failed.task)
  assert.equal(taskBeats(failed.p, failed.thread, failed.task).at(-1)!.text, 'Failed: The homebase has no GitHub remote.')
  assert.equal(taskBeats(failed.p, failed.thread, failed.task).at(-1)!.tone, 'fail')
})

test('intent and plans in the report do not support a completed claim', () => {
  const record = { result: 'We plan to merge PR #41 tomorrow. It will be deployed after review. https://example.test/pull/41', title: 'Ship #41', outcome: 'finished' as const }
  assert.match(validateSummary('PR #41 merged and deployed. https://example.test/pull/41', record).reasons.join(), /claim "merge" not asserted/)
  assert.equal(validateSummary('PR #41 is planned to merge tomorrow. https://example.test/pull/41', record).ok, false)
  assert.equal(validateSummary('PR #41 isn’t merged or deployed yet. https://example.test/pull/41', record).ok, true)
})

test('links and issue numbers must match exactly; only commit hashes may be abbreviated', () => {
  const record = { result: 'Opened PR #41 at 3f28bef6a1. https://github.com/example/ledgerd/pull/41', title: 'PR', outcome: 'finished' as const }
  assert.equal(validateSummary('Opened PR #41 at 3f28bef. https://github.com/example/ledgerd/pull/41', record).ok, true)
  assert.match(validateSummary('Opened PR #410. https://github.com/example/ledgerd/pull/41', record).reasons.join(), /unknown reference #410/)
  assert.match(validateSummary('Opened PR #41. https://github.com/example/ledgerd/pull/41-evil', record).reasons.join(), /unknown reference https:\/\/github.com\/example\/ledgerd\/pull\/41-evil/)
  assert.match(validateSummary('Opened PR #41. https://github.com/example/ledgerd/pull/4', record).reasons.join(), /unknown reference/)
})

test('a saved summary stops showing once its result is hidden, cancelled or Alpha moves', async () => {
  for (const change of ['hide', 'cancel', 'reassign'] as const) {
    const { p, task, finish, row } = setup()
    const result = finish('Fixed refund rounding; all 122 tests pass.')
    assert.equal((await ownerSummary(p, row()))?.method, 'verbatim')
    if (change === 'hide') p.run('insert into hidden_messages(event) values(?)', result)
    if (change === 'cancel') p.run('update conversation_work set cancel_requested=? where task=?', Date.now(), task)
    if (change === 'reassign') setPackAlpha(p, String(p.one('select owner from threads where id=?', p.agent('Bolt', 'Engineer', 'B', { provider: 'openai', model: 'execution-fixture' })).owner))
    assert.equal(await ownerSummary(p, { ...row(), result }), null, change)
  }
})

test('an awaited duplicate reuses the saved summary without a second call', async () => {
  const { p, finish, row } = setup()
  finish(longReport)
  const m = model(`Fixed refund rounding; the suite passes, 122 tests. PR ${link} is open, nothing merged.`)
  const first = await ownerSummary(p, row(), m.complete)
  const second = await ownerSummary(p, row(), m.complete)
  assert.deepEqual(second, first)
  assert.equal(m.calls.length, 1)
})

test('a delivery receipt moving from waiting to verified yields a new summary, never a stale one', async () => {
  const { p, task, finish, row } = setup()
  const result = finish(longReport)
  p.run('insert into conversation_deliveries values(?,?,?,?,?)', task, 'merge', 'unverified', 'Merge of PR #41 is unverified.', Date.now())
  const before = await ownerSummary(p, { ...row(), result }, model('PR #41 merged. ' + link).complete)
  assert.equal(before?.method, 'fallback')
  assert.match(before!.text, /^Work finished, delivery unconfirmed/)
  p.run("update conversation_deliveries set state='verified',detail='Verified merge of PR #41.',updated=? where task=?", Date.now(), task)
  const after = await ownerSummary(p, { ...row(), result })
  assert.notEqual(after?.basis, before?.basis)
  assert.match(after!.text, /^Done/)
  assert.equal(p.one('select count(*) n from conversation_owner_summaries where task=?', task).n, 2)
  assert.equal(p.one("select json_extract(body,'$.text') text from events where id=?", result).text, longReport)
  assert.equal(p.one('select count(*) n from conversation_work_events where task=?', task).n, 1)
})

test('summaries preserve the agent’s voice and supported claims without supplying a canned joke', async () => {
  const record = { result: 'The #212 fix was reverted. Production health is unverified.', title: 'Why double charges', outcome: 'finished' as const }
  assert.equal(validateSummary('The #212 fix was reverted, and live production health is unchecked.', record).ok, true)
  assert.match(validateSummary('Fixed it: #212 is back.', record).reasons.join(), /claim "fix" not asserted/)
  const { summaryPrompt } = await import('../runtime/owner-summary.ts')
  const prompt = summaryPrompt({ request: 'r', title: 't', result: 'x', outcome: 'failed' })
  assert.match(prompt, /Preserve the agent’s voice/)
  assert.match(prompt, /recorded state is "failed"/)
  assert.doesNotMatch(prompt, /deadpan|sidebar has agreed|competent operative/)
})


test('a live rollout claim requires positive deployment evidence', () => {
  const record = { result: 'PR #41 is open. Not deployed.', title: 'PR #41', outcome: 'finished' as const }
  assert.match(validateSummary('PR #41 is now live.', record).reasons.join(), /claim "deploy" not asserted/)
  assert.match(validateSummary('PR #41 went live.', record).reasons.join(), /claim "deploy" not asserted/)
  assert.equal(validateSummary('PR #41 is now live.', { ...record, result: 'PR #41 was deployed.' }).ok, true)
  assert.equal(validateSummary('PR #41 is now live.', { ...record, result: 'PR #41 is live.' }).ok, true)
  assert.equal(validateSummary('PR #41 is open. Live production health is unchecked.', record).ok, true)
})

const card = (p: Pack, task: string) => JSON.parse(p.one('select body from live_messages where source=?', 'task/' + task).body)

test('a saved model summary never replaces the Alpha reply in chat or on the card', async () => {
  const { p, task, finish, row } = setup()
  const result = finish(longReport)
  assert.equal(row().ownerSummary, null)
  const line = `Fixed refund rounding; the suite passes, 122 tests. PR ${link} is open, nothing merged.`
  const m = model(line), before = syncSeq(p)
  await summarizeAlphaResults(p, () => m.complete)
  assert.equal(row().result, result)
  assert.equal(p.one('select text from conversation_owner_summaries where task=?', task).text, line)
  assert.equal(row().ownerSummary, null)
  assert.equal(row().ownerSummaryMethod, null)
  assert.equal(p.one("select json_extract(body,'$.text') text from events where id=?", result).text, longReport)
  assert.equal(card(p, task).summary, longReport)
  assert.equal(card(p, task).details, longReport)
  assert.ok(syncKeys(p, before).keys.work.includes(task), 'connected clients are told to refresh the row')
  await summarizeAlphaResults(p, () => m.complete)
  assert.equal(m.calls.length, 1)
})

test('short, detailed, non-Alpha and pre-upgrade replies keep showing as written', async () => {
  const unused = model('Should not be used.')
  const short = setup()
  short.finish('- Fixed the rounding bug\n- All 122 tests pass')
  const detailed = setup('I want the full, detailed history of webhook retries. Be thorough.')
  detailed.finish(longReport)
  const other = setup(undefined, false)
  other.p.agent('Bolt', 'Engineer', 'B', { provider: 'openai', model: 'execution-fixture' })
  other.finish(longReport)
  const old = setup()
  old.finish(longReport)
  old.p.run('update conversation_work set created=1 where task=?', old.task)
  for (const { p, row } of [short, detailed, other, old]) {
    await summarizeAlphaResults(p, () => unused.complete)
    assert.equal(row().ownerSummary, null)
    assert.equal(row().ownerSummaryMethod, null)
  }
  assert.equal(unused.calls.length, 0)
})

test('a failed summary keeps the original reply visible and still surfaces delivery warnings', async () => {
  const { p, task, finish, row } = setup('Morning. How did last night go?')
  const result = finish(longReport)
  await summarizeAlphaResults(p, () => model(async () => { throw Error('offline') }).complete)
  assert.equal(row().result, result)
  assert.equal(row().ownerSummaryMethod, null)
  assert.equal(row().ownerSummary, null)
  assert.equal(card(p, task).summary, longReport)
  assert.equal(card(p, task).details, longReport)
  p.run('insert into conversation_deliveries values(?,?,?,?,?)', task, 'merge', 'unverified', 'Merge of PR #41 is unverified.', Date.now())
  assert.equal(row().ownerSummary, null)
  await summarizeAlphaResults(p, () => model('PR #41 merged. ' + link).complete)
  assert.equal(row().ownerSummary, null)
  assert.equal(row().deliveryState, 'unverified')
  assert.equal(card(p, task).status, 'blocked')
  assert.equal(card(p, task).rows[1].value, row().deliveryDetail)
  finish(longReport + '\n\nSecond pass.')
  assert.equal(row().ownerSummary, null)
})

test('reopening a Pack refreshes previously shortened replies once, preserving the original event, card and delivery', () => {
  for (const [method, delivery, status] of [
    ['fallback', null, 'succeeded'], ['model', 'waiting', 'working'],
    ['fallback', 'blocked', 'blocked'], ['model', 'unverified', 'blocked'],
  ] as const) {
    const { p, thread, task, finish } = setup('Morning. How did last night go?')
    const body = longReport.repeat(36) + '\n\nEnd of the overnight report.'
    const result = finish(body)
    const preview = method === 'fallback' ? 'Finished: Morning. Full record is on the card.' : 'The suite passes.'
    const detail = 'Waiting for the release check.'
    if (delivery) p.run('insert into conversation_deliveries values(?,?,?,?,?)', task, 'merge', delivery, detail, Date.now())
    syncConversationLiveMessage(p, task)
    const id = p.one('select id from live_messages where source=?', 'task/' + task).id
    p.run("update live_messages set body=json_set(body,'$.summary',?) where id=?", preview, id)
    p.run(`insert into conversation_owner_summaries(task,result,text,words,basis,method,created) values(?,?,?,?,?,?,?)`,
      task, result, preview, words(preview), '1/' + (delivery ?? 'none'), method, Date.now())
    p.run("delete from schema_migrations where name='inline-conversation-results'")
    const before = syncSeq(p)
    const reopen = () => new Pack(dirname(p.dir), p.id)
    p.db.close()
    const fresh = reopen()
    const [row] = conversationTasks(fresh, thread)
    assert.equal(row.result, result)
    assert.equal(row.ownerSummary, null)
    assert.equal(row.ownerSummaryMethod, null)
    assert.equal(row.deliveryState, delivery)
    assert.equal(card(fresh, task).status, status)
    if (delivery) assert.equal(card(fresh, task).rows[1].value, detail)
    assert.equal(card(fresh, task).summary, body.slice(0, 4000))
    assert.equal(card(fresh, task).details, body.slice(0, 16000))
    assert.ok(syncKeys(fresh, before).keys.work.includes(task))
    const revision = fresh.one('select revision from live_messages where id=?', id).revision
    fresh.db.close()
    const again = reopen()
    assert.equal(again.one('select revision from live_messages where id=?', id).revision, revision)
    assert.deepEqual(again.rows("select json_extract(body,'$.text') text from events where task=? and kind='text' and author!='owner'", task)
      .map(e => e.text), [body])
    again.db.close()
  }
})
