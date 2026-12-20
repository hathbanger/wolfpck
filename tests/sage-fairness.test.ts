import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { setAutonomy } from '../runtime/workshop/autonomy.ts'
import { dispatchMemoryReviews } from '../runtime/workshop/memory-reviews.ts'

test('serve a new member before a second batch, and continue past a fenced retry without replaying it', t => {
  const dir = mkdtempSync(join(tmpdir(), 'sage-fair-'))
  const p = new Pack(dir,randomUUID(),'Product')
  const packs = new Set([p])
  const w = createWorkshop(dir,packs,developmentCheckout)
  t.after(() => { for (const pack of packs) pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  installSkillTables(w)
  installReviews(w)
  setAutonomy(w,p,true)
  function backlog(name: string,count: number) {
    const thread = p.agent(name,'fixture','F',{provider:'ollama',model:'fixture'})
    const member = p.one('select owner from threads where id=?',thread).owner
    for (let i=0;i<count;i++) {
      p.message(thread,'For future reports, show the date.')
      const task = p.claim()!
      p.event(thread,task.id,member,'text',{text:'Noted.'})
      p.finish(task,'completed')
    }
    return member
  }
  const busy = backlog('Busy',21), newer = backlog('Newer',1)
  let now = Date.now()+360_000
  function next() {
    dispatchMemoryReviews(w,packs,now+=360_000)
    const job = w.claim()!
    assert.ok(job)
    return { job, member:w.one('select member from workshop_memory_jobs where task=?',job.id).member }
  }
  const first = next()
  assert.equal(first.member,busy)
  w.finish(first.job,'completed')
  const second = next()
  assert.equal(second.member,newer)
  const op = randomUUID()
  w.run("insert into operations(id,task,kind,args,state) values(?,?,'fixture','{}','unknown')",op,second.job.id)
  w.finish(second.job,'blocked')
  const third = next()
  assert.equal(third.member,busy)
  assert.equal(w.one('select state from operations where id=?',op).state,'unknown')
  assert.equal(w.one('select state from tasks where id=?',second.job.id).state,'blocked')
  assert.equal(w.one('select retries from workshop_memory_jobs where task=?',second.job.id).retries,0)
})

test('skip replies whose context expired through a retired document or a newer kit epoch', t => {
  const dir = mkdtempSync(join(tmpdir(), 'sage-expired-'))
  const p = new Pack(dir,randomUUID(),'Product')
  const packs = new Set([p])
  const w = createWorkshop(dir,packs,developmentCheckout)
  t.after(() => { for (const pack of packs) pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  installSkillTables(w)
  installReviews(w)
  setAutonomy(w,p,true)
  const thread = p.agent('Ada','fixture','F',{provider:'ollama',model:'fixture'})
  const member = p.one('select owner from threads where id=?',thread).owner
  function reply(segment: string, text: string) {
    p.message(thread,'For future reports, '+text+'.')
    const task = p.claim()!
    p.event(thread,task.id,member,'text',{text:'Noted.',segment})
    p.finish(task,'completed')
    return p.one("select id from events where author=? order by rowid desc limit 1",member).id
  }
  const retired = reply('doc-context','show the date')
  const stale = reply('kit-context','use tables')
  const current = reply('live-context','cite sources')
  p.run("insert into source_context values('doc-context','gone','v1','guide.md')")
  p.run("insert into kit_epoch values(?,'kit',2)",member)
  p.run("insert into kit_exposure values('kit-context',?,'kit',1)",member)
  p.run("insert into kit_exposure values('live-context',?,'kit',2)",member)
  dispatchMemoryReviews(w,packs,Date.now()+3_600_000)
  const evidence = JSON.parse(w.one('select evidence from workshop_memory_jobs').evidence).map((item: {reply: string}) => item.reply)
  assert.deepEqual(evidence,[current])
  assert.ok(!evidence.includes(retired) && !evidence.includes(stale))
})
