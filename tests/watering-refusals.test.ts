import '../runtime/extensions/register.ts'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { scrub } from '../runtime/credential-redaction.ts'
import { installExtension, packExtension, scaffoldExtension, setPackEnabled } from '../runtime/extensions/install.ts'
import { loadExtensions, resetExtensions } from '../runtime/extensions/registry.ts'
import { Pack } from '../runtime/store.ts'
import { toolId } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { wateringFacts } from '../runtime/watering-facts.ts'
import { refusalReasons, toolRefusals } from '../runtime/watering-refusals.ts'

const request = 'For this stand-alone exercise, ask Bob about port readiness.'
const known = 'Choose a text file.'
const day = 86_400_000

function pack(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'watering-refusals-'))
  mkdirSync(join(dir, 'packs'))
  const p = new Pack(join(dir, 'packs'), uuid(), 'Studio')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const member = (name: string) => p.agent(name, 'Reviewer', 'W', { provider: 'ollama', model: 'fixture' })
  const thread = member('Alice')
  const bob = p.one('select owner from threads where id=?', member('Bob')).owner as string
  const task = p.message(thread, request, true),
    lead = p.claim()!
  const run = uuid()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, task, '{}')
  const principal = agentPrincipal(p, lead, run, [{ id: bob, name: 'Bob' }])
  const record = (
    detail: string | null,
    {
      tool = 'github.repository',
      outcome = 'failed',
      kind = 'input',
      root = lead.root as string,
      at = Date.now(),
    } = {},
  ) => {
    const id = uuid()
    p.run(
      `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
        values(?,'agent',?,'',?,?,?,?,'',1,?,?)`,
      id,
      lead.owner,
      thread,
      run,
      root,
      tool,
      at,
      outcome,
    )
    if (detail !== null) p.run('insert into toolkit_failures values(?,?,?)', id, kind, detail)
    return id
  }
  return { dir, p, principal, bob, root: lead.root as string, record }
}
const items = async (p: Pack) => JSON.parse(await wateringFacts(p)).toolRefusals.items

test('real refusals map to their fixed reasons, whether saved as denied or failed', async (t) => {
  const s = pack(t)
  const consult = (args: object) => invoke(s.p, s.principal, 'team.consult', { member: 'Bob', focus: 'fact', ...args })
  const denied = await consult({ topic: 'port readiness', replyId: uuid() })
  const failed = await consult({ topic: 'port readiness', note: 'Authorization: Bearer ghp_' + 'a'.repeat(36) })
  assert.deepEqual([denied.outcome, failed.outcome], ['denied', 'failed'], denied.summary + failed.summary)
  assert.deepEqual(
    (await items(s.p))
      .map((i: { tool: string; reason: string; times: number; jobs: number }) => [i.tool, i.reason, i.times, i.jobs])
      .sort(),
    [denied, failed].map((r) => ['team.consult', r.summary, 1, 1]).sort(),
  )
})

test('nothing stored about a call reaches the room', async (t) => {
  const s = pack(t)
  const root = uuid()
  s.p.run('insert into roots(id,objective) values(?,?)', root, 'MARK-objective')
  s.p.task(root, s.bob, s.p.one('select id from threads where owner=?', s.bob).id as string, 'MARK-objective')
  const id = s.record('MARK-detail /Users/x/private', { root })
  s.p.run('insert into toolkit_failure_inputs values(?,?)', id, 'MARK-input')
  s.record(`${known} /Users/x/MARK-appended`, { root })
  s.record(`MARK-prefix ${known}`, { root })
  s.record('MARK-kind', { tool: 'MARK-tool', kind: 'MARK-kind', outcome: 'denied' })
  const text = await wateringFacts(s.p)
  assert.doesNotMatch(text, /MARK|Users/)
  for (const private_ of [root, s.root, id]) assert.ok(!text.includes(private_))
  const found = JSON.parse(text).toolRefusals.items
  assert.deepEqual(
    found.map((i: { tool: string; reason: string; times: number }) => [i.tool, i.reason, i.times]),
    [
      ['github.repository', 'other', 3],
      ['other', 'other', 1],
    ],
  )
  for (const item of found) assert.deepEqual(Object.keys(item).sort(), ['jobs', 'lastDay', 'reason', 'times', 'tool'])
})

test('counts calls and jobs for seven days, named reasons first', async (t) => {
  const s = pack(t)
  s.record(known)
  s.record(known)
  s.record(known, { root: uuid(), at: Date.now() - 2 * day })
  s.record(known, { at: Date.now() - 8 * day })
  s.record(known, { outcome: 'ok' })
  s.record('The disk was slow.', { kind: 'transient' })
  s.record('It crashed.', { kind: 'runtime' })
  for (let i = 0; i < 5; i++) s.record(null, { outcome: 'denied', tool: 'mail.search' })
  s.record('This run was stopped, paused or cancelled, so nothing ran. Stop calling tools and end the turn.')
  assert.deepEqual(await items(s.p), [
    { tool: 'github.repository', reason: known, times: 3, lastDay: 2, jobs: 2 },
    { tool: 'other', reason: 'other', times: 5, lastDay: 5, jobs: 1 },
  ])
  s.p.db.exec('pragma foreign_keys=off; drop table toolkit_failures')
  assert.deepEqual(
    toolRefusals(s.p).items.map((i) => i.reason),
    ['other', 'other'],
  )
})

test('the list is short in the facts, and survives scrubbing', async (t) => {
  const s = pack(t)
  for (const reason of refusalReasons) {
    assert.ok(reason.length <= 360, reason)
    assert.equal(scrub(JSON.stringify(reason)), JSON.stringify(reason))
    s.record(reason)
  }
  assert.equal((await items(s.p)).length, 10)
})

test('a refusal that names a repository or field is shown without it', async (t) => {
  const s = pack(t)
  s.record('GitHub denied this read for MARK/private. Check the gh account.', { outcome: 'denied' })
  s.record('Correct github.watch input (MARK exceeds the limit of 180).', { tool: 'github.watch' })
  s.record('Correct github.watch input (dependency exceeds the limit of 180 characters (sent 212)).', {
    tool: 'github.watch',
  })
  s.record('Correct MARK.tool input (dependency expects string).', { tool: 'MARK.tool' })
  assert.doesNotMatch(await wateringFacts(s.p), /MARK/)
  assert.deepEqual((await items(s.p)).map((i: { reason: string }) => i.reason).sort(), [
    'GitHub denied this read to the signed-in account.',
    'The tool input did not match its schema at dependency.',
    'The tool input did not match its schema.',
    'The tool input did not match its schema.',
  ])
})

test('every built-in tool is named with its own schema field; no other name or field is', async (t) => {
  const s = pack(t)
  t.after(resetExtensions)
  const { archive } = packExtension(scaffoldExtension('demo', s.dir), s.dir)
  await installExtension(s.dir, archive, { confirm: () => true })
  setPackEnabled(s.dir, 'demo', s.p.id, true)
  await loadExtensions(s.dir, true)
  assert.equal(toolId('demo.hello'), 'demo.hello')

  const refused = (tool: string, field: string) =>
    s.record(`Correct ${tool} input (${field} MARK-value /Users/x/private).`, { tool })
  refused('knowledge.search', 'query')
  refused('pack.query', 'MARKfield')
  refused('pack.query', 'query')
  refused('demo.hello', 'name')
  refused('MARK.tool', 'query')
  const text = await wateringFacts(s.p)
  assert.doesNotMatch(text, /MARK|Users|demo/)
  assert.deepEqual(
    JSON.parse(text)
      .toolRefusals.items.map((i: { tool: string; reason: string; times: number }) => [i.tool, i.reason, i.times])
      .sort(),
    [
      ['knowledge.search', 'The tool input did not match its schema at query.', 1],
      ['other', 'The tool input did not match its schema.', 2],
      ['pack.query', 'The tool input did not match its schema.', 2],
    ],
  )
})

test('what was refused today ranks above a larger count that has stopped', async (t) => {
  const s = pack(t)
  for (let i = 0; i < 4; i++) s.record(known, { at: Date.now() - 3 * day })
  s.record('Could not read the selected path.')
  assert.deepEqual(
    (await items(s.p)).map((i: { reason: string; lastDay: number }) => [i.reason, i.lastDay]),
    [
      ['Could not read the selected path.', 1],
      [known, 0],
    ],
  )
})

test('a restricted path refusal with advice counts as the fixed reason', async (t) => {
  const s = pack(t)
  const reason = 'Choose a regular project source, test, or documentation path.'
  s.record(reason, { outcome: 'denied' })
  s.record(reason + ' If the file is restricted, report the missing read. /Users/private/name', { outcome: 'denied' })
  assert.deepEqual(await items(s.p), [{ tool: 'github.repository', reason, times: 2, lastDay: 2, jobs: 1 }])
})
