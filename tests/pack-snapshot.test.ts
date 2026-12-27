import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import test from 'node:test'
import { packSnapshot, type PackSnapshot } from '../runtime/pack-snapshot.ts'
import { snapshotMain } from '../runtime/snapshot-build.ts'
import { snapshotReader } from '../runtime/snapshot-reader.ts'
import { Pack } from '../runtime/store.ts'
import { forkRuntime } from './fixtures/headless.ts'
import { tempDir } from './fixtures/pack.ts'
import { snapshotContractErrors } from './fixtures/snapshot-contract.ts'

const unseeded = new Set<string>([
  'chatMergeStatuses',
  'councilStreams',
  'eventHistory',
  'orchestration',
  'taskInbox',
  // The engine can consume the pending switch while the worker starts.
  // The worker projection of these sections is asserted before starting it.
  'switches',
  'activeBackups',
  'workshop',
])

function seed(p: Pack) {
  const at = Date.now() - 60_000,
    binding = JSON.stringify({ provider: 'codex-account', model: 'fixture' }),
    ada = p.agent('Ada', 'Lead', 'A', { provider: 'ollama', model: 'fixture' }),
    bo = p.agent('Bo', 'Engineer', 'B', { provider: 'ollama', model: 'fixture' }),
    cy = p.agent('Cy', 'Reviewer', 'C', { provider: 'ollama', model: 'fixture' }),
    owner = (thread: string) => String(p.one('select owner from threads where id=?', thread).owner),
    lead = owner(ada),
    builder = owner(bo),
    gone = owner(cy)
  const insert = (table: string, row: Record<string, string | number | null>) =>
    p.run(
      `insert into ${table}(${Object.keys(row).join(',')}) values(${Object.keys(row)
        .map(() => '?')
        .join(',')})`,
      ...Object.values(row),
    )
  p.message(ada, 'Review the release.')
  const open = p.one("select id,root from tasks where state='queued'")
  const said = p.event(ada, open.id, lead, 'text', { text: 'On it.' })
  const child = randomUUID(),
    operation = randomUUID(),
    report = randomUUID()
  insert('tasks', {
    id: child,
    root: open.root,
    owner: builder,
    thread: bo,
    parent: open.id,
    depth: 1,
    state: 'waiting_for_teammate',
    input: 'Check it',
    criteria: '',
    epoch: 0,
  })
  p.db.exec('pragma foreign_keys=off')
  insert('consultations', { child, request: said, continuation: open.id })
  insert('cards', {
    id: randomUUID(),
    task: open.id,
    kind: 'question',
    scope: '{"question":"Ship it?"}',
    state: 'pending',
  })
  insert('operations', {
    id: operation,
    task: open.id,
    kind: 'team.assignment',
    args: '{"member":"x","question":"q"}',
    state: 'pending',
  })
  insert('reports', { id: report, task: open.id, version: '1', content: 'Report', status: 'proposed' })
  p.event(ada, open.id, lead, 'report', { id: report })
  insert('outbox', { id: randomUUID(), body: '{}', state: 'completed' })
  insert('grants', { ref: 'grant', member: lead, scope: 'openai', enabled: 1 })
  insert('switches', { thread: ada, binding })
  insert('message_reactions', { event: said, emoji: '👍', device: 'phone' })
  insert('member_instructions', { member: lead, path: 'docs/LEAD.md', position: 0 })
  insert('conversation_turns', {
    id: randomUUID(),
    thread: ada,
    member: lead,
    options: '{}',
    state: 'queued',
    queued: at,
    diagnostics: '{"model":"fixture"}',
  })
  insert('live_messages', {
    id: said,
    thread: ada,
    author: lead,
    app: 'Task',
    writer: 'native',
    revision: 1,
    body: '{"title":"Task","status":"working"}',
    updated: at,
  })
  insert('subscription_recovery_policies', {
    member: lead,
    body: JSON.stringify({
      primary: { provider: 'ollama', model: 'fixture' },
      chat: [{ provider: 'codex-local', model: 'fixture' }],
      work: [],
    }),
  })
  insert('subscription_quota_cooldowns', { member: lead, provider: 'ollama', until: at + 86_400_000 })
  insert('model_placement_policies', {
    member: lead,
    body: JSON.stringify({
      primary: JSON.parse(binding),
      taskClass: 'report-draft',
      candidates: [],
      automaticCandidates: true,
    }),
  })
  insert('model_placement_routes', {
    task: open.id,
    member: lead,
    body: JSON.stringify({
      primary: JSON.parse(binding),
      taskClass: 'report-draft',
      decision: 'baseline',
      reason: 'No evidence yet',
    }),
    updated: at,
  })
  insert('owner_inputs', { key: 'sidebar-agent-order', value: JSON.stringify([lead]) })
  insert('owner_inputs', { key: 'conversation-model', value: 'fixture' })
  insert('hidden_messages', { event: p.event(ada, null, lead, 'text', { text: 'Hidden.' }) })
  insert('owner_inputs', { key: 'conversation-mode:' + lead, value: 'inspect' })
  insert('conversation_work', {
    task: open.id,
    thread: ada,
    origin: said,
    title: 'Release review',
    request: 'Review',
    binding,
    created: at,
    revision: 1,
    applied: 1,
  })
  insert('conversation_work_events', {
    id: randomUUID(),
    task: open.id,
    revision: 1,
    kind: 'progress',
    at,
    payload: '{"text":"Reading"}',
  })
  insert('first_assignments', {
    member: lead,
    revision: '1',
    homebase: '',
    objective: 'Learn the repo',
    brief: '{"evidence":["README.md"]}',
  })
  p.event(ada, null, lead, 'text', { text: 'Recovered a stalled check.', residentWin: true })
  insert('pack_resident', { id: 1, member: lead, thread: ada, enabled: 1, created: at, checked: at })
  insert('pack_resident_incidents', {
    id: randomUUID(),
    kind: 'watch',
    subject: 'PR #1',
    thread: ada,
    state: 'open',
    observed: at,
    detail: 'Stalled',
  })

  const group = randomUUID(),
    archived = randomUUID()
  for (const thread of [group, archived]) {
    insert('threads', { id: thread, owner: lead, binding })
    insert('groups', { id: thread, members: JSON.stringify([lead, builder]) })
  }
  insert('group_archive', { thread: archived, at })
  insert('group_appearance', { thread: group, icon: 'GiWolfHead', color: null })
  insert('group_settings', { thread: group, format: 'open', at })
  insert('group_titles', { thread: group, title: 'Release', initial_title: '' })
  insert('group_guests', {
    id: randomUUID(),
    thread: group,
    label: 'Guest',
    trust: 'advisor',
    disclosure: 'open',
    invite: 'x',
    state: 'seated',
    created: at,
    window_start: 0,
    window_posts: 0,
    posts: 0,
  })

  const council = randomUUID(),
    closedCouncil = randomUUID(),
    session = randomUUID(),
    hearing = randomUUID(),
    item = randomUUID(),
    minutes = randomUUID()
  for (const [id, config] of [
    [council, '{}'],
    [closedCouncil, JSON.stringify({ archivedAt: at })],
  ]) {
    insert('threads', { id, owner: lead, binding })
    insert('councils', { id, name: 'Ship council', config, created: at })
  }
  insert('council_members', {
    council,
    id: lead,
    kind: 'agent',
    name: 'Ada',
    lens: 'Risk',
    brief: '',
    chair: 1,
    decider: 0,
  })
  insert('council_sessions', {
    id: session,
    council,
    objective: 'Ship?',
    phase: 'assessing',
    root: open.root,
    opened: at,
    deadline: at + 1e6,
  })
  insert('council_debates', { session, round: 1, rounds: 2 })
  insert('council_turns', { task: open.id, session, member: lead, kind: 'assess', attempt: 1 })
  insert('council_posts', { session, member: lead, text: 'Ready', at })
  insert('council_temperatures', { session, member: lead, value: 60, note: 'Warm', at })
  insert('council_positions', {
    session,
    member: lead,
    target: builder,
    finding: 1,
    position: 'agree',
    reason: 'Tested',
    at,
  })
  insert('council_assessments', { session, member: lead, stance: 'pursue', body: '{"summary":"Go"}', at })
  insert('council_reports', { id: minutes, session, version: 1, markdown: '# Report', author: lead, at })
  insert('council_briefs', { report: minutes, body: '{"decision":"Ship"}' })
  insert('council_artifacts', { id: randomUUID(), council, name: 'plan.md', sha256: 'x', text: 'Plan', lines: 1, at })
  insert('council_issue_outputs', { session, repository: 'org/repo', number: 4, mode: 'draft', state: 'ready' })
  insert('council_hearings', {
    id: hearing,
    session,
    council,
    name: 'Hearing',
    root: open.root,
    state: 'open',
    closing: 0,
    opened: at,
  })
  insert('council_docket', { id: item, hearing, n: 1, kind: 'question', title: 'Scope', detail: 'What ships?' })
  insert('council_rulings', { item, member: lead, ruling: 'settled', reason: 'Clear', at })
  insert('council_answers', { id: randomUUID(), item, text: 'Everything', at })

  insert('issue_batches', { task: child, homebase: '/tmp', repository: 'org/repo', finish: 'pr', next_check: 0 })
  insert('serial_issue_batches', { batch: child, builder })
  insert('issue_batch_items', { batch: child, url: 'https://github.com/org/repo/issues/1', retries: 0 })
  p.db.exec('pragma foreign_keys=on')
  p.removeMember(gone)
  p.run('update pack set paused=1')
}

test('a Pack with rows in every snapshot section matches the contract in full, windowed and list form', async (t) => {
  const root = tempDir(t),
    pack = randomUUID(),
    p = new Pack(root, pack, 'Contract Pack')
  seed(p)
  const reader = snapshotReader()
  try {
    const result = await reader.read({
      id: pack,
      file: p.db.location()!,
      full: true,
      main: snapshotMain(p, undefined, undefined),
      keep: [],
    })
    assert.equal(result.same, false)
    if (result.same || !('value' in result)) throw Error('Expected the first build')
    assert.equal(result.value.switches.length, 1)
    assert.equal(Object.keys(result.value.activeBackups ?? {}).length, 1)
  } finally {
    await reader.stop()
    p.db.close()
  }
  const runtime = forkRuntime(root, {})
  t.after(async () => {
    await runtime.close()
    rmSync(root, { recursive: true, force: true })
  })
  await runtime.ready
  const full = (await runtime.call('snapshot', { pack })) as PackSnapshot & Record<string, unknown>
  await runtime.call('snapshot', { pack, history: 'window' })
  await runtime.call('snapshot', { pack, history: 'list' })
  await runtime.call('sync', { pack, since: 0 })
  await runtime.call('history', { pack, thread: full.threads[0].id })
  const empty = Object.keys(packSnapshot.shape).filter((key) => {
    const value = full[key]
    return value == null || (typeof value === 'object' && !Object.keys(value).length)
  })
  assert.deepEqual(
    empty.filter((key) => !unseeded.has(key)),
    [],
    'Seed a row for each new snapshot section, or list it in unseeded.',
  )
})

test('the contract check names a renamed, missing or undeclared field', () => {
  const errors = snapshotContractErrors('sync', { seq: 1, removedEvents: [1], renamed: true })
  assert.equal(errors.length, 2)
  assert.match(errors.join('\n'), /removedEvents\.0/)
  assert.match(errors.join('\n'), /renamed/)
})
