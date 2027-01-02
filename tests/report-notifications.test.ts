import { mobileReports } from '../runtime/mobile-reports.ts'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { publishPage, revokePage } from '../runtime/pages.ts'
import { saveOwnerReportPage } from '../runtime/owner-report-page.ts'
import { reportNotificationSource, reportNotifications } from '../runtime/report-notifications.ts'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { chiefChat, setupCommandCenter } from '../runtime/command-center.ts'

const report = { title:'Private report', summary:'This report is ready for its owner.', sections:[{heading:'Evidence',body:'Verified checks.'}] }
function fixture(t: test.TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-report-alert-'))
  const p=new Pack(dir,uuid(),'Report fixture')
  const packs=new Set([p])
  t.after(()=>{for(const pack of packs)pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=p.agent('Dexter','Reports','D',{provider:'ollama',model:'fixture'})
  const member=p.one('select owner from threads where id=?',thread).owner
  const root=uuid()
  p.run('insert into roots(id,objective) values(?,?)',root,'Publish report')
  const task=p.task(root,member,thread,'Publish a report','running')
  return {p,thread,member,task,root,dir,packs}
}

test('each new Page has one report-ready notice; two Pages in one reply do not collapse into one message',t=>{
  const {p,thread,member,task}=fixture(t)
  const history=publishPage(p,member,task,report)
  const feed=reportNotifications(), messages=desktopMessages()
  feed.watch(p);messages.watch(p)
  const first=publishPage(p,member,task,report)
  const second=publishPage(p,member,task,{...report,title:'Another report'})
  const event=p.event(thread,task,member,'text',{text:`[First](${first.url})\n[Second](${second.url})`})
  assert.notEqual(first.token,second.token)
  const notices=feed.collect(p)
  assert.equal(notices.length,2)
  assert.deepEqual(notices.map(n=>n.token),[first.token,second.token])
  assert.ok(notices.every(n=>n.notice.event===event && n.notice.thread===thread && n.notice.pushOnly))
  assert.notEqual(notices[0].notice.report,notices[1].notice.report)
  assert.ok(!JSON.stringify(notices.map(n=>n.notice)).includes(first.token))
  assert.ok(!notices.some(n=>n.token===history.token))
  for(const n of notices)feed.acknowledge(p,n.token)
  assert.equal(messages.collect(p,new Set([event]))[0].push,false)
  const restarted=reportNotifications();restarted.watch(p)
  assert.deepEqual(restarted.collect(p),[])
  const normal=p.event(thread,task,member,'text',{text:'An ordinary progress message'})
  assert.equal(messages.collect(p).find(n=>n.event===normal)?.push,undefined)
})

test('publication survives a restart and supplies a navigable receipt even when the agent never returns its link',t=>{
  const {p,thread,member,task}=fixture(t)
  const feed=reportNotifications();feed.watch(p)
  const page=publishPage(p,member,task,report)
  assert.deepEqual(feed.collect(p),[])
  const restarted=reportNotifications();restarted.watch(p)
  const now=Date.now()+31_000
  const [delivery]=restarted.collect(p,now)
  assert.equal(delivery.token,page.token)
  const receipt=p.one('select body from events where id=? and thread=?',delivery.notice.event,thread)
  assert.ok(JSON.parse(receipt.body).text.includes(page.url))
  assert.deepEqual(restarted.collect(p,now),[delivery])
  restarted.acknowledge(p,page.token)
  assert.equal(p.one("select count(*) n from events where json_extract(body,'$.pageReportNotification')=?",delivery.notice.report).n,1)
  const messages=desktopMessages();messages.watch(p)
  const final=p.event(thread,task,member,'text',{text:`[Report](${page.url})`})
  assert.equal(messages.collect(p).find(n=>n.event===final)?.push,false)
  const revoked=publishPage(p,member,task,report);revokePage(p,revoked.token)
  assert.deepEqual(restarted.collect(p,now),[])
})

test('a Council Page and a Chief report also get exact owner-visible destinations',t=>{
  const {p,thread,member,dir,packs}=fixture(t)
  const feed=reportNotifications();feed.watch(p)
  const council=publishPage(p,member,null,report)
  const receipt=p.event(thread,null,member,'text',{text:`[Council report](${council.url})`})
  assert.equal(feed.collect(p)[0].notice.event,receipt)
  feed.acknowledge(p,council.token)
  const center=setupCommandCenter(dir,packs)
  const chief=chiefChat(center)!
  feed.watch(center)
  const root=uuid();center.run('insert into roots(id,objective) values(?,?)',root,'Report')
  const task=center.task(root,chief.member,chief.thread,'Publish','running')
  const page=publishPage(center,chief.member,task,report)
  const event=center.event(chief.thread,task,chief.member,'text',{text:`[Chief report](${page.url})`})
  const [notice]=feed.collect(center)
  assert.equal(notice.notice.pack,center.id)
  assert.equal(notice.notice.thread,chief.thread)
  assert.equal(notice.notice.event,event)
})


test('report portraits require the exact canonical receipt and a still-authorized page and author',t=>{
  const {p,thread,member,task}=fixture(t)
  const feed=reportNotifications();feed.watch(p)
  const page=publishPage(p,member,task,report)
  const event=p.event(thread,task,member,'text',{text:`[Report](${page.url})`})
  const copy=p.event(thread,task,member,'text',{text:`[Copy](${page.url})`})
  const [delivery]=feed.collect(p)
  assert.equal(delivery.notice.event,event)
  const id=delivery.notice.report
  const resolve=()=>reportNotificationSource(p,thread,event,id)
  assert.equal(resolve()?.sender.member,member)
  feed.acknowledge(p,page.token)
  assert.equal(resolve()?.sender.member,member)
  assert.equal(reportNotificationSource(p,thread,copy,id),undefined)
  assert.equal(reportNotificationSource(p,uuid(),event,id),undefined)
  assert.equal(reportNotificationSource(p,thread,event,'0'.repeat(64)),undefined)
  p.run('insert into hidden_messages(event) values(?)',event)
  assert.equal(resolve(),undefined)
  p.run('delete from hidden_messages where event=?',event)
  p.run('insert into source_context(context,doc,version,name) values(?,?,?,?)',task,'revoked-doc','version','Source')
  assert.equal(resolve(),undefined)
  p.run('delete from source_context where context=?',task)
  p.run('insert into removed_members values(?,?)',member,Date.now())
  assert.equal(resolve(),undefined)
  p.run('delete from removed_members where member=?',member)
  assert.equal(resolve()?.sender.member,member)
  revokePage(p,page.token)
  assert.equal(resolve(),undefined)
  p.run('update pages set revoked=null where token=?',page.token)
  p.run('delete from pages where token=?',page.token)
  assert.equal(resolve(),undefined)
})


test('private Page sender uses the authorized native receipt rather than thread ownership',t=>{
  const {p,thread,member,task,root}=fixture(t)
  const feed=reportNotifications();feed.watch(p)
  const source=p.event(thread,task,'owner','text',{text:'Make a private report.',ownerReportAuthorized:1})
  const segment=uuid()
  p.run('insert into segments(id,thread,task) values(?,?,?)',segment,thread,task)
  const id=saveOwnerReportPage(p,{id:task,thread,owner:member,root},segment,source,'# Friday release report\n\nPrivate report text.')!
  assert.ok(id)
  const event=p.event(thread,task,member,'text',{text:`[Open report](#owner-page/${id})`,ownerPage:id})
  const [delivery]=feed.collect(p)
  assert.equal(delivery.notice.event,event)
  feed.acknowledge(p,id)
  const resolve=()=>reportNotificationSource(p,thread,event,delivery.notice.report)
  assert.equal(resolve()?.sender.member,member)
  assert.equal(resolve()?.title,'Friday release report')
  p.run("update events set body=json_remove(body,'$.ownerReportAuthorized') where id=?",source)
  assert.equal(resolve(),undefined)
  p.run("update events set body=json_set(body,'$.ownerReportAuthorized',1) where id=?",source)
  p.run('insert into hidden_messages(event) values(?)',source)
  assert.equal(resolve(),undefined)
  p.run('delete from hidden_messages where event=?',source)
  p.run('delete from owner_report_pages where id=?',id)
  assert.equal(resolve(),undefined)
})

test('recent reports keep existing links and omit revoked or inaccessible reports', t=>{
  const {p,thread,member,task,root}=fixture(t)
  const shared=publishPage(p,member,task,report,{mode:'signed-in',allow:[]})
  const source=p.event(thread,task,'owner','text',{text:'Make a private report.',ownerReportAuthorized:1})
  const segment=uuid()
  p.run('insert into segments(id,thread,task) values(?,?,?)',segment,thread,task)
  const id=saveOwnerReportPage(p,{id:task,thread,owner:member,root},segment,source,'# Release notes\nThe checks passed.')!
  const rows=mobileReports([p])
  assert.equal(rows.find(row=>row.id===shared.token)?.url,shared.url)
  assert.equal(rows.find(row=>row.id===shared.token)?.restricted,true)
  const only=rows.find(row=>row.id===id)
  assert.equal(only?.thread,thread)
  assert.equal(only?.title,'Release notes')
  assert.equal(only?.url,undefined)
  assert.ok(!JSON.stringify(rows).includes('The checks passed.'))
  revokePage(p,shared.token)
  p.run('insert into hidden_messages(event) values(?)',source)
  assert.deepEqual(mobileReports([p]),[])
})

test('the Work library keeps independent shelves and preserves the audience of each link', t => {
  const {p,thread,member,task}=fixture(t)
  const plan=publishPage(p,member,task,{...report,plan:{steps:['Review'],decisions:[]}})
  const routed=publishPage(p,member,task,report,{mode:'signed-in',allow:[]})
  p.run('insert into routine_leadership_deliveries values(?,?,?,?,?,?)',task,'alpha',p.id,thread,uuid(),routed.token)
  const poll=publishPage(p,member,task,{...report,poll:{question:'Ship?',choices:['Yes','Wait']}})
  for(let n=0;n<27;n++) publishPage(p,member,task,{...report,title:'Page '+n})
  const library=mobileReports([p],true)
  assert.equal(library.filter(row=>row.category==='page').length,25)
  assert.deepEqual(library.filter(row=>row.category==='plan').map(row=>[row.id,row.url,row.restricted]),[[plan.token,plan.url,true]])
  assert.deepEqual(library.filter(row=>row.category==='report').map(row=>[row.id,row.url,row.restricted]),[[routed.token,routed.url,true]])
  assert.ok(!library.some(row=>row.id===poll.token))
  assert.ok(!mobileReports([p]).some(row=>row.id===plan.token))
  revokePage(p,plan.token)
  assert.ok(!mobileReports([p],true).some(row=>row.id===plan.token))
})
