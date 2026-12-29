import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { agentApps, appsCommand } from '../runtime/apps/runtime.ts'
import { accountToolkit, piToolkit } from '../runtime/toolkit/adapters.ts'
import { agentPrincipal, ownerPrincipal, invoke, syncHomebase } from '../runtime/toolkit/host.ts'
import { updateAutomaticSearch } from '../runtime/toolkit/toolkit-state.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { build, isolated } from '../runtime/apps/compiler.ts'
import { galleryFixtures, templates } from '../runtime/apps/templates.ts'
import { inspectAppLayout } from '../runtime/apps/layout.ts'
import {
  reviewEvidence,
  checkEvidence,
} from '../runtime/apps/pr-observation.ts'
import {
  assistBlocker,
  configureWatch,
  watchPolicy,
} from '../runtime/apps/watch-policy.ts'
import { manageWatches } from '../runtime/github-watches.ts'

test('layout broker rejects invalid and cancelled work before starting a browser', async () => {
  const signal = new AbortController().signal
  await assert.rejects(inspectAppLayout(['one view'], signal), /Invalid preview/)
  await assert.rejects(inspectAppLayout(['', 'x'.repeat(192001)], signal), /Invalid preview/)
  const reason = Error('Builder cancelled')
  await assert.rejects(inspectAppLayout(['', ''], AbortSignal.abort(reason)), reason)
})

test('app drafts, isolated React previews, shared typed execution, version fences, migration recovery and scoped actions across restart', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-app-unit-'))),
    id = randomUUID()
  let p = new Pack(dir, id, 'Apps proof')
  const thread = p.agent('Triage', 'Investigate', 'T', {
      provider: 'ollama',
      model: 'fixture',
    }),
    second = p.agent('Patch', 'Review', 'P', {
      provider: 'ollama',
      model: 'fixture',
    })
  const member = p.one('select owner from threads where id=?', thread).owner
  const call = (command: string, a: Record<string, unknown> = {}) =>
    appsCommand(p, command, { thread, ...a })
  try {
    const preview = await call('appsInstall', { template: 'image-gallery' })
    assert.match(preview.bundle, /WolfpackComponent/)
    assert.equal(preview.preview, true)
    await assert.rejects(
      call('appsAction', {
        token: preview.token,
        id: 'fixture:poster@1',
        revision: '1',
        action: 'Investigate',
        requestId: randomUUID(),
      }),
      /Preview/,
    )
    await call('appsManage', {
      app: preview.app,
      version: preview.version,
      action: 'activate',
    })
    await assert.rejects(
      call('appsCall', { token: preview.token, method: 'snapshot' }),
      /closed/,
    )
    const v = await call('appsOpen', { app: preview.app }),
      v2 = await call('appsOpen', { app: preview.app, thread: second })
    const rpc = (token: string, method: string, args: object = {}) =>
      call('appsCall', { token, method, args })
    const reference = 'fixture:poster@1',
      key = randomUUID()
    await rpc(v.token, 'preferences', { value: { filter: 'Favorites' } })
    assert.deepEqual(
      (await call('appsOpen', { app: preview.app, thread: second }))
        .preferences,
      {},
    )
    await rpc(v.token, 'select', { id: reference })
    await assert.rejects(rpc(v.token, 'select', { id: 'inaccessible' }))
    assert.deepEqual(
      (
        await rpc(v.token, 'invoke', {
          tool: 'set_favorite',
          input: { id: reference, on: true },
          requestId: key,
        })
      ).value,
      [reference],
    )
    assert.deepEqual(
      (
        await rpc(v.token, 'invoke', {
          tool: 'set_favorite',
          input: { id: reference, on: true },
          requestId: key,
        })
      ).value,
      [reference],
    )
    await assert.rejects(
      rpc(v.token, 'invoke', {
        tool: 'set_favorite',
        input: { id: reference, on: false },
        requestId: key,
      }),
      /already used/,
    )
    assert.match((await rpc(v.token, 'snapshot')).status[0], /Example assets/)
    const t = p.message(
      thread,
      'Add an app backing tool and button for comparing favorites.',
    )
    p.run(
      "update tasks set state='running',epoch=epoch+1,started=? where id=?",
      Date.now(),
      t,
    )
    const task = p.one('select * from tasks where id=?', t),
      seg = randomUUID()
    p.run(
      'insert into segments values(?,?,?,?,NULL,NULL,NULL,?)',
      seg,
      thread,
      t,
      p.one('select binding from threads where id=?', thread).binding,
      '{}',
    )
    const c = agentPrincipal(p, task, seg),
      signal = new AbortController().signal,
      adapter = accountToolkit(p, c, signal)
    const agent = async (id: string, input: object) => {
      const r = await adapter.call(id, input)
      assert.equal(r.outcome, 'ok', r.summary)
      return r.data as Record<string, any>
    }
    assert.equal(
      (
        await agent('apps.invoke', {
          app: v.app,
          version: v.version,
          tool: 'library',
          input: {},
        })
      ).value.favorites[0],
      reference,
    )
    const pi = piToolkit(p, c, signal).find(
      (x) => x.name === 'pack_tools_call',
    )!
    const viaPi = await pi.execute(
      randomUUID(),
      { tool: 'apps.invoke', input: {
        app: v.app,
        version: v.version,
        tool: 'set_favorite',
        input: { id: reference, on: false },
        requestId: randomUUID(),
      } },
      signal,
      undefined,
      {} as Parameters<typeof pi.execute>[4],
    )
    assert.match(JSON.stringify(viaPi.content), /"?ok/)
    assert.deepEqual(
      (await rpc(v.token, 'invoke', { tool: 'library', input: {} })).value
        .favorites,
      [],
    )
    const author = (a: object) => agent('apps.author', a)
    const { draft } = await author({ action: 'draft', app: v.app })
    const edit = (file: string, content: unknown) =>
      author({
        action: 'edit',
        draft,
        file,
        content:
          typeof content === 'string' ? content : JSON.stringify(content),
      })
    const updated = structuredClone(templates['image-gallery'])
    updated.tools.push({
      ...updated.tools[0],
      name: 'version_count',
      code: 'function handle({records}){return {value:new Set(records.map(r=>r.revision)).size}}',
    })
    updated.tests.push({ tool: 'version_count', input: {}, expected: 2 })
    await edit('tools', updated.tools)
    await edit('tests', updated.tests)
    await edit('ui', 'function View(){return <')
    const invalid = await adapter.call('apps.author', {
      action: 'build',
      draft,
    })
    assert.equal(invalid.outcome, 'failed')
    assert.equal((await call('appsOpen', { app: v.app })).version, v.version)
    await edit(
      'ui',
      updated.ui.replace(
        '<h1>Image Gallery</h1>',
        "<h1>Image Gallery</h1><button onClick={()=>invoke('version_count',{})}>Count versions</button>",
      ),
    )
    const next = await author({ action: 'build', draft })
    assert.match(next.preview, /Count versions/)
    await author({ action: 'activate', app: v.app, version: next.version })
    await assert.rejects(rpc(v2.token, 'snapshot'), /closed/)
    const current = await call('appsOpen', { app: v.app })
    assert.equal(current.selected.id, reference)
    assert.equal(
      (await rpc(current.token, 'invoke', { tool: 'version_count' })).value,
      2,
    )
    const action = {
      token: current.token,
      id: reference,
      revision: '1',
      action: 'Investigate',
      requestId: randomUUID(),
    }
    const job = await call('appsAction', action)
    assert.equal((await call('appsAction', action)).task, job.task)
    assert.equal(
      (await call('appsAction', { ...action, requestId: randomUUID() })).task,
      job.task,
    )
    assert.equal(
      p.one('select thread from tasks where id=?', job.task).thread,
      thread,
    )
    await call('appsManage', { app: v.app, action: 'unpin' })
    assert.equal(
      p.one('select state from tasks where id=?', job.task).state,
      'queued',
    )
    await call('appsManage', {
      app: v.app,
      action: 'rollback',
      version: v.version,
    })
    await assert.rejects(rpc(current.token, 'snapshot'))
    await call('appsManage', { app: v.app, action: 'disable' })
    await assert.rejects(call('appsOpen', { app: v.app }))
    assert.equal(
      p.one(
        'select cancelled from roots where id=(select root from tasks where id=?)',
        job.task,
      ).cancelled,
      1,
    )
    p.db.close()
    p = new Pack(dir, id)
    await call('appsManage', { app: v.app, action: 'enable' })
    const restored = await call('appsOpen', { app: v.app })
    assert.deepEqual(restored.preferences, { filter: 'Favorites' })
    assert.equal(restored.version, v.version)
    p.run('insert into kit_denials values(?,?)', member, 'apps.invoke')
    await assert.rejects(rpc(restored.token, 'snapshot'))
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
test('bounded app compiler rejects invalid declarations and unavailable dependencies and limits handler execution', async () => {
  assert.equal(
    await isolated(
      'JSON.stringify([typeof process,typeof require,typeof fetch].join(" "))',
    ),
    'undefined undefined undefined',
  )
  await assert.rejects(isolated('for(;;){}'), /interrupt/i)
  const base = templates['pr-desk']
  for (const bad of [
    { ...base, ui: 'import X from "fs";function View(){return null}' },
    { ...base, ui: 'function View({records}){return records.length ? <p>Full</p> : null}' },
    { ...base, ui: 'function View(){return <a href="https://example.com">Open item</a>}' },
    { ...base, capabilities: ['shell'] },
    { ...base, stateSchema: { type: 'object', pattern: 'x' } },
    { ...base, tools: [{ ...base.tools[0], writes: true }] },
  ])
    await assert.rejects(build(bad))
})
test('PR observation reconciles head, statuses, incomplete pages and outdated unresolved threads', async () => {
  const pr = {
    id: 'PR1',
    headRefOid: 'a',
    commits: {
      nodes: [
        {
          commit: {
            oid: 'a',
            statusCheckRollup: {
              state: 'SUCCESS',
              contexts: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  { context: 'legacy', state: 'SUCCESS' },
                  { name: 'lint', conclusion: 'SKIPPED' },
                ],
              },
            },
          },
        },
      ],
    },
    reviewThreads: {
      nodes: [{ isResolved: false, isOutdated: true }],
      pageInfo: { hasNextPage: true, endCursor: 'after' },
    },
  }
  assert.equal(checkEvidence(pr).checks[1].state, 'SKIPPED')
  assert.equal(checkEvidence({ ...pr, headRefOid: 'b' }).ci, '')
  assert.equal(checkEvidence({ ...pr, commits: { nodes: [] } }).ci, '')
  assert.equal(
    (
      await reviewEvidence(pr, async () => ({
        ...pr,
        reviewThreads: {
          nodes: [{ isResolved: true }],
          pageInfo: { hasNextPage: false },
        },
      }))
    ).threads,
    1,
  )
  await assert.rejects(
    reviewEvidence(pr, async () => ({ ...pr, headRefOid: 'b' })),
  )
  assert.equal(
    (await reviewEvidence({ ...pr, reviewThreads: null }, async () => pr))
      .threads,
    null,
  )
})
test('canonical PR ownership, shared subscriptions and persisted assistance limits over distinct heads', async () => {
  const dir = realpathSync(
      mkdtempSync(join(tmpdir(), 'wolfpack-watch-policy-')),
    ),
    id = randomUUID()
  let p = new Pack(dir, id, 'Watch')
  try {
    const add = (n: string) =>
      p.one(
        'select owner from threads where id=?',
        p.agent(n, 'Review', n, { provider: 'ollama', model: 'test' }),
      ).owner
    const members = [add('A'), add('B')]
    const now = Date.now(),
      url = 'https://github.com/demo/app/pull/21'
    for (const m of members) {
      const c = ownerPrincipal(p, m)
      await manageWatches(
        p,
        c,
        { action: 'start', target: url, assist: true },
        async () => ({
          configuredRepository: 'demo/app',
          issues: [
            {
              number: 21,
              tracking: {
                providerId: 'PR_xyz',
                repositoryId: 'R_xyz',
                head: 'a',
                ci: 'SUCCESS',
                linked: [],
              },
              kind: 'pull_request',
              labels: [],
              title: 'Review',
              url,
              state: 'OPEN',
            },
          ],
        }),
        c.guard,
      )
    }
    assert.equal(p.one('select count(*) n from github_watches').n, 1)
    assert.equal(p.one('select count(*) n from watch_subscribers').n, 1)
    const w = p.one('select * from github_watches')
    const attempt = (stamp: string, time: number) => {
      p.run(
        'insert into watch_events(watch,stamp,detail,at) values(?,?,?,?)',
        w.id,
        stamp,
        'Failed check',
        time,
      )
      return assistBlocker(p, w, watchPolicy(p, w.id), stamp, time)
    }
    const one = attempt('a', now)!
    p.run("update tasks set state='completed' where id=?", one)
    assert.equal(attempt('b', now + 10000), undefined)
    for (let i = 1; i <= 2; i++) {
      const task = attempt('next' + i, now + i * 3600000)!
      p.run("update tasks set state='completed' where id=?", task)
    }
    p.db.close()
    p = new Pack(dir, id)
    assert.equal(attempt('fourth', now + 4 * 3600000), undefined)
    assert.equal(watchPolicy(p, w.id).used, 3)
    configureWatch(p, w.id, { minutes: 35 }, now)
    assert.equal(
      p.one('select next_at from github_watches').next_at,
      now + 35 * 60000,
    )
    for (let i = 0; i < 3; i++) {
      const task = attempt('failing-' + i, now + (25 + i) * 3600000)
      assert(task)
      p.run("update tasks set state='blocked' where id=?", task)
    }
    assert.equal(attempt('after-failures', now + 28 * 3600000), undefined)
    assert.equal(watchPolicy(p, w.id).assist, 0)
    assert.equal(p.one('select status from github_watches').status, 'watching')
    configureWatch(p, w.id, { assist: true }, now + 29 * 3600000)
    assert.equal(attempt('after-owner-reset', now + 30 * 3600000), undefined)
    assert.equal(watchPolicy(p, w.id).used, 3)
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('state schema activation is transactional, checks running work and rollback compatibility, and preserves good state on a failed migration', async () => {
  const dir = realpathSync(
      mkdtempSync(join(tmpdir(), 'wolfpack-app-migration-')),
    ),
    p = new Pack(dir, randomUUID(), 'Migrations')
  try {
    const thread = p.agent('Dev', 'Build', 'D', {
      provider: 'ollama',
      model: 'fixture',
    })
    const member = p.one('select owner from threads where id=?', thread).owner,
      c = ownerPrincipal(p, member),
      signal = new AbortController().signal
    const { agentApps } = await import('../runtime/apps/runtime.ts')
    const author = (input: object) =>
      agentApps(p, c, 'apps.author', input, signal) as Promise<
        Record<string, any>
      >
    const app = 'migration-lab'
    const saved = await author({ action: 'draft', app, template: 'pr-desk' })
    const base = await author({ action: 'build', draft: saved.draft })
    await author({ action: 'activate', app, version: base.version })
    const { draft } = await author({ action: 'draft', app })
    const edit = (file: string, content: string) =>
      author({ action: 'edit', draft, file, content })
    const schema = {
      type: 'object',
      properties: { count: { type: 'integer' } },
      required: ['count'],
    }
    await edit('stateSchema', JSON.stringify(schema))
    await edit('initialState', '{"count":0}')
    await edit(
      'migrate.ts',
      'function handle(){return {value:{count:"wrong"}}}',
    )
    let next = await author({ action: 'build', draft })
    await assert.rejects(
      author({ action: 'activate', app, version: next.version }),
      /schema/,
    )
    assert.equal(
      p.one('select version from app_installs where app=?', app).version,
      base.version,
    )
    await edit('migrate.ts', 'function handle(){return {value:{count:7}}}')
    next = await author({ action: 'build', draft })
    const task = p.message(thread, 'Pending work')
    p.run(
      'insert into app_requests values(?,?,?,?,?,?,?,?)',
      app,
      base.version,
      thread,
      randomUUID(),
      '{}',
      '{}',
      task,
      Date.now(),
    )
    await assert.rejects(
      author({ action: 'activate', app, version: next.version }),
      /active app tasks/,
    )
    p.run("update tasks set state='completed' where id=?", task)
    await author({ action: 'activate', app, version: next.version })
    assert.deepEqual(
      JSON.parse(
        p.one('select state from app_installs where app=?', app).state,
      ),
      { count: 7 },
    )
    const restoreOptions = async () => (await appsCommand(p, 'appsList', { thread })).apps.find((a: any) => a.id === app).versions
    assert.match((await restoreOptions())[0].blocked, /schema is incompatible with the saved state/)
    const installed = () => ({ ...p.one('select * from app_installs where app=?', app) })
    const latest = installed()
    await assert.rejects(
      author({ action: 'rollback', app, version: base.version }),
      /schema is incompatible with the saved state/,
    )
    assert.deepEqual(installed(), latest)
    p.run("update app_installs set grants='[]' where app=?", app)
    assert.match((await restoreOptions())[0].blocked, /no longer granted/)
    await assert.rejects(
      author({ action: 'rollback', app, version: base.version }),
      /no longer granted/,
    )
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('monitor preserves its last good revision through denial of service, missing access, timeouts and a scoped unchanged response', async () => {
  const { dispatchWatch, runWatchCheck } =
    await import('../runtime/github-watches.ts')
  const dir = realpathSync(
      mkdtempSync(join(tmpdir(), 'wolfpack-app-freshness-')),
    ),
    p = new Pack(dir, randomUUID(), 'Freshness')
  try {
    const thread = p.agent('Dev', 'Review', 'D', {
        provider: 'ollama',
        model: 'fixture',
      }),
      c = ownerPrincipal(
        p,
        p.one('select owner from threads where id=?', thread).owner,
      )
    const url = 'https://github.com/demo/repo/pull/4',
      tracking = {
        providerId: 'PR_observed',
        repositoryId: 'R_observed',
        head: 'a',
        ci: 'SUCCESS',
        review: '',
        draft: false,
        failed: [],
        linked: [],
        assignees: [],
        comments: 0,
        reviews: 0,
      }
    const live = {
      configuredRepository: 'demo/repo',
      issues: [
        {
          number: 4,
          title: 'Observed',
          labels: [],
          kind: 'pull_request',
          state: 'OPEN',
          url,
          tracking,
        },
      ],
    }
    await manageWatches(
      p,
      c,
      { action: 'start', target: url, policy: 'blocked' },
      async () => live,
      c.guard,
      100,
    )
    const original = p.one('select * from github_watches'),
      get = () => p.one('select * from github_watches where id=?', original.id)
    async function poll(
      outcome: 'ok' | 'failed' | 'limited',
      summary: string,
      data: any,
    ) {
      const task = dispatchWatch(p, Date.now(), original.id)!
      p.run(
        "update tasks set state='running',started=?,epoch=epoch+1 where id=?",
        Date.now(),
        task,
      )
      await runWatchCheck(
        p,
        p.one('select * from tasks where id=?', task),
        new AbortController().signal,
        async () => ({
          id: 'read',
          outcome,
          summary,
          data,
          artifacts: [],
          provenance: [],
          next: null,
        }),
      )
    }
    for (const [kind, msg] of [
      ['failed', 'Access expired or 404'],
      ['failed', 'Timed out'],
      ['limited', 'Retry after 900 seconds'],
    ] as const) {
      await poll(kind, msg, null)
      const row = get()
      assert.equal(row.checked, 100)
      assert.equal(row.snapshot, original.snapshot)
      assert.equal(row.status, 'watching')
      assert.equal(row.error, msg)
    }
    await poll('ok', 'Unchanged', {
      providerId: 'PR_observed',
      notModified: true,
    })
    assert(get().checked > 100)
    assert.equal(get().error, null)
    const before = get().checked
    await poll('ok', 'Mismatched identity', {
      providerId: 'PR_other',
      notModified: true,
    })
    assert.equal(get().checked, before)
    assert(get().error)
    await poll('ok', 'Recovered', live)
    assert.equal(get().error, null)
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a draft can travel through Pack collaboration while its preview and activation stay in the initiating conversation', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-app-collab-'))),
    p = new Pack(dir, randomUUID(), 'Builders')
  try {
    const add = (n: string) =>
      p.agent(n, 'Build interfaces', n, {
        provider: 'ollama',
        model: 'fixture',
      })
    const thread = add('Lead'),
      builder = p.one(
        'select owner from threads where id=?',
        add('Maker'),
      ).owner
    const topic = 'Build a pull request panel',
      parent = p.message(thread, topic)
    const segment = (id: string) => {
      p.run(
        "update tasks set state='running',started=?,epoch=epoch+1 where id=?",
        Date.now(),
        id,
      )
      const t = p.one('select * from tasks where id=?', id),
        s = randomUUID()
      p.run(
        'insert into segments values(?,?,?,?,null,null,null,?)',
        s,
        t.thread,
        id,
        p.one('select binding from threads where id=?', t.thread).binding,
        '{}',
      )
      return agentPrincipal(p, t, s, [{ id: builder, name: 'Maker' }])
    }
    let suspended = false
    const lead = accountToolkit(
      p,
      segment(parent),
      new AbortController().signal,
      () => {
        suspended = true
      },
    )
    const d = await lead.call('apps.author', {
      action: 'draft',
      app: 'team-panel',
      template: 'pr-desk',
    })
    assert.equal(d.outcome, 'ok')
    const draft = (d.data as Record<string, any>).draft
    const delegated = await lead.call('apps.delegate', {
      draft,
      member: builder,
      topic,
    })
    assert.equal(delegated.outcome, 'ok', delegated.summary)
    assert(suspended)
    const child = (delegated.data as Record<string, any>).child
    assert.equal(
      p.one('select state from tasks where id=?', parent).state,
      'waiting_for_teammate',
    )
    assert.equal(
      p.one(
        "select count(*) n from outbox where json_extract(body,'$.task')=?",
        child,
      ).n,
      1,
    )
    const maker = accountToolkit(
      p,
      segment(child),
      new AbortController().signal,
    )
    const discovery = await maker.call('tools.find', {})
    assert.deepEqual((discovery.data as {index: {id: string}[]}).index.map(tool => tool.id), ['apps.author'])
    assert.equal((await maker.call('tools.call', {tool: 'apps.delegate'})).outcome, 'denied')
    assert.equal(
      (
        await maker.call('apps.author', {
          action: 'edit',
          draft,
          file: 'title',
          content: 'Team PR Desk',
        })
      ).outcome,
      'ok',
    )
    const v = await maker.call('apps.author', { action: 'build', draft })
    assert.equal(v.outcome, 'ok', v.summary)
    assert.equal(
      p.one("select thread from events where json_extract(body,'$.appBuild')=1")
        .thread,
      thread,
    )
    assert.equal(
      (
        await maker.call('apps.author', {
          action: 'activate',
          draft,
          app: 'team-panel',
          version: (v.data as Record<string, any>).version,
        })
      ).outcome,
      'failed',
    )
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Issue Queue groups named provider signals within a service and preserves report evidence and identity', async () => {
  const {issueEvidence, presentIssue} = await import('../runtime/apps/issue-presentation.ts')
  const body = '<!-- sentry-case sample-web:123:production -->\n<!-- triage-report -->\n### Triage: level 3 (identity)\n\n**Needs a person.**\n\n**Why**\n- level 3: login failed on `/connect`.'
  const gh = {id:'github:1', source:'GitHub', label:'#1', title:'Sentry [web/prod]: SignInFailure on /connect — WEB-12', assessment:issueEvidence(body)}
  const sentry = {id:'sentry:2', source:'Sentry', title:'WEB-13 · SignInFailure: login failed', detail:'sample-web · unresolved · 2026-12-01T08:00:00Z'}
  const issue = presentIssue(gh), error = presentIssue(sentry)
  assert.equal(issue.summary,'login failed on /connect.')
  assert.equal(issue.level,3)
  assert.equal(issue.needsPerson,true)
  const impact = issueEvidence(body+'\n- raised 1: 161 people affected')
  assert.equal(impact.affected,161)
  assert.equal(impact.summary,'login failed on /connect. · 161 people affected')
  assert.equal(issueEvidence('Estimated 200 people affected').affected,undefined)
  assert.equal(issue.reference,'#1')
  assert.equal(error.reference,'WEB-13')
  assert.equal(error.key,issue.key)
  assert.equal(error.needsPerson,false)
  assert.notEqual(presentIssue({...sentry, detail:sentry.detail.replace('sample-web','another-web')}).key,issue.key)
  assert.equal(presentIssue({...sentry, title:'WEB-11 · Error: network lost'}).key,sentry.id)
  assert.equal(presentIssue({...gh,title:'SignInFailure on /connect'}).key,gh.id)
  assert.equal(presentIssue({...gh, title:'Keep a legitimate title — WEB-12'}).subject,'Keep a legitimate title — WEB-12')
  const truncated = (body.slice(0,body.indexOf('level 3: login'))+'tagged ').padEnd(260,'x')
  assert.doesNotMatch(issueEvidence(truncated,true).summary,/xxx|<!--/)
  const example = issueEvidence(['```md','### Triage: level 3 (identity)','**Needs a person.**','```'].join('\n'))
  assert.equal(example.needsPerson,false)
  assert.equal(example.level,undefined)
})

test('inline breakdown reads the exact repository and number and distinguishes live PR status, issue identity and denied access', async () => {
  const {itemDetail} = await import('../runtime/apps/item-detail.ts')
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'item-drawer-')))
  const p = new Pack(dir,randomUUID(),'Detail')
  const thread = p.agent('Rae','Review items','R',{provider:'ollama',model:'test'})
  const c = ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
  const base = 'https://github.com/example/project/'
  const envelope = {id:'lookup',provenance:[],artifacts:[],next:null,summary:'Read target'}
  const item = {title:'Review exact item',author:{login:'dependabot',type:'Bot'},kind:'pull_request',url:base+'pull/11',number:11,state:'MERGED',tracking:{ci:'FAILURE',threads:2}}
  try {
    const detail = await itemDetail(p,c,thread,base+'pull/11',false,async (_p,_c,tool,args)=>{
      assert.equal(tool,'github.issues')
      assert.deepEqual(args,{expectedRepository:'example/project',number:11,evidence:true})
      return {...envelope,outcome:'ok',data:{issues:[item],checkedAt:12}}
    })
    assert.equal(detail.state,'MERGED')
    assert.equal(detail.title,item.title)
    assert.deepEqual(detail.author,item.author)
    await assert.rejects(itemDetail(p,c,thread,base+'pull/12',false,async()=>({...envelope,outcome:'ok',data:{issues:[item]}})),/did not return/)
    let calls = 0
    await assert.rejects(itemDetail(p,c,thread,base+'issues/8',false,async()=>{calls++;return {...envelope,outcome:'denied',summary:'Unavailable here',data:null}}),/Unavailable here/)
    assert.equal(calls,1)
    const review = await reviewEvidence({reviewThreads:{pageInfo:{hasNextPage:false},nodes:[
      {isResolved:false,isOutdated:true,path:'src/main.ts',comments:{nodes:[{url:base+'pull/11#discussion_r8',bodyText:'Check the previous head.'}]}},
      {isResolved:true,isOutdated:false,comments:{nodes:[]}},
    ]}},async()=>{throw Error('Unexpected pagination')},true)
    assert.equal(review.threads,1)
    assert.equal(review.threadExamples?.[0].url,base+'pull/11#discussion_r8')
  } finally {
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

test('Babysitting read markers belong to the selected feedback and conversation', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'watch-sidebar-')))
  const p = new Pack(dir,randomUUID(),'Feedback')
  try {
    const member = (name: string) => p.agent(name,'Watch',name,{provider:'ollama',model:'fixture'})
    const thread = member('Triage'), second = member('Patch')
    const call = (command:string, input:Record<string,unknown>) => appsCommand(p,command,{thread,...input})
    const preview = await call('appsInstall',{template:'babysitting'})
    await assert.rejects(call('appsAction',{token:preview.token,action:'Watch',target:'#7'}),/installed watch list/)
    await call('appsManage',{action:'activate',app:preview.app,version:preview.version})
    const watcher = ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const url='https://github.com/example/demo/issues/7'
    await manageWatches(p,watcher,{action:'start',target:url},async()=>({
      configuredRepository:'example/demo',issues:[{number:7,title:'Docs',kind:'issue',state:'OPEN',labels:[],url,tracking:{linked:[],head:''}}],
    }),watcher.guard)
    const watch=p.one('select id from github_watches').id
    const feedback=(stamp:string) => {
      const event=p.run('insert into watch_events(watch,stamp,detail,at) values(?,?,?,?)',watch,stamp,'New comment',Date.now())
      const id=Number(event.lastInsertRowid)
      p.run('insert or replace into watch_feedback values(?,?,?,?)',watch,id,'New comment',url+'#issuecomment-'+id)
      return id
    }
    const first=feedback('first')
    const {token}=await call('appsOpen',{app:'babysitting'})
    const snapshot=async(token:string,chat:string)=>(await call('appsCall',{token,thread:chat,method:'snapshot'})).records[0]
    const row=await snapshot(token,thread)
    assert.equal(row.kind,'issue')
    const latest=feedback('second')
    const mark={token,action:'Mark seen',id:row.id,revision:row.revision,requestId:randomUUID()}
    await assert.rejects(call('appsAction',{...mark,feedbackId:first}),/latest update/)
    await call('appsAction',{...mark,feedbackId:latest})
    assert.equal((await snapshot(token,thread)).feedback,undefined)
    const other=await call('appsOpen',{app:'babysitting',thread:second})
    assert.equal((await snapshot(other.token,second)).feedback.id,latest)
    const remove={token:other.token,thread:second,action:'Stop watching',id:row.id,revision:row.revision,requestId:randomUUID()}
    assert.equal((await call('appsAction',remove)).status,'stopped')
    assert.equal((await call('appsAction',remove)).status,'stopped')
    assert.equal((await snapshot(token,thread)).watch,'stopped')
  } finally {
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

test('an open app view survives Wolfpack setting up search in the background, and closes when access is taken away', async (t) => {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'wolfpack-view-access-'))), home=join(dir,'home'), packs=join(dir,'profile','packs')
  mkdirSync(home)
  mkdirSync(packs,{recursive:true})
  const p=new Pack(packs,crypto.randomUUID(),'View access')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=p.agent('Tally','Review','T',{provider:'ollama',model:'fixture'})
  const other=p.one('select owner from threads where id=?',p.agent('Patch','Watch','P',{provider:'ollama',model:'fixture'})).owner
  const member=p.one('select owner from threads where id=?',thread).owner
  const call=(action:string,args:Record<string,unknown>={})=>appsCommand(p,action,{thread,...args})
  const draft=await call('appsInstall',{template:'babysitting'})
  await call('appsManage',{action:'activate',app:draft.app,version:draft.version})
  const open=async()=>(await call('appsOpen',{app:'babysitting'})).token
  const snapshot=(token:string)=>call('appsCall',{token,method:'snapshot'})

  saveWorkspace(p,'Test',resolveWorkspace({homebase:home},packs).settings)
  const early=await open()
  const known=p.rows('select id from kit_sources').length
  await syncHomebase(p)
  assert.equal(p.rows('select id from kit_sources').length,known+1,'the homebase became a source')
  await snapshot(early)

  const chosen=t.mock.method(p.semantic,'selectInstalled',async()=>true)
  await updateAutomaticSearch(p)
  assert.equal(chosen.mock.callCount(),1)
  await snapshot(early)

  const source=p.one("select id from kit_sources where kind='disk'").id
  const later=await open()
  p.run('update kit_sources set owner=? where id=?',other,source)
  await assert.rejects(snapshot(later),/App permissions changed/,'a source it could read is gone')
  const denied=await open()
  p.run('insert into kit_denials values(?,?)',member,'github.watch')
  await assert.rejects(snapshot(denied),/App permissions changed/)
})
test('PR review displays the finding and fix separately with their source coordinates', async () => {
  const url = 'https://github.com/example/demo/pull/3#discussion_r321'
  const note = {
    url, author: { login: 'reviewer' },
    body: '**Finding:** Take the first revision.<br><sub>Severity: HIGH</sub>\n<!-- private marker -->\n<details>\n<summary><b>Suggested Fix</b></summary>\n\nKeep the `revision` field.\n</details>\n<details><summary>Extra notes</summary>Long appendix</details>',
    bodyText: 'Finding: Take the first revision.Severity: HIGHSuggested Fix',
  }
  const result = await reviewEvidence({reviewThreads: {pageInfo: {hasNextPage: false}, nodes: [{
    isResolved: false, isOutdated: true, path: 'src/revision.ts', originalLine: 14, line: null, comments: {nodes:[note]},
  }]}}, async () => {throw Error('Unexpected pagination')}, true)
  assert.ok('threadExamples' in result)
  assert.deepEqual(result.threadExamples, [{
    path:'src/revision.ts', url, excerpt:'Finding: Take the first revision.', severity:'high',
    suggestion:'Keep the revision field.', author:'reviewer', line:14, outdated:true,
  }])
})

test('a legacy PR Desk installation moves its pin once and old links open Babysitting', async () => {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'watch-app-upgrade-')))
  const p=new Pack(dir,randomUUID(),'Old pack')
  try {
    const thread=p.agent('Patch','Reviews','P',{provider:'ollama',model:'fixture'})
    const member=p.one('select owner from threads where id=?',thread).owner
    const desk=await build(templates['pr-desk'])
    p.run('insert into apps values(?,?,?,?)','pr-desk','PR Desk',member,thread)
    p.run('insert into app_installs(app,version,grants) values(?,?,?)','pr-desk',desk.version,JSON.stringify(desk.pkg.capabilities))
    p.run('insert into app_versions values(?,?,?,?,?,?,?)',desk.version,'pr-desk',JSON.stringify(desk.pkg),desk.bundle,JSON.stringify(desk.compiled),desk.preview,Date.now())
    p.run('insert into app_pins values(?,?)','pr-desk',thread)
    p.run("insert into app_upgrades values('babysitting')")
    const list=await appsCommand(p,'appsList',{thread})
    assert.deepEqual(list.apps.map((r:{id:string})=>r.id),['babysitting'])
    assert.deepEqual(list.apps[0].pins,[thread])
    assert.ok(!list.templates.some((r:{id:string})=>r.id==='pr-desk'))
    assert.equal((await appsCommand(p,'appsOpen',{thread,app:'pr-desk'})).title,'Babysitting')
    await appsCommand(p,'appsList',{thread})
    assert.equal(p.one("select count(*) n from app_history where event='Updated Babysitting'").n,1)
  } finally {
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

for (const [previous, upgrade] of [
  ['1c9130d9a3d4798a67902077', 'Installed split view'],
  ['5339c6c99eee305df280196b', 'Installed grouped watch cards'],
]) test(`the Babysitting upgrade "${upgrade}" keeps its pin, preferences and selection`, async () => {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'watch-split-upgrade-')))
  const p=new Pack(dir,randomUUID(),'Prior installation')
  try {
    const thread=p.agent('Triage','Reviews','T',{provider:'ollama',model:'fixture'})
    const member=p.one('select owner from threads where id=?',thread).owner
    const original={...templates.babysitting,ui:templates['pr-desk'].ui}
    const pkg=await build(original)
    p.run('insert into apps values(?,?,?,?)','babysitting','Babysitting',member,thread)
    p.run('insert into app_installs(app,version,grants) values(?,?,?)','babysitting',previous,JSON.stringify(pkg.pkg.capabilities))
    p.run('insert into app_versions values(?,?,?,?,?,?,?)',previous,'babysitting',JSON.stringify(pkg.pkg),pkg.bundle,JSON.stringify(pkg.compiled),pkg.preview,Date.now())
    p.run("insert into app_pins values('babysitting',?)",thread)
    p.run("insert into app_preferences values('babysitting',?,?)",thread,JSON.stringify({mode:'Finished'}))
    p.run("insert into app_selections values('babysitting',?,?,?)",thread,'watch:previous','abc')
    const open=()=>appsCommand(p,'appsOpen',{thread,app:'babysitting'})
    const [a,b]=await Promise.all([open(),open()])
    assert.equal(a.version,b.version)
    assert.notEqual(a.version,previous)
    assert.ok(a.watchInspector && a.watchRowActions)
    assert.deepEqual(a.preferences,{mode:'Finished'})
    assert.equal(a.selected.id,'watch:previous')
    assert.equal(p.one('select count(*) n from app_history where event=?',upgrade).n,1)
    assert.equal(p.one("select count(*) n from app_pins where app='babysitting'").n,1)
    p.run("insert into app_history(app,version,thread,event,at) values('babysitting',?,?,'Activated',1)", previous, thread)
    const rollback = (version: string) => appsCommand(p, 'appsManage', { thread, app: 'babysitting', action: 'rollback', version })
    await rollback(previous)
    assert.equal((await open()).version, previous)
    await rollback(a.version)
    assert.equal((await open()).version, a.version)
  } finally {p.db.close();rmSync(dir,{recursive:true,force:true})}
})


test('teammates discover and invoke a shared app without pinning it or supplying its version', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'wp-app-teammates-')))
  const p = new Pack(dir,randomUUID(),'Team apps')
  try {
    const add = (name:string) => p.agent(name,'Engineer',name[0],{provider:'ollama',model:'fixture'})
    const triage=add('Triage'), prune=add('Prune')
    const preview=await appsCommand(p,'appsInstall',{thread:triage,template:'babysitting'})
    await appsCommand(p,'appsManage',{thread:triage,app:preview.app,version:preview.version,action:'activate'})
    const c=ownerPrincipal(p,p.one('select owner from threads where id=?',prune).owner)
    const teammate={...c,privateAccess:false,goalRecipient:true}
    const catalog=await invoke(p,teammate,'apps.list',{})
    assert.equal(catalog.outcome,'ok',catalog.summary)
    const app=(catalog.data as {apps:{id:string,builder:string,tools:{name:string}[]}[]}).apps.find(a=>a.id==='babysitting')!
    assert.equal(app.builder,'Triage')
    assert(app.tools.some(t=>t.name==='babysit'))
    assert(app.tools.some(t=>t.name==='count'))
    const count=await invoke(p,teammate,'apps.invoke',{app:app.id,tool:'count',input:{}})
    assert.equal(count.outcome,'ok',count.summary)
    assert.equal((count.data as {value:number}).value,0)
    const old=await invoke(p,teammate,'apps.invoke',{app:app.id,version:'old',tool:'count',input:{}})
    assert.notEqual(old.outcome,'ok')
    p.run('insert into kit_denials values(?,?)',teammate.member,'github.watch')
    const refused=await invoke(p,teammate,'apps.invoke',{app:app.id,tool:'babysit',requestId:randomUUID(),input:{target:'#21'}})
    assert.equal(refused.outcome,'denied')
    assert.equal(p.one('select count(*) n from github_watches').n,0)
  } finally {
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

const previousGalleryVersion = '1a8ac278f494eae7c26e245c'

test('stock Image Gallery names repeated record actions by identity and revision without changing visual labels', async () => {
  const gallery = templates['image-gallery']
  const sameTitleAndVersion = { ...galleryFixtures[1], id: 'fixture:other@2' }
  const { preview } = await build({ ...gallery, fixtures: [...galleryFixtures, sameTitleAndVersion] })
  const compareControls = [...preview.matchAll(/<input [^>]+\/>Compare<\/label>/g)].map(([html]) => html)
  for (const record of [...galleryFixtures, sameTitleAndVersion]) {
    const identity = `Dawn studies · v${record.revision} (${record.id})`
    assert.ok(preview.includes(`aria-label="Favorite ${identity}">Favorite</button>`))
    assert.equal(compareControls.filter(html =>
      html.includes('type="checkbox"') && html.includes(`aria-label="Compare ${identity}"`),
    ).length, 1)
    assert.ok(preview.includes(`class="row" aria-label="${identity} · Example asset`))
  }
})

for (const kind of ['stock', 'custom'] as const) test(`Image Gallery upgrade preserves the ${kind} installation contract`, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-gallery-upgrade-')))
  const p = new Pack(dir, randomUUID(), 'Existing gallery')
  try {
    const thread = p.agent('Anvil', 'Review', 'A', { provider: 'ollama', model: 'fixture' })
    const member = p.one('select owner from threads where id=?', thread).owner
    const app = 'image-gallery'
    const call = (command: string, a: Record<string, unknown> = {}) =>
      appsCommand(p, command, { thread, app, ...a })
    // Model the prior immutable row; the desktop fixture exercises the exact released package.
    const prior = await build({ ...templates[app], ui: 'function View(){return <p>Prior Image Gallery</p>}' })
    const version = kind === 'stock' ? previousGalleryVersion : prior.version
    const pkg = JSON.stringify(prior.pkg)
    const state = JSON.stringify({ favorites: ['fixture:poster@1'], collections: [{ name: 'Drafts', ids: ['fixture:poster@1'] }] })
    const grants = JSON.stringify(['tasks', 'state', 'gallery'])
    p.run('insert into apps values(?,?,?,?)', app, 'Image Gallery', member, thread)
    p.run('insert into app_versions values(?,?,?,?,?,?,?)', version, app, pkg, prior.bundle, JSON.stringify(prior.compiled), prior.preview, 1)
    p.run("insert into app_builds(id,app,builder,thread,status,package,version,created) values(?,?,?,?,'activated',?,?,1)", randomUUID(), app, member, thread, pkg, version)
    p.run("insert into app_history(app,version,thread,event,at) values(?,?,?,'Activated',1)", app, version, thread)
    p.run('insert into app_installs(app,version,enabled,grants,state,revision) values(?,?,0,?,?,7)', app, version, '["gallery","state"]', state)
    p.run('insert into app_pins values(?,?)', app, thread)
    p.run('insert into app_preferences values(?,?,?)', app, thread, '{"collection":"Drafts"}')
    p.run('insert into app_selections values(?,?,?,?)', app, thread, 'fixture:poster@1', '1')
    const read = (table: string) => p.rows(`select * from ${table} where app=? order by rowid`, app).map(row => ({ ...row }))
    const pinnedData = () => ['app_pins', 'app_preferences', 'app_selections'].map(read)
    const saved = pinnedData(), older = read('app_versions')[0]

    const restricted = read('app_installs')
    await call('appsList')
    assert.deepEqual(read('app_installs'), restricted, 'missing capability must not be added')
    assert.equal(read('app_versions').length, 1)
    p.run('update app_installs set grants=? where app=?', grants, app)
    const [listed, concurrent] = await Promise.all([call('appsList'), call('appsList')])
    const active = listed.apps[0].version
    assert.equal(concurrent.apps[0].version, active)
    assert.deepEqual(pinnedData(), saved)
    assert.deepEqual(read('app_versions')[0], older)
    if (kind === 'custom') {
      assert.deepEqual(read('app_versions'), [older])
      assert.deepEqual(read('app_installs'), [{ app, version, enabled: 0, grants, state, revision: 7 }])
      assert.equal(read('app_history').length, 1)
      return
    }

    assert.notEqual(active, version)
    assert.deepEqual(read('app_installs'), [{ app, version: active, enabled: 0, grants, state, revision: 8 }])
    assert.equal(read('app_history').length, 2)
    assert.equal(read('app_versions').length, 2)
    assert.equal(read('app_builds')[1].base, version)
    await assert.rejects(call('appsOpen'), /inactive/)
    await call('appsManage', { action: 'enable' })
    const view = await call('appsOpen')
    assert.equal(view.version, active)
    assert.deepEqual({ ...view.selected }, { id: 'fixture:poster@1', revision: '1' })
    assert.deepEqual(view.preferences, { collection: 'Drafts' })
    const author = (input: object) => agentApps(p, ownerPrincipal(p, member), 'apps.author', input, new AbortController().signal) as Promise<Record<string, any>>
    const stockBuild = read('app_builds')[1].id
    await assert.rejects(author({ action: 'build', draft: stockBuild }), /Start a new draft/)
    assert.equal(read('app_builds')[1].status, 'activated')
    // Older ordinary builds could be downgraded by rebuilding after activation.
    p.run("update app_builds set status='failed' where app=? and version=?", app, version)
    const { draft } = await author({ action: 'draft', app })
    await author({ action: 'edit', draft, file: 'description', content: 'Preview only' })
    const preview = await author({ action: 'build', draft })
    const choices = async () => (await call('appsList')).apps[0].versions.map((v: any) => v.id)
    assert.deepEqual(await choices(), [version])
    const rollback = (target: string) => call('appsManage', { action: 'rollback', version: target })
    await assert.rejects(rollback(preview.version), /previously installed version/)
    await assert.rejects(rollback(active), /other than the current version/)
    // A trusted receipt for another app cannot authorize this app's preview.
    p.run("insert into app_history(app,version,thread,event,at) values('unrelated',?,?,'Activated',1)", preview.version, thread)
    await assert.rejects(rollback(preview.version), /previously installed version/)
    const other = p.agent('Probe', 'Review', 'P', { provider: 'ollama', model: 'fixture' })
    await call('appsManage', { action: 'disable' })
    const before = read('app_installs')[0]
    await appsCommand(p, 'appsManage', { thread: other, app, action: 'rollback', version })
    assert.equal((await call('appsList')).apps[0].version, version, 'a deliberate rollback is not reapplied')
    assert.deepEqual(await choices(), [active], 'the real stock upgrade has typed installation evidence')
    await rollback(active)
    assert.deepEqual(read('app_installs')[0], { ...before, revision: before.revision + 2 })
    assert.deepEqual(pinnedData(), saved)
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
