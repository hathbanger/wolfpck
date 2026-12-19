import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { setAutonomy } from '../runtime/workshop/autonomy.ts'
import { dispatchMemoryReviews, finishMemoryReview, learnedGuidance, memoryReviewForTask } from '../runtime/workshop/memory-reviews.ts'
import { mayRun } from '../server/roles.ts'
import { forkRuntime } from './fixtures/headless.ts'

test('only an admin may submit owner guidance feedback', () => {
  for (const role of ['viewer','member','operator'] as const) assert.equal(mayRun(role,'workshopMemoryFeedback'),false)
  assert.equal(mayRun('admin','workshopMemoryFeedback'),true)
})

test('owner feedback uses the current visible version; individual dismissal rolls back only its topic', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'sage-feedback-'))
  const p = new Pack(dir, randomUUID(), 'Product')
  const packs = new Set([p])
  const w = createWorkshop(dir, packs, developmentCheckout)
  installSkillTables(w)
  installReviews(w)
  setAutonomy(w, p, true)
  const thread = p.agent('First', 'test', 'F', { provider:'ollama', model:'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  let now = Date.now() + 360_000
  function review(text: string, preferences: [string,string][]) {
    p.message(thread, text)
    const task = p.claim()!
    const source = p.one("select id from events where task=? and author='owner'", task.id).id
    p.event(thread, task.id, member, 'text', { text:'Noted.' })
    p.finish(task, 'completed')
    dispatchMemoryReviews(w, packs, now += 60_000)
    const run = w.claim()!
    finishMemoryReview(w, run, memoryReviewForTask(w,run.id)!, JSON.stringify(preferences.map(([topic,guidance]) => ({source,quote:text,topic,guidance}))))
    return w.one('select event from workshop_memory_news where task=?',run.id).event
  }
  const old = review('For future invoices use francs.', [['invoices','Use francs on invoices.']])
  const current = review('Update future invoices to euros and date every summary.', [['invoices','Use euros on invoices.'],['summaries','Date every summary.']])
  p.message(thread,'Check the backlog for this disposable review.')
  const pending = p.claim()!
  p.event(thread,pending.id,member,'text',{text:'Fixture reply.'})
  p.finish(pending,'completed')
  dispatchMemoryReviews(w,packs,now += 60_000)
  const exhausted = w.claim()!
  w.finish(exhausted,'blocked')
  w.run('update workshop_memory_jobs set retries=2 where task=?',exhausted.id)
  const oldId = w.one('select id from workshop_memory_versions order by rowid limit 1').id
  const origin = { pack:w.id, thread:workshopIdentity(w)!.thread }
  w.run('update pack set paused=1') // no background execution in the disposable service
  const runtime = forkRuntime(dir, {})
  t.after(async () => { await runtime.close(); for (const pack of packs) pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  await runtime.ready
  const state = () => runtime.call('workshopState',origin)
  const ctl = (event:string,version:string,verdict:string) => runtime.call('workshopMemoryFeedback',{...origin,event,version,verdict})
  assert.deepEqual((await state()).blockedMemory,[{task:exhausted.id,state:'blocked',retries:2,reason:'exhausted'}])
  const item = (await state()).news.find((n:{id:string}) => n.id===current)
  const [invoice, summary] = item.versions
  assert.equal(invoice.topic,'invoices')
  assert.equal(summary.topic,'summaries')
  await assert.rejects(runtime.call('workshopMemoryFeedback',{pack:p.id,thread,event:current,version:invoice.id,verdict:'incorrect'}),/Dexter/)
  assert.equal(await ctl(old,oldId,'incorrect'),false)
  assert.equal(await ctl(old,invoice.id,'incorrect'),false)
  assert.equal(await ctl(current,summary.id,'helpful'),true)
  assert.equal(await ctl(current,summary.id,'helpful'),false)
  assert.equal(await ctl(current,invoice.id,'one-off'),true)
  assert.equal(await ctl(current,invoice.id,'one-off'),false)
  const remaining = (await state()).news.find((n:{id:string}) => n.id===current).versions
  assert.deepEqual(remaining,[{...summary,helpful:true}])
  assert.deepEqual(learnedGuidance(p,member).map(v=>v.guidance),['Date every summary.','Use francs on invoices.'])
  assert.equal(w.one('select count(*) n from workshop_memory_feedback').n,2)
  p.run('insert into hidden_messages(event) values(?)',summary.source)
  assert.equal(await ctl(current,summary.id,'incorrect'),false)
  assert.deepEqual((await state()).news.find((n:{id:string})=>n.id===current).versions,[])
  await runtime.call('workshopAutonomy',{...origin,source:p.id,enabled:false})
  assert.equal(await ctl(old,oldId,'incorrect'),false)
  assert.deepEqual((await state()).blockedMemory,[])
  assert.deepEqual(learnedGuidance(p,member),[])
})
