import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { evaluate } from '../scripts/rsi/evaluate.ts'
import { record } from '../scripts/rsi/ledger.ts'
import { render } from '../scripts/rsi/render.ts'
import { tempPack } from './fixtures/pack.ts'
import { ensureTherapy } from '../runtime/agent-therapy.ts'
import { setReplyFeedback } from '../runtime/reply-feedback.ts'

function sample(t: TestContext) {
  const { dir } = tempPack(t)
  const report = evaluate(dir)
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const journal = record(db, { proposals: [], observations: [] }, report.at)
  const [day, week] = report.periods
  return { day, week, report, journal, html: () => render(report, journal) }
}

test('no work, ratings or rechecks give an action instead of an invented percentage', (t) => {
  const { html } = sample(t)
  const page = html()
  assert.match(page, /No matching jobs yet/)
  assert.match(page, /No ratings this period/)
  assert.match(page, /Rate a reply in chat/)
  assert.match(page, /No predictions have been checked again yet/)
  assert.doesNotMatch(page, /NaN|Infinity|0 of 0|0\.0%/)
})

test('the day and week each have their own job breakdown and comparison', (t) => {
  const { day, week, html } = sample(t)
  day.owners = [
    { jobs: 12, completed: 8, asked: 3 },
    { jobs: 10, completed: 9, asked: 1 },
  ]
  week.owners = [
    { jobs: 75, completed: 60, asked: 10 },
    { jobs: 100, completed: 75, asked: 20 },
  ]
  const page = html()
  const [daily, weekly] = [1, 7].map((days) => page.split('data-days="' + days + '"')[1].split('</section>')[0])
  assert.match(daily, /66\.7%/)
  assert.match(daily, /Down from 90\.0% in the previous 24 hours/)
  assert.match(daily, /Asked you for input<\/dt><dd>3/)
  assert.match(daily, /Unfinished without asking<\/dt><dd>1/)
  assert.doesNotMatch(daily, /80\.0%/)
  assert.match(weekly, /Up from 75\.0% in the previous 7 days/)
  assert.match(weekly, /Unfinished without asking<\/dt><dd>5/)
  assert.match(weekly, /Only input cards count as asking/)
  assert.match(weekly, /98% is a reference/)
})

test('repeat counts rank ahead of single incidents and keep the right prior row', (t) => {
  const { week, html } = sample(t)
  const [curr, prev] = week.sessions
  Object.assign(
    curr.find((x) => x.key === 'logs')!,
    { affected: 90, repeated: 1 },
  )
  Object.assign(
    curr.find((x) => x.key === 'workflow')!,
    { affected: 24, repeated: 12 },
  )
  prev.find((x) => x.key === 'workflow')!.repeated = 7
  const page = html().split('data-days="7"')[1]
  assert.match(page, /12 jobs<\/b>, agents tried to read missing GitHub workflow files more than once/)
  const first = page.split('<table class="comparison">')[1].split('<tbody>')[1].split('</tr>')[0]
  assert.match(first, /Missing workflow files[\s\S]*12 jobs<\/td>\s*<td>7/)
})

test('the next step follows actual ratings and later checks, while experiment results stay separate', (t) => {
  const { report, week, html, journal } = sample(t)
  const f = week.feedback[0]
  Object.assign(f, { ratings: 5, repeats: 1 })
  report.feedbackQueue.reviewable = 1
  assert.match(html(), /Review a repeated problem/)
  Object.assign(f, { reviewed: 1, applied: 1 })
  Object.assign(report.feedbackQueue, { reviewable: 0, waiting: 1 })
  assert.match(html(), /Watch the next similar job/)
  Object.assign(f, { checked: 3, passing: 2 })
  Object.assign(report.feedbackQueue, { waiting: 0, missed: 1 })
  Object.assign(week.previous, { jobs: 2, calls: 2, measured: 1 })
  Object.assign(journal, { hits: 12, cleared: 5 })
  report.trial.incomplete = true
  report.policies.push({ name: '<unsafe & private>', threshold: 1, held: false, hits: 12, sample: 12 })
  const page = html()
  assert.match(page, /2 of 3 later checks passed/)
  assert.match(page, /Review a missed check/)
  assert.match(page, /Incomplete · 1 of 2 calls measured/)
  assert.match(page, /New reminders on hold/)
  assert.match(page, /&lt;unsafe &amp; private&gt;/)
  assert.doesNotMatch(page, /<unsafe & private>/)
  assert.doesNotMatch(page.split('data-panel="experiment"')[0], /70\.6%/)
  assert.match(page, /70\.6%/)
})

test('current advice follows the review queue even when the selected period still counts both ratings', (t) => {
  const { p, dir, threads } = tempPack(t, { agents: ['Ada'] })
  const thread = threads.Ada
  const member = p.one('select owner from threads where id=?', thread).owner
  ensureTherapy(p)
  for (const prompt of ['Run unit tests.', 'Check the build.']) {
    const task = p.message(thread, prompt)
    const event = p.event(thread, task, member, 'text', { text: 'Are you sure?' })
    setReplyFeedback(p, undefined, { thread, event, expected: null, verdict: 'unnecessary' })
  }
  const now = Date.now() + 1000
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const journal = record(db, { proposals: [], observations: [] }, now)
  function view() {
    const report = evaluate(dir, now)
    assert.equal(report.periods[1].feedback[0].repeats, 1)
    return render(report, journal)
  }
  assert.match(view(), /Review a repeated problem/)
  p.run(
    `insert into therapy_sessions(id,member,opened_by,opened_actor,trigger,incident,state,base_role,base_memory,created)
    values('case',?,'owner','owner','reply_feedback','{"feedback":{"verdict":"unnecessary"}}','open','','',?)`,
    member,
    now - 300,
  )
  assert.match(view(), /Continue your feedback session/)
  assert.doesNotMatch(view(), /Review a repeated problem/)
  p.run("update therapy_sessions set state='rejected',closed=?", now - 200)
  assert.match(view(), /Review a repeated problem/)
  assert.doesNotMatch(view(), /Continue your feedback session/)
  p.run("update therapy_sessions set state='applied'")
  p.run("insert into therapy_watch values('case',?,?,'[]','watching',?)", member, now - 200, now - 100)
  assert.match(view(), /Watch the next similar job/)
  assert.doesNotMatch(view(), /Review a repeated problem/)
  p.run(`update therapy_watch set runs='[{"pass":true}]'`)
  assert.match(view(), /Follow the next checks/)
  p.run(`update therapy_watch set runs='[{"pass":false}]'`)
  assert.match(view(), /Review a missed check/)
  p.run("update therapy_watch set state='rolled_back'")
  assert.match(view(), /Review a repeated problem/)
  assert.doesNotMatch(view(), /Review a missed check|Watch the next similar job/)
  p.run("update therapy_sessions set state='closed'")
  p.run('update reply_feedback set at=at-18*86400000')
  // The earlier ratings no longer appear in this week's totals but remain actionable.
  const current = evaluate(dir, now)
  assert.equal(current.periods[1].feedback[0].ratings, 0)
  assert.equal(current.feedbackQueue.reviewable, 1)
  assert.match(render(current, journal), /Review a repeated problem/)
})

test('side quests compare goals separately from checks and keep early stops visible', (t) => {
  const { week, html } = sample(t)
  Object.assign(week.quests[0], {
    started: 4,
    met: 1,
    unmet: 1,
    stopped: 1,
    open: 1,
    checks: 2,
    passed: 1,
    unverified: 1,
    overlapping: 1,
    answered: 1,
  })
  Object.assign(week.quests[1], { started: 2, met: 1, stopped: 1 })
  const page = html()
  assert.match(page, /1 of 4 quests met the goal/)
  assert.match(page, /Stopped<\/th><td>1<\/td><td>1/)
  assert.match(page, /Unverified<\/th><td>1<\/td><td>0/)
  assert.match(page, /Cited in a verified return<\/th><td>0/)
  assert.match(page, /A reply followed before the command ended in 1 of those cases/)
})
