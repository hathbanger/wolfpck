import { randomBytes } from 'node:crypto'
import type { Pack } from './store.ts'
import { scrub } from './credential-redaction.ts'
import { ownerReportIntent, publicPageCreationIntent } from './report-intent.ts'
import { pageBody, pageLinks } from './pages.ts'

// Owner results do not participate in public Page routes, lists or fan-out.
export const ownerReportPageSchema = `
  CREATE TABLE IF NOT EXISTS owner_report_pages (
    id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks, root TEXT NOT NULL,
    source TEXT NOT NULL REFERENCES events, segment TEXT NOT NULL REFERENCES segments,
    result TEXT NOT NULL, created INTEGER NOT NULL, recovered_event TEXT REFERENCES events, UNIQUE(task,segment)
  );
`

export const substantialOwnerOutput = (text: string) => text.trim().split(/\s+/u).length > 180

export function ownerReportDirective(text: string) {
  const instruction = text.replace(/"[^"\n]*"|“[^”\n]*”|`[^`\n]*`|^>[^\n]*/gmu, ' ')
  if (/\b(?:in (?:this )?chat(?: only| instead)?|here in (?:the )?chat|(?:do not|don['’]t) (?:publish|use|make) (?:a |the )?(?:wolfpack )?page)\b/iu.test(instruction)) return 'chat'
  const intent = ownerReportIntent(instruction)
  const report = intent === 'format' || intent === 'request'
  const publicDestination = report && /\b(?:in|on|as|to) (?:a |the )?public (?:wolfpack )?page\b/iu.test(instruction)
  const publicPageRequest = publicPageCreationIntent(instruction)
  if ((publicDestination || publicPageRequest) &&
      !/\b(?:not|never|private|internal|owner.only|if|unless|provided(?: that)?|subject to|(?:once|after|when) (?:approved|approval|authorized|authorization|confirmed|confirmation)|do not|don['’]t)\b/iu.test(instruction)) return 'public'
  if (report) return 'page'
}

type Task = { id: string; thread: string; owner: string; root: string }

export function ownerReportDelivery(p: Pack, task: Task) {
  const events = p.rows(`select e.id,json_extract(e.body,'$.text') text,json_extract(e.body,'$.ownerReportAuthorized') authorized,
    json_extract(e.body,'$.ownerPageRequired') required from events e
    join app_threads h on h.id=e.thread and h.owner=? and h.peer is null
    where e.task=? and e.thread=? and e.author='owner' and e.kind='text'
      and not exists(select 1 from hidden_messages where event=e.id)
      and not exists(select 1 from groups where id=h.id)
    order by e.rowid`, task.owner, task.id, task.thread)
  if (!events.length) return
  let format: ReturnType<typeof ownerReportDirective> = events[0].required === 1 ? 'page' : undefined
  for (const event of events) if (typeof event.text === 'string') {
    const next = ownerReportDirective(event.text)
    format = next === 'public' && event.authorized !== 1 ? 'page' : next ?? format
  }
  return { source: String(events[0].id), format }
}

export function matchingPublicReportPage(p: Pack, task: Task, result: string) {
  // Public tools may have produced several artifacts. Only full content from this
  // exact task can satisfy the format, never a partial recap or a sibling result.
  for (const row of p.rows(`select token,body from pages where task=? and member=? and revoked is null order by published`,task.id,task.owner)) {
    const body = pageBody.safeParse(JSON.parse(row.body))
    if (body.success && body.data.sections.map(section => section.body).join('\n\n') === result)
      return pageLinks(row.token).url
  }
}

export function ownerPageOutcome(full: string) {
  const line = /^Outcome: ([^\n]{1,260})\n(?:\n|#)/u.exec(full)?.[1]?.trim()
  // Exact excerpt only; use a neutral link if the result lacks a short safe line.
  return line && !/[#<>`\[\]@]/u.test(line) && !/https?:/iu.test(line) && line.split(/\s+/u).length <= 45
    ? line.replace(/([^.!?])$/u,'$1.') + ' ' : ''
}

/** Use in the same guarded transaction as the outcome and task completion. */
export function saveOwnerReportPage(p: Pack, task: Task, segment: string, source: string, result: string, recoveredEvent: string | null = null) {
  if (!result.trim() || scrub(result) !== result) return
  const existing = p.rows('select id,result from owner_report_pages where task=? and segment=?',task.id,segment)[0]
  const id = existing ? String(existing.id) : randomBytes(24).toString('hex')
  if (!existing) p.run('insert into owner_report_pages values(?,?,?,?,?,?,?,?)',id,task.id,task.root,source,segment,result,Date.now(),recoveredEvent)
  const stored = readOwnerReportPage(p,id)
  if (stored?.result === result && stored.task === task.id && stored.root === task.root &&
      stored.source === source && stored.segment === segment) return id
}

export function readOwnerReportPage(p: Pack, id: string, deviceScope?: { thread: string }) {
  if (!/^[\da-f]{48}$/u.test(id)) return
  return p.rows(`select r.id,r.task,r.root,r.source,r.segment,r.result,r.created
    from owner_report_pages r join tasks t on t.id=r.task and t.root=r.root
    join events e on e.id=r.source and e.task=t.id and e.thread=t.thread and e.author='owner'
    join segments s on s.id=r.segment and s.task=t.id and s.thread=t.thread
    join active_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
    where r.id=? and not exists(select 1 from groups where id=h.id)
      and (? is null or (t.thread=? and e.kind='text' and json_extract(e.body,'$.ownerReportAuthorized')=1))
      and not exists(select 1 from expired_context where context=s.id)
      and not exists(select 1 from expired_source_tasks where task=t.id)
      and not exists(select 1 from hidden_messages where event in (e.id,r.recovered_event))
      and not exists(select 1 from events receipt join hidden_messages hidden on hidden.event=receipt.id
        where receipt.task=r.task and receipt.author=t.owner and json_extract(receipt.body,'$.ownerPage')=r.id)`, id, deviceScope?.thread ?? null, deviceScope?.thread ?? null)[0]
}


/** Recover an explicitly selected reply using its exact saved bytes, never a new model turn. */
export function captureOwnerReportReply(p: Pack, thread: string, event: string) {
  const row = p.rows(`select t.id,t.root,t.thread,t.owner,json_extract(e.body,'$.text') text,
      json_extract(e.body,'$.segment') segment,json_extract(e.body,'$.ownerPage') page
    from events e join tasks t on t.id=e.task and t.thread=e.thread and t.owner=e.author
    where e.id=? and e.thread=? and e.kind='text' and t.state='completed'
      and not exists(select 1 from hidden_messages where event=e.id)`,event,thread)[0]
  if (!row || typeof row.segment !== 'string' || typeof row.text !== 'string') return
  const task = { id:row.id,root:row.root,thread:row.thread,owner:row.owner }
  const delivery = ownerReportDelivery(p,task)
  if (!delivery || !p.rows(`select 1 from segments where id=? and task=? and thread=?`,row.segment,row.id,thread).length) return
  const existing = typeof row.page === 'string' && readOwnerReportPage(p,row.page)
  const page = existing && existing.task === row.id && existing.root === row.root && existing.segment === row.segment
    ? row.page : saveOwnerReportPage(p,task,row.segment,delivery.source,row.text,event)
  if (page) return { page, task:row.id, owner:row.owner, source:event }
}
