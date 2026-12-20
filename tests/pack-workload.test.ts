import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { packWorkload } from '../runtime/pack-workload.ts'
import { packDashboard } from '../runtime/pack-dashboard.ts'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'pack-workload-'))
  const p = new Pack(dir,randomUUID(),'Workload test')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const addAgent = (name: string) => {
    const thread = p.agent(name,'Engineer',name[0],{provider:'ollama',model:'fixture'})
    const id = p.one('select owner from threads where id=?',thread).owner
    const root = () => {
      const id = randomUUID()
      p.run('insert into roots(id,objective) values(?,?)',id,'Fixture task')
      return id
    }
    const task = (state: string, job = root(), parent: string | null = null) => p.task(job,id,thread,'Fixture task',state,parent)
    return {id,thread,root,task}
  }
  return {p,addAgent}
}

test('workload groups retries by root and distinguishes queued work, waiting and review', async t => {
  const {p,addAgent} = fixture(t)
  const alpha = addAgent('Alpha'), backup = addAgent('Backup')
  const retry = alpha.root()
  alpha.task('blocked',retry)
  alpha.task('blocked',retry)
  alpha.task('completed',retry)
  const active = alpha.root()
  alpha.task('running',active)
  alpha.task('queued',active)
  alpha.task('queued')
  alpha.task('waiting_for_event')
  alpha.task('waiting_for_input')
  const review = alpha.root()
  alpha.task('blocked',review)
  alpha.task('interrupted',review)
  backup.task('waiting_for_teammate')
  const rows = packWorkload(p)
  const lead = rows.find(row=>row.id===alpha.id)!
  assert.deepEqual([lead.running,lead.queued,lead.waiting,lead.needsInput,lead.needsReview,lead.completedRoots,lead.availability], [1,1,1,1,1,1,'at_capacity'])
  const helper = rows.find(row=>row.id===backup.id)!
  assert.equal(helper.waiting,1)
  assert.equal(helper.availability,'available')
  const actual = await packDashboard(p,{peers:new Map()})
  assert.deepEqual(actual.work,rows)
})

test('paused branches and cancelled or completed roots cannot inflate capacity demand', t => {
  const {p,addAgent} = fixture(t)
  const wolf = addAgent('Wolf'), helper = addAgent('Helper')
  const paused = wolf.root(), parent = wolf.task('queued',paused)
  helper.task('queued',paused,parent)
  p.run('insert into task_pauses values(?)',parent)
  const cancelled = wolf.root()
  wolf.task('queued',cancelled)
  p.run('update roots set cancelled=1 where id=?',cancelled)
  const earlier = wolf.root()
  wolf.task('interrupted',earlier)
  wolf.task('completed',earlier)
  const rows = packWorkload(p)
  const row = rows.find(row=>row.id===wolf.id)!
  assert.equal(rows.find(row=>row.id===helper.id)!.paused,1)
  assert.deepEqual([row.queued,row.paused,row.needsReview,row.completedRoots,row.availability],[0,1,0,1,'available'])
  p.run('update pack set paused=1')
  assert.ok(packWorkload(p).every(row=>row.availability==='paused'))
})


test('serial issue build retries on fresh roots remain one assignment per issue', t => {
  const {p,addAgent} = fixture(t)
  const lead = addAgent('Tally'), builder = addAgent('Bolt')
  const batch = lead.task('waiting_for_teammate')
  p.run('insert into issue_batches(task,homebase,repository,finish,next_check) values(?,?,?,?,?)',batch,'/fixture','org/project','merge',0)
  p.run('insert into serial_issue_batches values(?,?)',batch,builder.id)
  const first = 'https://github.com/org/project/issues/1', second = 'https://github.com/org/project/issues/2'
  const previous = builder.task('blocked'), retry = builder.task('queued'), other = builder.task('queued')
  p.run('insert into issue_batch_items(batch,url,worker) values(?,?,?)',batch,first,retry)
  p.run('insert into issue_batch_items(batch,url,worker) values(?,?,?)',batch,second,other)
  p.run('insert into issue_build_attempts values(?,?,?)',batch,first,previous)
  const read = () => packWorkload(p).find(row=>row.id===builder.id)!
  assert.deepEqual([read().queued,read().needsReview],[2,0])
  p.run("update tasks set state='interrupted' where id=?",retry)
  p.run('update issue_batch_items set closed_at=? where batch=? and url=?',Date.now(),batch,first)
  assert.deepEqual([read().queued,read().needsReview,read().completedRoots],[1,0,1])
})
