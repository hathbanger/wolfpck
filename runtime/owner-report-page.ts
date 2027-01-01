import { randomBytes } from 'node:crypto'
import type { Pack } from './store.ts'
import { scrub } from './credential-redaction.ts'
import { ownerReportIntent, publicPageCreationIntent } from './report-intent.ts'
import { pageBody, pageLinks } from './pages.ts'
import { commandCenterPack } from './command-center-id.ts'

// Owner results do not participate in public Page routes, lists or fan-out.
export const ownerReportPageSchema = `
  CREATE TABLE IF NOT EXISTS owner_report_pages (
    id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks, root TEXT NOT NULL,
    source TEXT NOT NULL REFERENCES events, segment TEXT NOT NULL REFERENCES segments,
    result TEXT NOT NULL, created INTEGER NOT NULL, recovered_event TEXT REFERENCES events, UNIQUE(task,segment)
  );
`

function reportInstruction(text: string) {
  return text.replace(/"[^"\n]*"|“[^”\n]*”|`[^`\n]*`|^>[^\n]*/gmu, ' ')
}

function reportReceipt(text: string) {
  // Only an affirmative request can steer delivery. Read the last such clause.
  for (const clause of reportInstruction(text).split(/[.!?;\n]+/u).reverse()) {
    const request = clause.trim()
      .replace(/^(?:in (?:this|the) (?:(?:slack|telegram) )?(?:thread|chat)|here|for (?:slack|telegram))\s*,?\s*/iu, '')
      .replace(/^(?:(?:please|initially|actually|instead|now|then|also),?\s+)+/iu, '')
    const delivery = /^(?:(?:can|could|will|would)\s+you\s+)?(?:send|post|reply|respond|return|give|provide)\s+(?:(?:me|here|with)\s+)*(.*)$/iu.exec(request)?.[1]
    if (/^(?:(?:only|just) (?:the |a )?(?:page )?link|link only|no summary)\b/iu.test(delivery ?? request)) return 'link'
    if (delivery && /^(?:just|only)\s+(?:(?:a|an|the)\s+)?(?:(?:one[- ]line|single[- ]line|short|brief|concise)\s+)?(?:outcome|summary|confirmation|receipt|acknowledg(?:e)?ment)\b/iu.test(delivery)) return 'summary'
  }
}

export function ownerReportReceiptOnly(text: string) {
  return reportReceipt(text) === 'summary'
}

export function ownerReportDirective(text: string) {
  const instruction = reportInstruction(text)
  const noPage = /\b(?:do not|don['’]t|never)\s+(?:publish|use|make|create|generate|save|write|deliver)\s+(?:(?:a|an|the|my)\s+)?(?:(?:authenticated|private)\s+)?(?:wolfpack\s+)?pages?\b/iu.test(instruction)
  const inlineOnly = /\b(?:in (?:this )?chat (?:only|instead)|here in (?:the )?chat only)\b/iu.test(instruction)
  if (noPage || inlineOnly) return 'chat'
  const intent = ownerReportIntent(instruction)
  const report = intent === 'format' || intent === 'request'
  const publicDestination = report && /\b(?:in|on|as|to) (?:a |the )?public (?:wolfpack )?page\b/iu.test(instruction)
  const publicPageRequest = publicPageCreationIntent(instruction)
  const explicitPage = publicPageRequest || /\b(?:in|on|as|to|into|create|make|publish|write|deliver)\s+(?:me\s+)?(?:(?:a|an|the|my)\s+)?(?:(?:authenticated|private|public)\s+)?(?:wolfpack\s+)?page\b/iu.test(instruction)
  const chatOutput = /\b(?:in (?:this )?chat(?: only| instead)?|here in (?:the )?chat)\b/iu.test(instruction)
  if (chatOutput && !(explicitPage && reportReceipt(text))) return 'chat'
  if ((publicDestination || publicPageRequest) &&
      !/\b(?:not|never|private|internal|owner.only|if|unless|provided(?: that)?|subject to|(?:once|after|when) (?:approved|approval|authorized|authorization|confirmed|confirmation)|do not|don['’]t)\b/iu.test(instruction)) return 'public'
  const inlineOutput = /\b(?:simple|quick)\s+(?:request|question|ask)\b/iu.test(instruction) ||
    /\b(?:in|into|as|with)\s+(?:(?:a|an|the|one|two|three|four|five|six|seven|eight|nine|ten|\d+|separate|distinct|individual|markdown)\s+){0,4}code\s+blocks?\b/iu.test(instruction)
  if (!explicitPage && inlineOutput) return 'chat'
  if (report) return 'page'
}

type Task = { id: string; thread: string; owner: string; root: string }

export function ownerReportDelivery(p: Pack, task: Task) {
  const events = p.rows(`select e.id,json_extract(e.body,'$.text') text,json_extract(e.body,'$.ownerReportAuthorized') authorized,
    json_extract(e.body,'$.ownerPageRequired') required,json_extract(e.body,'$.chiefConnector') connector from events e
    join app_threads h on h.id=e.thread and h.owner=? and h.peer is null
    where e.task=? and e.thread=? and e.author='owner' and e.kind='text'
      and not exists(select 1 from hidden_messages where event=e.id)
      and not exists(select 1 from groups where id=h.id)
    order by e.rowid`, task.owner, task.id, task.thread)
  if (!events.length) return
  let format: ReturnType<typeof ownerReportDirective> = events[0].required === 1 ? 'page' : undefined
  let receiptOnly = false, linkOnly = false
  for (const event of events) if (typeof event.text === 'string') {
    const next = ownerReportDirective(event.text.replace(/^\s*\/goal\s+/iu,''))
    format = next === 'public' && event.authorized !== 1 ? 'page' : next ?? format
    // A follow-up about the content does not change how to deliver it.
    const receipt = reportReceipt(event.text)
    if (next || receipt) {
      receiptOnly = format === 'page' && receipt === 'summary'
      linkOnly = receipt === 'link'
    }
  }
  return { source: String(events[0].id), format: format ?? (events[0].connector ? 'chat' as const : undefined), receiptOnly, linkOnly }
}

/** Settle the same owner-visible text on a normal turn and after a committed goal verdict. */
export function ownerReportReply(p: Pack, task: Task, segment: string, result: string, delivery: NonNullable<ReturnType<typeof ownerReportDelivery>>) {
  if (delivery.format !== 'page' && delivery.format !== 'public') return { text:scrub(result), blocked:false }
  const page = saveOwnerReportPage(p,task,segment,delivery.source,result)
  if (!page) return { text:'The full result could not be saved to an authenticated Wolfpack Page. No report was delivered.', blocked:true }
  const published = delivery.format === 'public' ? matchingPublicReportPage(p,task,result) : undefined
  const blocked = delivery.format === 'public' && !published
  const lead = blocked ? 'Full public publication could not be verified. ' : delivery.linkOnly ? '' : ownerPageOutcome(result,delivery.receiptOnly)
  const link = published ? `[Open the full report on Wolfpack Pages](${published}).`
    : `[Open the full result on your Wolfpack Page](#owner-page/${page}).`
  return { text:lead+link, page, blocked }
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

export function ownerPageOutcome(full: string, receiptOnly = false) {
  // Read old labelled reports. Only quote an unlabelled lead when the owner
  // explicitly asked for a short receipt alongside the private report.
  const lead = /^Outcome: ([^\n]+)\n(?:\n|#)/u.exec(full)?.[1] ??
    (receiptOnly ? /^([\p{L}\p{N}][^\n]*[.!?])\n\n/u.exec(full)?.[1] : undefined)
  const line = lead
    ?.replace(/\[([^\[\]\n]+)\]\([^()\s]+\)/gu, '$1').replace(/`([^`\n]*)`/gu, '$1').trim()
  if (!line) return ''
  // Quote whole leading sentences only, and stop at the first that is too long or unsafe to show in chat.
  let excerpt = ''
  for (const sentence of line.split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}#])/u)) {
    const next = excerpt ? excerpt + ' ' + sentence : sentence
    if (next.length > 260 || next.split(/\s+/u).length > 45 || /[<>`\[\]@]|#(?!\d)|https?:/iu.test(sentence)) break
    excerpt = next
  }
  return excerpt && excerpt.replace(/([^.!?])$/u,'$1.') + ' '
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
  // Chief's private connector bridge persists the pinned owner's identity on
  // the source event. Device reads can trust that provenance in Command Center.
  // Publication authorization still uses ownerReportAuthorized separately.
  // Only the owner's hand-off action writes ownerHandoff, and only Workshop has its table.
  const handoffs = Number(p.rows("select 1 from sqlite_master where type='table' and name='workshop_owner_handoffs'").length > 0)
  return p.rows(`select r.id,r.task,r.root,r.source,r.segment,r.result,r.created
    from owner_report_pages r join tasks t on t.id=r.task and t.root=r.root
    join events e on e.id=r.source and e.task=t.id and e.thread=t.thread and e.author='owner'
    join segments s on s.id=r.segment and s.task=t.id and s.thread=t.thread
    join active_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
    where r.id=? and not exists(select 1 from groups where id=h.id)
      and (? is null or (t.thread=? and e.kind='text' and (
        json_extract(e.body,'$.ownerReportAuthorized')=1 or json_extract(e.body,'$.peopleOwner')=1 or
        (?=1 and json_type(e.body,'$.chiefConnector')='text') or
        (?=1 and json_type(e.body,'$.ownerHandoff')='text'))))
      and not context_expired(s.id)
      and not expired_task(t.id)
      and not exists(select 1 from hidden_messages where event in (e.id,r.recovered_event))
      and not exists(select 1 from events receipt join hidden_messages hidden on hidden.event=receipt.id
        where receipt.task=r.task and receipt.author=t.owner and json_extract(receipt.body,'$.ownerPage')=r.id)`, id, deviceScope?.thread ?? null, deviceScope?.thread ?? null, Number(p.id===commandCenterPack), handoffs)[0]
}

export function ownerPageCopyIntent(text: string) {
  const directive = ownerReportDirective(text)
  if (directive === 'page' || directive === 'public') return
  const request = text.trim()
  const copy = /^(?:(?:please|also|actually|now|just)[,\s]+)*(?:(?:can|could|will|would)\s+you\s+)?(?:(?:please|just)\s+)*(?:put|paste|return|repeat|copy|show|give)\s+(?:me\s+)?(?:this|that|it|(?:the|your|my)\s+(?:(?:full|complete|exact|saved|preceding|original|two)\s+){0,5}(?:report|result|answer|output|code blocks?))\b/iu.exec(request)
  if (!copy) return
  const plainCopy = /^\s*(?:(?:here(?: in (?:this |the )?chat)?|in (?:this |the )?chat)(?: only)?\s*)?(?:please\s*)?[.!?]*$/iu.test(request.slice(copy[0].length))
  const exactCopy = (directive === 'chat' || /\bhere\b/iu.test(request)) && /\b(?:exact|verbatim|unchanged)\b/iu.test(request) &&
    !/\b(?:but|except|summarize|summarise|shorten|shorter|rewrite|translate|redact|compare|explain|change|edit|adjust|update|correct|extract)\b/iu.test(request)
  return plainCopy || exactCopy
}

/** An authenticated owner can copy an already delivered Page back into its own chat. */
export function replaySelectedOwnerPage(p: Pack, thread: string, event: string, key: string, text: string) {
  if (!ownerPageCopyIntent(text)) return
  const row = p.rows(`select e.task,e.author,json_extract(e.body,'$.ownerPage') page from events e
    join tasks t on t.id=e.task and t.thread=e.thread and t.owner=e.author
    where e.id=? and e.thread=? and e.kind='text' and t.state='completed'
      and not exists(select 1 from hidden_messages where event=e.id)`,event,thread)[0]
  if (typeof row?.page !== 'string') return
  const saved = readOwnerReportPage(p,row.page,{thread})
  if (!saved || saved.task !== row.task) return
  const id = p.event(thread,row.task,'owner','text',{text,requestKey:key,selectedResult:event},key)
  p.event(thread,row.task,row.author,'text',{text:saved.result,selectedResult:event,defaultView:'full'})
  return {id,task:row.task}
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
