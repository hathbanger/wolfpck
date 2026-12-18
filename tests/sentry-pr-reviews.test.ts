import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { dashboardSentryPrReviews, importSentryPrReviews, sentryPrReviewSchema } from '../runtime/sentry-pr-reviews.ts'
import { packOutcomesSchema, dashboardOutcomes, sentryResolutions } from '../runtime/pack-outcomes.ts'
import { sentryReviewFixture } from './fixtures/sentry-pr-review.ts'

test('scoped reviewed pairs remain separate from provider activity across stale or repeated observations', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec("create table agents(id text primary key); insert into agents values('reporter');")
    db.exec(sentryPrReviewSchema + ';' + packOutcomesSchema)
    const p = {id: randomUUID(), run: (sql: string, ...args: (string | number)[]) => db.prepare(sql).run(...args),
      rows: (sql: string) => db.prepare(sql).all() }
    assert.equal(dashboardSentryPrReviews(p), null)
    const now = Date.now(), input = sentryReviewFixture(p.id, now - 1000)
    assert.throws(() => importSentryPrReviews(p, {...input, pack:randomUUID()}), /scope/)
    assert.throws(() => importSentryPrReviews(p, {...input, rows:[{...input.rows[0], prUrl:'https://github.com/other/repo/pull/15330'}]}), /scope/)
    assert.throws(() => importSentryPrReviews(p, {...input, rows:[...input.rows,{...input.rows[0], verdict:'conflict'}]}), /Conflicting/)
    importSentryPrReviews(p, {...input, rows:[...input.rows,input.rows[0]]})
    importSentryPrReviews(p, input)
    const view = dashboardSentryPrReviews(p)!
    assert.equal(view.openPrs, 3)
    assert.equal(view.expected, 1)
    assert.equal(view.diagnostics, 4)
    assert.equal(view.rows.length, 5)
    assert.equal(view.rows.some(r => r.number === 15330 && r.issue === 'ACME-WEB-DX'), false)
    assert.equal(view.provider, 'unavailable')
    assert.equal(dashboardOutcomes(p).length, 0)
    const issueUrl = input.rows[0].issueUrl
    const [closure] = sentryResolutions({organizationSlug:'demo',issueId:'ACME-WEB-9J',issueUrl,
      activity:[{id:'proof',type:'set_resolved',dateCreated:new Date(now).toISOString()}]}, 'demo','ACME-WEB-9J', 'Review fixture',now)
    for (let i=0;i<2;i++) p.run('insert or ignore into pack_outcomes values(?,?,?,?,?,?,?,?)',
      'sentry.resolved',closure.key,closure.url,closure.title,closure.at,'reporter','Reporter','invocation')
    importSentryPrReviews(p, {...input, checkedAt:now, rows:input.rows.map((r,i) => i ? r : {...r, observedHead:'b'.repeat(40)})})
    importSentryPrReviews(p, input)
    const stale = dashboardSentryPrReviews(p, now + 86401_000)!
    assert.equal(stale.stale, true)
    assert.equal(stale.rows.length, 5)
    assert.equal(stale.expected, 0)
    assert.equal(dashboardOutcomes(p).length, 1)
  } finally { db.close() }
})
