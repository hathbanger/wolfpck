import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { readJobPath, readReplyPath } from '../runtime/turn/job-path.ts'
import { tempPack } from './fixtures/pack.ts'

test('saved plan work sees only its own task and brings in nobody else', async (t) => {
  const { p, threads } = tempPack(t, { name: 'Plans', agents: ['Rivet'] })
  const id: string = p.message(threads.Rivet, 'Write the first step.', true)
  const task = p.one('select * from tasks where id=?', id)
  const signal = new AbortController().signal

  const ordinary = readJobPath(p, task)
  assert.equal(ordinary.coordinates, true)
  assert.equal(ordinary.taskScoped, false)
  assert.equal(ordinary.verify, undefined)
  assert.equal(await ordinary.batch(signal), false)
  assert.equal(await ordinary.routine(signal), false)

  p.db.exec('pragma foreign_keys=off')
  p.run(
    `insert into page_work(id,page,revision,member,reader,session,request,kind,due,brief,root)
      values(?,'page',1,?,'reader','session',?,'code',?,'First step',?)`,
    randomUUID(),
    task.owner,
    randomUUID(),
    Date.now(),
    task.root,
  )
  const plan = readJobPath(p, task)
  assert.equal(plan.coordinates, false)
  assert.equal(plan.taskScoped, true)
  assert.equal(typeof plan.verify, 'function')
})

// Fills the columns a fixture doesn't care about.
function insert(p: any, table: string, values: Record<string, unknown>) {
  const row = { ...values }
  for (const c of p.rows(`pragma table_info(${table})`))
    if (c.notnull && c.dflt_value === null && !(c.name in row)) row[c.name] = /int/i.test(c.type) ? 0 : randomUUID()
  const names = Object.keys(row)
  p.run(`insert into ${table}(${names.join(',')}) values(${names.map(() => '?').join(',')})`, ...Object.values(row))
}

test('a public issue works from its brief, and its reply is held once the approval is gone', (t) => {
  const { p, threads } = tempPack(t, { name: 'Issues', agents: ['Rivet'] })
  const id: string = p.message(threads.Rivet, 'Fix the public issue.', true)
  const task = p.one('select * from tasks where id=?', id)
  const ordinary = readJobPath(p, task)
  assert.equal(ordinary.briefOnly, false)
  assert.equal(ordinary.bareWorkspace, false)
  assert.equal(readReplyPath(p, id).replyAllowed, undefined)

  p.db.exec('pragma foreign_keys=off')
  insert(p, 'public_issue_handoffs', {
    child: id,
    recipient: task.owner,
    url: 'https://github.com/example/fixture/issues/1',
    role: 'engineering',
  })
  const issue = readJobPath(p, task)
  assert.equal(issue.briefOnly, true)
  assert.equal(issue.bareWorkspace, true)
  assert.equal(issue.startedByFinding, false)
  assert.equal(readReplyPath(p, id).replyAllowed?.('lead', task.owner), false)
})

test('a model review keeps its own model and stops when its route is withdrawn', (t) => {
  const { p, threads } = tempPack(t, { name: 'Reviews', agents: ['Rivet'] })
  const id: string = p.message(threads.Rivet, 'Review the finding.', true)
  assert.equal(readJobPath(p, p.one('select * from tasks where id=?', id)).routineModel, true)

  const lead: string = p.message(threads.Rivet, 'Check this finding.', true)
  p.db.exec('pragma foreign_keys=off')
  p.run('update tasks set parent=? where id=?', lead, id)
  const task = p.one('select * from tasks where id=?', id)
  const finding: string = p.event(threads.Rivet, lead, 'system', 'workshop_model_finding', {
    purpose: 'public_model_read_only_review',
    sender: 'sender',
    recipient: task.owner,
  })
  const request = finding ?? p.one("select id from events where kind='workshop_model_finding'").id
  insert(p, 'consultations', { child: id, request })
  insert(p, 'consultation_steps', { lead, child: id, read_only: 1, fingerprint: 'workshop-model-review:' + request })
  const review = readJobPath(p, task)
  assert.equal(review.bareWorkspace, true)
  assert.equal(review.routineModel, false)
  assert.equal(review.briefOnly, false)
  assert.throws(() => review.authorize?.(), /no longer authorized/)
  const reply = readReplyPath(p, id)
  assert.equal(reply.startedByFinding, true)
  assert.equal(reply.replyAllowed?.('sender', task.owner), false)
})
