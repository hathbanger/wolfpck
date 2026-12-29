import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { ownerLimit } from './fixtures/sharing-reader.ts'

const request = 'For this stand-alone exercise, ask Bob about port readiness.'
for (const suffix of ['', ' Work alone.', ' Keep this private.']) {
  test(`consultation for a stand-alone exercise${suffix || ': named delivery'}`, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'consult-exercise-'))
    const p = new Pack(dir, randomUUID(), 'Exercise')
    t.after(() => { p.db.close(); rmSync(dir, {recursive:true, force:true}) })
    const member = (name:string) => p.agent(name, 'Reviewer', 'W', {provider:'ollama',model:'fixture'})
    const thread = member('Alice'), bob = p.one('select owner from threads where id=?', member('Bob')).owner
    const other = p.one('select owner from threads where id=?', member('Cara')).owner
    const text = request + suffix
    const task = p.message(thread, text, true), lead = p.claim()!
    assert.equal(lead.id, task)
    const run = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task,'{}')
    ownerLimit(p, suffix.trim())
    const c = agentPrincipal(p, lead, run, [{id:bob,name:'Bob'}])
    const args = {member:'Bob',topic:'port readiness',focus:'constraint'}
    assert.notEqual((await invoke(p,c,'team.consult',{...args,member:other})).outcome,'ok')
    const result = await invoke(p,c,'team.consult',args)
    if (suffix) {
      assert.equal(result.outcome,'denied')
      assert.ok(result.summary.includes(suffix.trim()),result.summary)
      assert.equal(p.rows('select 1 from tasks where parent=?',task).length,0)
      assert.equal(p.rows('select 1 from outbox').length,0)
      return
    }
    assert.equal(result.outcome,'ok',result.summary)
    const [row] = p.rows('select body from outbox')
    const envelope = JSON.parse(row.body)
    assert.equal(envelope.to,bob)
    p.receive(bob,p.one('select peer from agents where id=?',lead.owner).peer,envelope)
    const event = p.one("select body from events where task=? and json_extract(body,'$.message')=?",envelope.task,envelope.id)
    assert.equal(JSON.parse(event.body).text,'Which constraints apply to “port readiness”?')
  })
}
