import { createHash } from 'node:crypto'
import { readOwnerReportPage } from './owner-report-page.ts'
import { pageLinks } from './pages.ts'
import { notificationAuthor } from './notification-author.ts'
import type { Pack } from './store.ts'

const reportGraceMs = 30_000
const schema = `
  create table if not exists report_push_cursor (
    id integer primary key check(id=1), page_row integer not null, owner_page_row integer not null
  );
  create table if not exists report_push_pending (
    token text primary key, owner_page integer not null default 0, thread text, event text
  );
  create table if not exists report_push_notified(token text primary key, event text not null);
  create index if not exists report_push_notified_event on report_push_notified(event);`

export type ReportNotice = {
  pack: string
  thread: string
  event: string
  report: string
  pushOnly: true
  title: string
  body: string
}

// Resolve the canonical Pack receipt again on each APNs attempt. It can still
// be pending when the daemon handles the first notice; after acknowledgement
// the notified table is authoritative. Never match an arbitrary linked page.
export function reportNotificationSource(p: Pack, thread: string, event: string, report: string) {
  const sender = notificationAuthor(p,thread,event)
  if (!sender || !/^[a-f0-9]{64}$/.test(report)) return
  const receipts = p.rows(`select token from report_push_notified where event=?
    union select token from report_push_pending where event=? and thread=?`,event,event,thread)
  for (const {token} of receipts) {
    if (createHash('sha256').update(token).digest('hex') !== report) continue
    const published = p.rows(`select title from pages where token=? and member=? and revoked is null and not expired_task(task)`,token,sender.member)[0]
    if (published) return {sender,title:typeof published.title==='string' ? published.title : undefined}
    const page = readOwnerReportPage(p,token,{thread})
    if (page && p.rows(`select 1 from events e join tasks t on e.task=t.id and e.author=t.owner
      where e.id=? and e.thread=? and e.task=? and e.kind='text' and json_extract(e.body,'$.ownerPage')=?`,event,thread,page.task,token).length) return {sender,title:String(page.result).match(/^\s*#{1,3} +([^\r\n]+)(?:\r?\n|$)/)?.[1]?.replace(/ +#+ *$/, '')}
  }
}

export function reportNotifications() {
  const watched = new WeakSet<Pack>()
  function watch(p: Pack) {
    if (watched.has(p)) return
    p.db.exec(schema)
    // First installation starts with new publications. Later restarts retain both
    // the cursor and outstanding notices instead of dropping or replaying history.
    p.run(`insert or ignore into report_push_cursor values(1,
      (select coalesce(max(rowid),0) from pages), (select coalesce(max(rowid),0) from owner_report_pages))`)
    watched.add(p)
  }

  function collect(p: Pack, now = Date.now()) {
    watch(p)
    const cursor = p.one('select page_row,owner_page_row from report_push_cursor where id=1')
    const newPages = p.rows('select rowid page_row,token,revoked from pages where rowid>? order by rowid limit 100',cursor.page_row)
    const newOwnerPages = p.rows('select rowid page_row,id from owner_report_pages where rowid>? order by rowid limit 100',cursor.owner_page_row)
    if (!newPages.length && !newOwnerPages.length && !p.rows('select 1 from report_push_pending limit 1').length) return []
    return p.tx(() => {
      for (const page of newPages) {
        if (page.revoked === null) p.run('insert or ignore into report_push_pending(token) values(?)',page.token)
      }
      if (newPages.length) p.run('update report_push_cursor set page_row=? where id=1',newPages.at(-1)!.page_row)
      for (const page of newOwnerPages) p.run('insert or ignore into report_push_pending(token,owner_page) values(?,1)',page.id)
      if (newOwnerPages.length) p.run('update report_push_cursor set owner_page_row=? where id=1',newOwnerPages.at(-1)!.page_row)
      const notices: {token:string; notice:ReportNotice}[] = []
      const pending = p.rows(`select q.thread,q.event,g.token,g.member,g.task,g.title,g.published,g.revoked,t.state,t.thread sourceThread,s.id quest
        from report_push_pending q join pages g using(token) left join tasks t on t.id=g.task
        left join side_sessions s on s.root=t.root and s.kind='work' where q.owner_page=0
        order by g.published,g.rowid limit 25`)
      for (const page of pending) {
        // A quest returns the answer and its optional links together. Publishing an attachment
        // must never synthesize an earlier report-only message in the parent chat.
        if (page.revoked !== null || page.quest) {
          discard(p,page.token)
          continue
        }
        const report = createHash('sha256').update(page.token).digest('hex')
        let destination = page.event && page.thread ? p.rows(`select e.thread,e.id event from events e join app_threads h on h.id=e.thread
          where e.id=? and e.thread=? and h.peer is null and not exists(select 1 from hidden_messages x where x.event=e.id)`,page.event,page.thread)[0] : undefined
        if (!destination && page.event) {
          // The owner hid or removed the already chosen receiving message.
          discard(p,page.token)
          continue
        }
        if (!destination) {
          const receipt = (thread: string) => p.rows(`select e.thread,e.id event from events e join app_threads h on h.id=e.thread
            where e.thread=? and e.at>=? and h.peer is null and e.author=? and e.kind='text'
              and instr(json_extract(e.body,'$.text'),?)>0
              and not exists(select 1 from hidden_messages x where x.event=e.id)
            order by e.rowid limit 1`,thread,page.published-1000,page.member,page.token)[0]
          const personal = p.rows(`select h.id from app_threads h join active_agents a on a.id=h.owner
            where h.owner=? and h.peer is null and not exists(select 1 from groups g where g.id=h.id)`,page.member)[0]?.id
          destination = (page.sourceThread && receipt(page.sourceThread)) || (personal && receipt(personal))
          if (!destination) {
            // Give the publisher a chance to deliver its own concise report link.
            // If publication outlives the turn, commit a single navigable receipt.
            if (now-page.published<reportGraceMs && !['completed','blocked','cancelled','interrupted'].includes(page.state)) continue
            const source = page.sourceThread && p.rows(`select h.id from app_threads h join active_agents a on a.id=h.owner
              where h.id=? and h.peer is null`,page.sourceThread)[0]?.id
            const thread = source || personal
            if (!thread) {
              discard(p,page.token)
              continue
            }
            const event = p.event(thread,null,page.member,'text',{
              text: `${page.title}\n[Open report](${pageLinks(page.token).url})`,
              pageReportNotification: report,
            })
            destination = {thread,event}
          }
          p.run('update report_push_pending set thread=?,event=? where token=?',destination.thread,destination.event,page.token)
        }
        notices.push({token:page.token,notice:{pack:p.id,thread:destination.thread,event:destination.event,
          report,pushOnly:true,title:'Wolfpack',body:'A report is ready.'}})
      }
      for (const page of p.rows(`select r.id,r.created,t.thread,t.owner,t.id task,q.event
        from report_push_pending q join owner_report_pages r on r.id=q.token join tasks t on t.id=r.task
        where q.owner_page=1 order by r.created,r.rowid limit 25`)) {
        // Use the same authorization as the iPhone's authenticated Page reader.
        if (!readOwnerReportPage(p,page.id,{thread:page.thread})) { discard(p,page.id); continue }
        let receipt = p.rows(`select e.id,json_extract(e.body,'$.text') text from events e
          where e.thread=? and e.task=? and e.author=? and e.kind='text' and json_extract(e.body,'$.ownerPage')=?
          and not exists(select 1 from hidden_messages h where h.event=e.id) order by e.rowid limit 1`,
          page.thread,page.task,page.owner,page.id)[0]
        if (!receipt) {
          if (now-page.created<reportGraceMs) continue
          const text = `[Open report](#owner-page/${page.id})`
          const id = p.event(page.thread,page.task,page.owner,'text',{text,ownerPage:page.id})
          receipt = {id,text}
        }
        // Explicit public publication may save both forms of the same result.
        // Its public Page receipt already supplies the phone's report alert.
        const publicReceipt = p.rows(`select 1 from pages g where g.task=? and g.member=? and g.revoked is null
          and instr(?,g.token)>0 and (exists(select 1 from report_push_pending q where q.token=g.token and q.owner_page=0)
            or exists(select 1 from report_push_notified n where n.token=g.token))`,page.task,page.owner,receipt.text).length
        if (publicReceipt) { discard(p,page.id); continue }
        const report = createHash('sha256').update(page.id).digest('hex')
        p.run('update report_push_pending set thread=?,event=? where token=?',page.thread,receipt.id,page.id)
        notices.push({token:page.id,notice:{pack:p.id,thread:page.thread,event:receipt.id,report,pushOnly:true,
          title:'Wolfpack',body:'A report is ready.'}})
      }
      return notices
    })
  }

  function discard(p: Pack, token: string) {
    p.run('delete from report_push_pending where token=?',token)
  }
  function acknowledge(p: Pack, token: string) {
    p.tx(() => {
      p.run('insert or ignore into report_push_notified select token,event from report_push_pending where token=? and event is not null',token)
      discard(p,token)
    })
  }
  return {watch,collect,acknowledge}
}
