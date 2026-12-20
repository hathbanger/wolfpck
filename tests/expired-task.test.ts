import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { taskExpired } from '../runtime/source-context.ts'

test('expired_task matches the expired_source_tasks view for direct, segment and exposure sources', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'wolfpack-expired-task-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const p = new Pack(base, randomUUID(), 'Research')
  p.db.exec('PRAGMA foreign_keys=OFF')
  const task = (id: string) => p.run("insert into tasks(id,state,input) values(?,'done','x')", id)
  for (const id of ['fresh', 'stale-doc', 'stale-segment', 'stale-epoch', 'current-epoch', 'renamed']) task(id)
  p.run("insert into knowledge_docs(id,name,head,active) values('d1','a.md','v2',1),('d2','b.md','v1',1)")
  p.run("insert into source_context values('fresh','d1','v2','a.md'),('stale-doc','d1','v1','a.md'),('renamed','d2','v1','old.md')")
  p.run("insert into segments(id,task) values('seg1','stale-segment'),('seg2','fresh')")
  p.run("insert into source_context values('seg1','d2','v0','b.md'),('seg2','d2','v1','b.md')")
  p.run("insert into kit_epoch values('m','r',3)")
  p.run("insert into kit_exposure values('stale-epoch','m','r',2),('current-epoch','m','r',3)")
  const view = new Set(p.rows('select task from expired_source_tasks').map(r => r.task))
  const ids = p.rows('select id from tasks order by id').map(r => r.id as string)
  assert.deepEqual(ids.filter(id => p.one('select expired_task(?) e', id).e === 1), ids.filter(id => view.has(id)))
  assert.deepEqual(ids.filter(id => taskExpired(p, id)), ['renamed', 'stale-doc', 'stale-epoch', 'stale-segment'])
  assert.equal(p.one('select expired_task(null) e').e, 0)
  p.run("update knowledge_docs set head='v1' where id='d1'")
  assert.equal(taskExpired(p, 'stale-doc'), false)
  assert.equal(taskExpired(p, 'fresh'), true)
})
