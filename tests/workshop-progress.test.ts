import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { installPermissionCases } from '../runtime/workshop/permissions-cases.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { workshopBrief, workshopProgress } from '../runtime/workshop/progress.ts'
import { countWorkshopUpdates, pendingNotificationItems } from '../runtime/pack-inbox.ts'
import { comparable, series, takeaway, valueOf } from '../ui/workshop-metrics.ts'

const day = 86400000
function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'workshop-progress-'))
  const p = new Pack(base, randomUUID(), 'Storefront')
  const w = createWorkshop(base, new Set([p]), developmentCheckout)
  t.after(() => {
    w.db.close()
    p.db.close()
    rmSync(base, { recursive: true, force: true })
  })
  installReviews(w)
  installSkillTables(w)
  const { dexter, thread } = workshopIdentity(w)!
  const who = p.agent('Rivet', 'Build things', 'R', { provider: 'ollama', model: 'fixture' })
  const wolf = p.one('select owner from threads where id=?', who).owner
  const now = Date.now()
  const progress = () => workshopProgress(w, new Map([[p.id, p]]), now, 7)
  w.run("insert or ignore into skill_content(ref,body) values('demo','demo')")
  for (const [version, author] of [
    [1, dexter],
    [2, 'Wolfpack'],
  ])
    w.run(
      "insert into skill_versions values('pack',?,'ship-safely',?,'Test','demo',?,?)",
      p.id,
      version,
      author,
      now - 30 * day,
    )
  function use(ago: number, outcome: string | null, version = 1, agent = wolf, pack = p.id) {
    w.run(
      "insert into skill_uses(id,scope,owner,name,version,pack,agent,run,at,outcome) values(?,'pack',?,'ship-safely',?,?,?,?,?,?)",
      randomUUID(),
      p.id,
      version,
      pack,
      agent,
      randomUUID(),
      now - ago * day,
      outcome,
    )
  }
  return { w, p, thread, dexter, now, progress, use }
}

test('impact credits the exact author and distinct recipients, with no gaps or duplicate window boundaries', (t) => {
  const { progress, use } = fixture(t)
  assert.equal(valueOf(progress().current, 'rate'), null)
  use(14, 'applied')
  use(7, 'failed')
  use(6.99, 'applied')
  use(6.7, 'applied')
  use(3, 'skipped')
  use(2, null)
  use(1, 'failed')
  use(0, 'applied')
  use(0, 'applied', 2)
  use(-1, 'applied')
  const r = progress()
  assert.equal(comparable(r), true)
  assert.deepEqual([r.current.worked, r.current.failed, r.current.unknown, r.current.skipped], [3, 1, 1, 1])
  assert.deepEqual([r.prior.worked, r.prior.failed], [0, 1])
  assert.equal(valueOf(r.current, 'rate'), 75)
  assert.deepEqual(series(r.current, 'rate'), [100, null, null, null, null, 0, 100])
  assert.deepEqual(series(r.current, 'wolves'), [1, 1, 1, 1, 1, 1, 1])
  assert.deepEqual(series(r.current, 'worked'), [2, 2, 2, 2, 2, 2, 3])
  assert.equal(r.people[0].helpful, 3)
  assert.equal(r.recipients[0].name, 'Storefront')
  assert.deepEqual(r.wins[0].names, ['Rivet'])
})

test('big headlines require measured results and comparisons need enough history', (t) => {
  const { progress, use } = fixture(t)
  assert.match(takeaway(progress()).title, /Waiting/)
  use(1, 'applied')
  use(1, 'applied', 1, randomUUID(), randomUUID())
  assert.equal(comparable(progress()), false)
  assert.doesNotMatch(takeaway(progress()).title, /sweep/)
  for (let i = 0; i < 48; i++) use(1, 'applied')
  assert.match(takeaway(progress()).title, /clean sweep/)
  use(1, 'failed')
  for (let i = 0; i < 50; i++) use(8, i < 15 ? 'failed' : 'applied')
  assert.doesNotMatch(takeaway(progress()).title, /cliff/)
  use(16, 'applied')
  assert.match(takeaway(progress()).title, /cliff/)
})

test('the news list retains quiet updates and excludes hidden items, while real decisions and recoveries still alert', (t) => {
  const { w, dexter, thread } = fixture(t)
  function post(title: string, win?: string) {
    const event = w.event(thread, null, dexter, 'text', { text: title, skillRelease: title, workshopWin: win })
    w.run('insert into dexter_watch_recoveries values(?)', event)
    return event
  }
  post('New lesson')
  const hidden = post('Hidden')
  w.run('insert into hidden_messages(event) values(?)', hidden)
  const win = post('Tests passed', 'The blocked test passed again')
  const task = w.message(thread, 'Release checklist')
  w.run("update tasks set state='waiting_for_approval' where id=?", task)
  const id = randomUUID()
  w.run("insert into operations values(?,?,'coding.edit','{}','pending')", id, task)
  const approval = w.event(thread, task, dexter, 'approval', { id })
  assert.equal(countWorkshopUpdates(w), 2)
  assert.deepEqual(
    workshopBrief(w).news.map((n) => n.title),
    ['Tests passed', 'New lesson'],
  )
  assert.equal(workshopBrief(w).decisions[0].id, approval)
  assert.deepEqual(
    pendingNotificationItems(w).map((r) => r.id),
    [win, approval],
  )
  w.run("update operations set state='denied' where id=?", id)
  assert.deepEqual(workshopBrief(w).decisions, [])
})

test('multiple replies on one completed job are one job and do not imply a helpful lesson', (t) => {
  const { w, progress, thread, dexter, now } = fixture(t)
  const task = w.message(thread, 'Write a checklist')
  for (const timestamp of [now - day * 3, now - day]) {
    const event = w.event(thread, task, dexter, 'text', { text: 'Checklist updated.' })
    w.run('update events set at=? where id=?', timestamp, event)
  }
  w.run("update tasks set state='completed' where id=?", task)
  const a = progress().people.find((m) => m.id === dexter)!
  assert.equal(a.total, 1)
  assert.equal(a.helpful, 0)
  assert.deepEqual(a.jobs, [0, 0, 0, 0, 0, 1, 0])
})

test('only successful access retries earn credit, once per operation even when two permissions changed', (t) => {
  const { w, p, progress, thread, dexter, now } = fixture(t)
  installPermissionCases(w)
  const task = w.message(thread, 'Check access')
  const id = randomUUID()
  w.run(
    `insert into workshop_permission_cases(id,source_pack,source_task,source_thread,source_member,source_root,authority,mode,original,request,task,created)
    values(?,?,?,?,?,?,'owner','repair','{}','{}',?,?)`,
    id,
    p.id,
    task,
    thread,
    dexter,
    task,
    task,
    now - day,
  )
  function record(state: string, receipt?: string) {
    w.run(
      `insert into workshop_permission_repairs(id,case_id,kind,pack,subject,resource,desired,before_state,state,created,verification)
      values(?,?,'tool',?,'Pack','source.read','{}','{}','verified',?,?)`,
      randomUUID(),
      id,
      p.id,
      now - day,
      JSON.stringify({ state, receipt }),
    )
  }
  for (const state of ['grant_only', 'revoked', 'awaiting_retry', 'blocked']) record(state, randomUUID())
  record('operation_verified')
  assert.equal(progress().people.find((a) => a.id === dexter)!.repairs, 0)
  assert.equal(progress().recipients.length, 0)
  const receipt = randomUUID()
  record('operation_verified', receipt)
  record('operation_verified', receipt)
  const result = progress()
  assert.equal(result.people.find((a) => a.id === dexter)!.repairs, 1)
  assert.equal(result.recipients.find((r) => r.id === p.id)!.repairs, 1)
})
