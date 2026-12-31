import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { contextExpired, rememberSources } from '../runtime/source-context.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { ownerLimit } from './fixtures/sharing-reader.ts'

test('background handoffs refuse stale access lineage before queueing and deliver a clean assignment', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'wolfpack-assignment-sources-'))
  const p = new Pack(base, randomUUID(), 'Assignment sources')
  t.after(() => {
    p.db.close()
    rmSync(base, { recursive: true, force: true })
  })
  ownerLimit(p)
  const binding = { provider: 'ollama', model: 'fixture' } as const
  const thread = p.agent('Alice', 'Lead', 'A', binding)
  const bob = p.agent('Bob', 'Research', 'B', binding)
  const sender = p.one('select owner from threads where id=?', thread).owner
  const receiver = p.one('select owner from threads where id=?', bob).owner
  writeFileSync(join(p.knowledgeDir(), 'Schedule.md'), 'Current schedule')
  p.knowledge.sync()
  const note = p.one('select id,head version,name from knowledge_docs where active=1') as {
    id: string
    version: string
    name: string
  }
  const topic = 'Summarize the synthetic schedule.'
  const start = () => {
    const id = p.message(thread, 'Please assign Bob in the background to summarize the synthetic schedule.')
    const lead = p.claim()!
    assert.equal(lead.id, id)
    const run = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, id, '{}')
    rememberSources(p, id, [note])
    const principal = agentPrincipal(p, lead, run, [{ id: receiver, name: 'Bob' }])
    const args = { member: 'Bob', topic, focus: 'fact', mode: 'assign' }
    return { lead, send: () => invoke(p, principal, 'team.consult', args) }
  }
  const old = start()
  const resource = randomUUID()
  p.run('insert into kit_exposure values(?,?,?,0)', old.lead.id, sender, resource)
  p.run('insert into kit_epoch values(?,?,1)', sender, resource)
  assert.equal(contextExpired(p, old.lead.id), true)
  const refusal = await old.send()
  assert.equal(refusal.outcome, 'stale', refusal.summary)
  assert.match(refusal.summary, /access record/i)
  assert.ok(refusal.summary.includes(resource))
  assert.equal(p.rows('select id from tasks where parent=?', old.lead.id).length, 0)
  assert.equal(p.rows("select id from outbox where json_extract(body,'$.kind')='question'").length, 0)
  p.finish(old.lead, 'completed')

  const fresh = start()
  const sent = await fresh.send()
  assert.equal(sent.outcome, 'ok', sent.summary)
  const child = (sent.data as Row).child
  const question = JSON.parse(
    p.one(
      "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
      child,
    ).body,
  )
  const peer = p.one('select peer from agents where id=?', sender).peer
  p.receive(receiver, peer, question)
  assert.equal(
    p.rows(
      "select id from events where task=? and thread=? and json_extract(body,'$.message')=?",
      child,
      question.thread,
      question.id,
    ).length,
    1,
  )
  const recipient = p.claim()!
  assert.equal(recipient.id, child)
  assert.equal(recipient.owner, receiver)
  assert.equal(contextExpired(p, recipient.id), false)
})
