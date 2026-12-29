import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from '../runtime/apps/compiler.ts'
import { appsCommand } from '../runtime/apps/runtime.ts'
import { templates } from '../runtime/apps/templates.ts'
import { enableWatchMerge } from '../runtime/apps/watch-merge.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'

test('retiring the Babysitting app keeps every watch, merge setting and receipt, and sends old calls to github.watch', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'retired-app-'))
  const id = randomUUID()
  let p = new Pack(dir, id, 'Reviews')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Tally', 'Watches pull requests', 'T', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const built = await build(templates['issue-queue'])
  for (const app of ['babysitting', 'pr-desk', 'babysitting-ref']) {
    p.run('insert into apps values(?,?,?,?)', app, app, member, thread)
    p.run('insert into app_installs(app,version,grants) values(?,?,?)', app, app + '-v1', '["github","sentry","tasks"]')
    p.run(
      'insert into app_versions values(?,?,?,?,?,?,?)',
      app + '-v1',
      app,
      JSON.stringify({ ...built.pkg, id: app }),
      built.bundle,
      JSON.stringify(built.compiled),
      built.preview,
      1,
    )
    p.run('insert into app_pins values(?,?)', app, thread)
    p.run("insert into app_history(app,version,thread,event,at) values(?,?,?,'Activated',1)", app, app + '-v1', thread)
  }
  for (const [number, merge] of [
    [41, false],
    [42, true],
  ] as const) {
    const watch = randomUUID()
    p.run(
      `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
        values(?,?,?,'example/repo',?,?,'[]',?,'watching',1,999)`,
      watch,
      member,
      thread,
      number,
      'https://github.com/example/repo/pull/' + number,
      JSON.stringify({ kind: 'pull_request', state: 'OPEN', head: 'a'.repeat(40), baseBranch: 'main' }),
    )
    p.run('insert into watch_care(watch) values(?)', watch)
    if (merge) enableWatchMerge(p, watch, 'main', false)
  }
  const kept = [
    'github_watches',
    'watch_care',
    'watch_merge',
    'app_versions',
    'app_history',
    'app_requests',
    'app_builds',
  ]
  const read = (tables: string[]) => tables.map((table) => p.rows(`select * from ${table} order by rowid`))
  const before = read(kept)
  const reopen = () => {
    p.db.close()
    p = new Pack(dir, id)
  }
  p.db.exec("drop table app_retirements; delete from schema_migrations where name='retired-babysitting-app'")
  reopen()
  assert.deepEqual(read(kept), before)
  assert.equal(before[2].length, 1)
  assert.deepEqual(
    p.rows('select app from app_pins').map((r) => r.app),
    ['babysitting-ref'],
  )
  assert.deepEqual(p.rows('pragma foreign_key_check'), [])
  const retired = read(['app_installs', 'app_retirements', 'app_pins'])
  reopen()
  assert.deepEqual(read(['app_installs', 'app_retirements', 'app_pins']), retired)
  assert.deepEqual(read(kept), before)

  const call = (command: string, args: object) => appsCommand(p, command, { thread, ...args })
  const list = await call('appsList', {})
  assert.deepEqual(
    list.apps.map((app: { id: string }) => app.id),
    ['babysitting-ref'],
  )
  for (const app of ['babysitting', 'pr-desk'])
    assert.match((await call('appsOpen', { app })).retired, /now in Routines/)
  assert.equal((await call('appsOpen', { app: 'babysitting-ref' })).app, 'babysitting-ref')
  await assert.rejects(call('appsManage', { app: 'babysitting', action: 'enable' }), /now in Routines/)
  await assert.rejects(
    call('appsManage', { app: 'pr-desk', action: 'activate', version: 'pr-desk-v1' }),
    /now in Routines/,
  )

  p.message(thread, 'Babysit #42')
  const task = p.claim()!
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, task.id, '{}')
  const agent = (tool: 'apps.invoke' | 'apps.list' | 'apps.author', input: object) =>
    invoke(p, agentPrincipal(p, task, run), tool, input)
  const old = await agent('apps.invoke', {
    app: 'babysitting',
    tool: 'babysit',
    requestId: randomUUID(),
    input: { target: '#42' },
  })
  assert.equal(old.outcome, 'failed')
  assert.match(old.summary, /github\.watch.*action=start.*care=true.*watcher/)
  const draft = await agent('apps.author', { action: 'draft', app: 'babysitting' })
  assert.match(draft.summary, /github\.watch/)
  const catalog = await agent('apps.list', {})
  assert.deepEqual(
    (catalog.data as { apps: { id: string }[] }).apps.map((app) => app.id),
    ['babysitting-ref'],
  )
  assert.deepEqual(read(['github_watches', 'app_requests']), [before[0], before[5]])
})
