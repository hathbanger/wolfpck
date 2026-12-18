import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { broker, brokerOps } from '../runtime/broker.ts'
import { deploymentContext } from '../runtime/ceremony-services.ts'
import { bindDiagnostics, storedConnector, toolkitCommand } from '../runtime/toolkit/host.ts'

// No ambient CLI, local configuration, sockets, or provider traffic is needed.
test('stored Sentry and Railway use distinct Pack grants and fail closed', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'wp-connectors-'))
  const pack = new Pack(base, randomUUID(), 'Fixture')
  const other = new Pack(base, randomUUID(), 'Other')
  t.after(async () => { other.db.close(); pack.db.close(); await rm(base, { recursive: true, force: true }) })
  const member = pack.one('select owner from threads where id=?', pack.agent('A', 'Engineer', 'A', { provider: 'ollama', model: 'fixture' })).owner
  const sentryRef = randomUUID(), railwayRef = randomUUID()
  const fixtureValue = randomUUID(), projectId = randomUUID(), environmentId = randomUUID(), deploymentId = randomUUID()
  const createdAt = '2026-01-01T00:00:00Z'
  let rejected = false, wrongTarget = false, deploymentReads = 0
  t.mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
    const target = new URL(url)
    assert.equal(init?.redirect, 'error')
    const headers = new Headers(init?.headers)
    if (target.hostname === 'sentry.io') {
      assert.equal(target.pathname, '/api/0/projects/demo/backend/issues/')
      assert.equal(headers.get('authorization'), ['Bearer', fixtureValue].join(' '))
      if (rejected) return new Response(fixtureValue, { status: 403 })
      return Response.json([
        { id: '123', project: { slug: 'backend' }, count: '2', lastSeen: createdAt, level: 'error', title: fixtureValue },
        { id: '999', project: { slug: 'wrong' }, count: '1', lastSeen: createdAt, level: 'error' },
      ])
    }
    assert.equal(target.href, 'https://backboard.railway.com/graphql/v2')
    assert.equal(headers.get('project-access-token'), fixtureValue)
    assert.equal(headers.has('authorization'), false)
    if (rejected) return new Response(fixtureValue, { status: 403 })
    const payload = JSON.parse(String(init?.body))
    if (payload.query.includes('projectToken')) return Response.json({ data: { projectToken: { projectId, environmentId: wrongTarget ? randomUUID() : environmentId } } })
    assert.deepEqual(payload.variables, { input: { projectId, environmentId } })
    assert.match(payload.query, /^query\s/)
    deploymentReads++
    return Response.json({ data: { deployments: { edges: [
      { node: { id: deploymentId, status: 'SUCCESS', createdAt, raw: fixtureValue } },
      { node: { id: fixtureValue, status: 'SUCCESS', createdAt } },
    ] } } })
  })
  bindDiagnostics(broker(brokerOps((a, scope) => {
    assert.equal(a.pack, pack.id)
    assert.equal(a.member, member)
    assert.equal(a.ref, scope === 'toolkit.sentry' ? sentryRef : railwayRef)
    assert.ok(['toolkit.sentry', 'toolkit.railway'].includes(scope))
    return { value: fixtureValue }
  })))
  const sentry = () => storedConnector(pack, 'sentry', {})
  const rail = async () => (await deploymentContext(base, [], new AbortController().signal, () => storedConnector(pack, 'railway', {})))[0]
  const setup = { outcome: 'setup_required' }
  await assert.rejects(sentry(), setup)
  assert.equal((await rail()).state, 'setup required')
  pack.run('insert into grants values (?,?,?,1)', sentryRef, member, 'toolkit.sentry')
  pack.run('insert into grants values (?,?,?,1)', railwayRef, member, 'toolkit.railway')
  await toolkitCommand(pack, 'toolkitConnector', { ref: sentryRef, org: 'demo', project: 'backend' })
  const railwayTarget = { provider: 'railway', projectId, environmentId }
  await assert.rejects(toolkitCommand(pack, 'toolkitConnector', { ...railwayTarget, ref: sentryRef }))
  await assert.rejects(toolkitCommand(other, 'toolkitConnector', { ...railwayTarget, ref: railwayRef }))
  await toolkitCommand(pack, 'toolkitConnector', { ...railwayTarget, ref: railwayRef })
  const issues = await sentry()
  assert.deepEqual(issues.map((i: {id: string}) => i.id), ['123'])
  assert.ok(!JSON.stringify(issues).includes(fixtureValue))
  const deployments = await rail()
  assert.equal(deployments.state, 'connected')
  assert.deepEqual(deployments.records, [[deploymentId, 'SUCCESS', createdAt].join(' · ')])
  wrongTarget = true
  assert.equal((await rail()).state, 'setup required')
  assert.equal(deploymentReads, 1)
  rejected = true
  await assert.rejects(sentry(), (error: unknown) => error instanceof Error && !error.message.includes(fixtureValue) && (error as Error & {outcome: string}).outcome === 'setup_required')
  assert.equal((await rail()).state, 'setup required')
  rejected = false
  wrongTarget = false
  pack.run('update grants set enabled=0 where member=?', member)
  await assert.rejects(sentry(), setup)
  assert.equal((await rail()).state, 'setup required')
  await toolkitCommand(pack, 'toolkitConnector', { provider: 'railway' })
  assert.equal(pack.rows("select 1 from kit_connector where id='railway'").length, 0)
})
