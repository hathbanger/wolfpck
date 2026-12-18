import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import { kickoffRound, setGroupFormat } from '../runtime/group-room.ts'

test('a Workshop kickoff gives the build crew the same workspace access as an owner message', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-kickoff-')))
  mkdirSync(join(base, 'packs'))
  const p = new Pack(join(base, 'packs'), randomUUID(), 'Ledger')
  t.after(() => { p.db.close(); rmSync(base, { recursive: true, force: true }) })
  const binding = { provider: 'ollama' as const, model: 'qwen3:8b' }
  const lead = p.one('select owner from threads where id=?', p.agent('Ada', 'Builds the ledger', 'A', binding)).owner
  const crew = p.one('select owner from threads where id=?', p.agent('Quinn', 'Tests the ledger', 'Q', binding)).owner
  const principalFor = (task: { id: string }) => {
    const run = randomUUID()
    p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, p.one('select thread from tasks where id=?', task.id).thread, task.id)
    return agentPrincipal(p, p.one('select * from tasks where id=?', task.id) as any, run)
  }

  const group = randomUUID()
  p.run('insert into threads(id,owner,binding) values(?,?,?)', group, lead, JSON.stringify(binding))
  p.run('insert into groups values(?,?)', group, JSON.stringify([lead, crew]))
  setGroupFormat(p, group, 'build')
  const kicked = kickoffRound(p, group, 'On the owner’s behalf: build the ledger.', 'Mason (Workshop)')!
  assert.equal(principalFor({ id: kicked }).workspaceAssignment, true)

  const quiet = randomUUID()
  p.run('insert into threads(id,owner,binding) values(?,?,?)', quiet, lead, JSON.stringify(binding))
  p.run('insert into groups values(?,?)', quiet, JSON.stringify([lead, crew]))
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, 'unattended')
  p.run(`insert into events(id,thread,task,author,kind,body,at) values(?,?,null,'workshop','text',?,?)`, randomUUID(), quiet, JSON.stringify({ text: 'not a kickoff', workshopRoot: randomUUID() }), Date.now())
  const unattended = p.task(root, lead, quiet, 'Build plan.')
  assert.equal(principalFor({ id: unattended }).workspaceAssignment, false)
})
