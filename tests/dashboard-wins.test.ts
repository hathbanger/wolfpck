import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { dashboardWins } from '../runtime/pack-dashboard.ts'

function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec(`create table github_watches(id integer primary key, url text, repository text,
    number integer, checked integer, status text, snapshot text);
    create table issue_build_checkpoints(task text, repository text, base text, stage text, head text);
    create table tasks(id text, owner text);
    create table roster_agents(id text);
    create table issue_build_members(member text, builder text);`)
  const insert = db.prepare('insert into github_watches values(null,?,?,?,?,?,?)')
  const add = (
    number: number,
    checked: number,
    options: { kind?: string; state?: string; status?: string; url?: string; title?: string | null; evidence?: object } = {},
  ) => {
    insert.run(
      options.url ?? `https://github.com/org/repo/pull/${number}`,
      'org/repo',
      number,
      checked,
      options.status ?? 'finished',
      JSON.stringify({
        title: options.title === undefined ? `Fix ${number}` : options.title,
        kind: options.kind ?? 'pull_request',
        state: options.state ?? 'MERGED',
        ...options.evidence,
      }),
    )
  }
  return { db, add, pack: { rows: (sql: string) => db.prepare(sql).all() } }
}

test('Good News is empty without a verified merge in this Pack', () => {
  const a = fixture(), b = fixture()
  try {
    a.add(1, 100, { state: 'CLOSED' })
    a.add(2, 200, { state: 'OPEN', status: 'watching' })
    a.add(3, 300, { kind: 'issue' })
    a.add(4, 400, { status: 'consolidated' })
    a.add(5, 500, { url: 'https://example.com/org/repo/pull/5' })
    a.add(6, 0)
    a.add(7, 700, { url: 'https://github.com/another/repo/pull/7' })
    b.add(1, 800)
    assert.deepEqual(dashboardWins(a.pack), [])
    assert.equal(dashboardWins(b.pack).length, 1)
  } finally {
    a.db.close()
    b.db.close()
  }
})

test('Good News links to the five newest confirmed merges without duplicate PRs', () => {
  const { db, add, pack } = fixture()
  try {
    for (const number of [3, 1, 6, 4, 5, 2]) add(number, number * 100)
    add(6, 590, { url: 'https://github.com/Org/Repo/pull/6/files' })
    const wins = dashboardWins(pack)
    assert.deepEqual(wins.map((w) => w.at), [600, 500, 400, 300, 200])
    assert.deepEqual(wins[0], {
      url: 'https://github.com/org/repo/pull/6',
      title: 'Fixed 6.',
      source: 'org/repo #6',
      at: 600,
      credit: null,
    })
  } finally {
    db.close()
  }
})

test('Good News leads with a short source-grounded update and uses a factual fallback', () => {
  const { db, add, pack } = fixture()
  try {
    add(5, 500, { title: ' fix(alerts)!:  provider outages no longer trigger request-failure alarms ' })
    add(4, 400, { title: 'SQLite: Keep the original timestamp' })
    add(3, 300, { title: 'fix: ' })
    add(2, 200, { title: null })
    add(1, 100, { title: '🚀'.repeat(300) })
    const wins = dashboardWins(pack)
    assert.deepEqual(wins.map(({ title }) => title), [
      'Provider outages no longer trigger request-failure alarms.',
      'SQLite: Keep the original timestamp.',
      'A pull request merged.',
      'A pull request merged.',
      '🚀'.repeat(279) + '…',
    ])
    assert.deepEqual(wins.map(({ url }) => url), [5, 4, 3, 2, 1].map(n => `https://github.com/org/repo/pull/${n}`))
  } finally {
    db.close()
  }
})

test('Good News prefers a verified Pack publication, otherwise credits the PR author and never the merger', () => {
  const { db, add, pack } = fixture()
  try {
    db.exec(`insert into tasks values ('build','worker'), ('other','other-wolf');
      insert into roster_agents values ('bolt'), ('other-wolf');
      insert into issue_build_members values ('worker','bolt');
      insert into issue_build_checkpoints values
        ('build','ORG/REPO','main','published','pack-head'),
        ('build','org/repo','main','pushing','external-head'),
        ('build','another/repo','main','published','external-head'),
        ('build','org/repo','dev','published','external-head'),
        ('build','org/repo','main','published','ambiguous'),
        ('other','org/repo','main','published','ambiguous');`)
    const external = { login: 'octocat', type: 'User' }
    const bot = { login: 'dependabot', type: 'Bot' }
    const evidence = { baseBranch: 'main', mergedBy: { login: 'maintainer' } }
    add(5, 500, { evidence: { ...evidence, head: 'pack-head', author: external } })
    add(4, 400, { evidence: { ...evidence, head: 'external-head', author: external } })
    add(3, 300, { evidence: { ...evidence, author: bot } })
    add(2, 200, { evidence: { ...evidence, head: 'ambiguous', author: external } })
    add(1, 100, { evidence })
    assert.deepEqual(dashboardWins(pack).map(win => win.credit), [
      { member: 'bolt' }, { name: 'octocat' }, { name: 'dependabot' }, { name: 'octocat' }, null,
    ])
  } finally {
    db.close()
  }
})
