import assert from 'node:assert/strict'
import test from 'node:test'
import { oracleAllowsAction } from '../runtime/oracle/policy.ts'
import { catalog, type ToolId } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, checkHostAction, discover, invoke } from '../runtime/toolkit/host.ts'
import { sessionAllows } from '../runtime/toolkit/session-policy.ts'
import { setupCommandCenter } from '../runtime/command-center.ts'
import { createWorkshop } from '../runtime/workshop/workspace.ts'
import { oracleFixture } from './fixtures/oracle.ts'
import { tempDir, tempPack } from './fixtures/pack.ts'

const packReads = [
  'code.inspect',
  'github.issues',
  'github.pull_request',
  'github.repository',
  'knowledge.search',
  'memory.search',
  'pack.query',
  'pack.schema',
  'source.read',
]
const tools = Object.keys(catalog) as ToolId[]

/** Every value a tool's `action` can take, as its own input schema lists them. */
function actionsOf(tool: ToolId): string[] {
  const shape = (catalog as Record<string, any>)[tool].input?.shape?.action
  const options = shape?.options ?? shape?.unwrap?.()?.options ?? []
  return options.map((option: any) => (typeof option === 'string' ? option : option.value)).filter(Boolean)
}

test('an Oracle and its ideas can use only what is listed', (t) => {
  const f = oracleFixture(t)
  const allowed = (c: typeof f.strategist) => tools.filter((tool) => sessionAllows(c, tool)).sort()
  assert.deepEqual(
    allowed(f.strategist),
    [...packReads, 'oracle.ask', 'oracle.change', 'oracle.map', 'toolkit.list'].sort(),
  )
  assert.deepEqual(allowed(f.ideaSession), [...packReads, 'oracle.change', 'oracle.map', 'toolkit.list'].sort())
  assert.equal(sessionAllows(f.strategist, 'someextension.publish' as ToolId), false)

  const elsewhere = f.running(
    f.store,
    f.store.message(
      f.store.agent('Stray', 'Lost', 'S', JSON.parse(f.store.one('select binding from agents limit 1').binding)),
      'Hi',
      true,
    ),
  )
  assert.deepEqual(allowed(elsewhere), [], 'a chat that is neither gets nothing')
})

test('the model is offered nothing else', (t) => {
  const f = oracleFixture(t)
  const offered = (c: typeof f.strategist) =>
    discover(f.store, c)
      .filter((tool) => tool.allowed)
      .map((tool) => tool.id as string)
  const names = [...packReads, 'github.pr_inspect', 'oracle.ask', 'oracle.change', 'oracle.map', 'toolkit.list']
  for (const c of [f.strategist, f.ideaSession])
    assert.deepEqual(
      offered(c).filter((id) => !names.includes(id)),
      [],
    )
  assert.ok(offered(f.strategist).includes('oracle.ask') && !offered(f.ideaSession).includes('oracle.ask'))
})

test('the map’s tools do not exist outside an Oracle', (t) => {
  const f = oracleFixture(t)
  const bolt = f.running(f.host, f.host.message(f.threads.Bolt, 'Hi', true))
  assert.deepEqual(
    tools.filter((tool) => tool.startsWith('oracle.') && sessionAllows(bolt, tool)),
    [],
  )
})

test('every action that could change something outside the map is refused', async (t) => {
  const f = oracleFixture(t)
  const pr = actionsOf('github.pull_request')
  assert.ok(pr.length > 1 && pr.includes('inspect'), 'the actions were found')
  for (const c of [f.strategist, f.ideaSession]) {
    for (const action of pr.filter((name) => name !== 'inspect'))
      assert.throws(() => checkHostAction(c, 'github.pull_request', { action }), /not something this chat can do/)
    assert.throws(() => checkHostAction(c, 'github.repository', { action: 'a-new-action' }), /not something/)
    // Another name for the one pull request read that is allowed.
    for (const tool of tools.filter((id) => !sessionAllows(c, id) && id !== 'github.pr_inspect')) {
      const { outcome } = await invoke(f.store, c, tool, {})
      assert.equal(outcome, 'denied', tool)
    }
  }
  const target = { pr: 'https://github.com/example/project/pull/1' }
  for (const action of actionsOf('github.pr'))
    for (const c of [f.strategist, f.ideaSession])
      assert.equal((await invoke(f.store, c, 'github.pr', { action, ...target })).outcome, 'denied', action)
  assert.ok(actionsOf('github.pr').includes('push'))
  for (const action of ['merge', 'park', 'kill', 'bring_back', 'add_goal']) {
    assert.ok(oracleAllowsAction({ kind: 'strategist' }, 'oracle.change', action))
    assert.throws(() => checkHostAction(f.ideaSession, 'oracle.change', { action }), /not something/)
  }
})

test('reads reach the Pack, and what a wolf keeps private stays closed', async (t) => {
  const f = oracleFixture(t)
  f.host.message(f.threads.Bolt, 'PACK-WORK', true)
  const bolt = f.running(f.host, f.host.message(f.threads.Bolt, 'Remember this', true))
  const save = (title: string, visibility: string) =>
    invoke(f.host, bolt, 'memory.write' as ToolId, { title, body: 'MEMORY ' + title, visibility, kind: 'decision' })
  for (const visibility of ['shared', 'private']) {
    const saved = await save(visibility, visibility)
    assert.equal(saved.outcome, 'ok', saved.summary)
  }
  for (const c of [f.strategist, f.ideaSession]) {
    const query = await invoke(f.store, c, 'pack.query', {
      sql: "select count(*) n from events where body like '%PACK-WORK%'",
    })
    assert.deepEqual((query.data as any).rows, [{ n: 1 }], query.summary)
    const found = await invoke(f.store, c, 'memory.search', { query: 'MEMORY' })
    assert.deepEqual(
      (found.data as any[]).map((m) => m.title),
      ['shared'],
      found.summary,
    )
  }
  assert.equal(
    f.host.rows("select 1 from kit_activity where tool in ('pack.query','memory.search')").length,
    0,
    'the Pack keeps no trace',
  )
})

test('it reads its own Pack only, also as the Oracle of the Workshop or Command Center', async (t) => {
  const other = tempPack(t, { name: 'Other Pack', agents: ['Fern'] })
  other.p.message(other.threads.Fern, 'OTHER-PACK-WORK', true)
  for (const kind of ['workshop', 'command center'] as const) {
    const base = tempDir(t)
    const packs = new Set([other.p])
    const host = kind === 'workshop' ? createWorkshop(base, packs) : setupCommandCenter(base, packs)
    t.after(() => host.db.close())
    packs.add(host)
    const f = oracleFixture(t, host)
    for (const c of [f.strategist, f.ideaSession])
      // Even with a Workshop agent's reach, which an Oracle is never given.
      for (const principal of [c, { ...c, workshopCrew: true }])
        for (const pack of [other.p.id, 'other pack'])
          for (const [tool, input] of [
            ['pack.query', { sql: 'select count(*) n from tasks' }],
            ['pack.schema', {}],
          ] as const) {
            const refused = await invoke(f.store, principal, tool, { ...input, pack })
            assert.equal(refused.outcome, 'denied', `${kind} ${tool}`)
            assert.match(refused.summary, /reads only its own Pack/)
            const own = await invoke(f.store, principal, tool, { ...input, pack: host.id })
            assert.equal(own.outcome, 'ok', own.summary)
          }
  }
})

test('a wolf that reads its own Pack’s database finds nothing of the Oracle', async (t) => {
  const f = oracleFixture(t)
  const bolt = f.running(f.host, f.host.message(f.threads.Bolt, 'Look around', true))
  const seen = await invoke(f.host, bolt, 'pack.query', {
    sql: "select name from sqlite_schema where name like 'oracle%'",
  })
  assert.equal((seen.data as any)?.rows?.length ?? 0, 0)
  const other = await invoke(f.host, bolt, 'pack.query', { pack: f.store.id, sql: 'select 1' })
  assert.equal(other.outcome, 'denied')
})

test('a fact is checked only after this chat opened what it names', async (t) => {
  const f = oracleFixture(t)
  const c = f.ideaSession
  const query = await invoke(f.store, c, 'pack.query', { sql: 'select 1 one' })
  const edit = await invoke(f.store, c, 'oracle.change', {
    action: 'edit',
    id: f.idea.id,
    revision: 1,
    facts: [
      { kind: 'today', text: 'Counted', source: query.id },
      { kind: 'today', text: 'Invented', source: 'runtime/undo.ts' },
    ],
  })
  assert.equal(edit.outcome, 'ok', edit.summary)
  assert.equal((edit.data as any).notes.length, 1)
  const read = await invoke(f.store, c, 'oracle.map', { action: 'read', id: f.idea.id })
  assert.deepEqual(
    (read.data as any).facts.map((x: any) => x.checked),
    [true, false],
  )
})

test('the strategist asks ideas, up to three times a turn', async (t) => {
  const f = oracleFixture(t)
  const ask = (id: string) => invoke(f.store, f.strategist, 'oracle.ask', { id, question: 'What would kill you?' })
  for (const name of ['A', 'B', 'C']) {
    const added = await invoke(f.store, f.strategist, 'oracle.change', { action: 'add', name, summary: name })
    const asked = await ask((added.data as any).idea.id)
    assert.equal(asked.outcome, 'ok', asked.summary)
  }
  assert.equal((await ask(f.idea.id)).outcome, 'limited')
  assert.equal(f.store.rows('select 1 from oracle_ideas where side is not null').length, 4)
  assert.equal(
    agentPrincipal(f.store, f.store.one('select * from tasks where id=?', f.task), f.strategist.run).oracle?.kind,
    'strategist',
  )
})
