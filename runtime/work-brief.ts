import { createHash } from 'node:crypto'
import { z } from 'zod'
import { publishNativeLiveMessage } from './live-messages.ts'
import type { LiveMessageBody } from './live-messages.ts'
import type { Pack } from './store.ts'
import { KitError, scrub, type Principal } from './toolkit/contracts.ts'
import { externalEvidenceUrl } from './toolkit/evidence-url.ts'

const line = (limit:number) => z.string().trim().min(1).max(limit).regex(/^[^\x00-\x1f\x7f]+$/u)
export const workBriefInput = z.strictObject({
  stream:z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/),
  title:line(120),
  changes:z.array(z.strictObject({
    key:z.string().regex(/^[a-z0-9][a-z0-9-]{0,43}$/),
    change:line(140).describe('Under 140 characters.'),
    impact:line(220).describe('Under 220 characters.'), owner:line(80).optional(),
    evidence:z.string().refine(externalEvidenceUrl,{params:{expects:'a GitHub, Sentry or other supported evidence link. Without one, omit evidence and put the source in impact'}}).optional()
      .describe('GitHub, Sentry or other supported link only. Otherwise omit; name the source in impact.'),
  })).max(8),
  decision:z.strictObject({question:line(240),owner:line(80).optional()}).optional(),
})
type Brief = z.infer<typeof workBriefInput>

export const workBriefMigration = `
CREATE TABLE IF NOT EXISTS work_brief_runs (
  task TEXT PRIMARY KEY REFERENCES tasks,
  card TEXT REFERENCES live_messages,
  changed INTEGER NOT NULL,
  slack TEXT NOT NULL,
  codex TEXT NOT NULL
);
PRAGMA user_version=81;`

const digest = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const workBriefSource = (pack:string, member:string, thread:string, stream:string) => 'work-brief/'+digest([pack,member,thread,stream])
const escape = (text:string) => text.replace(/[\\`*_{}\[\]()#+.!|>~\-]/g,'\\$&')

export function briefRenderings(brief:Brief, author:string) {
  const {title,changes,decision} = brief
  const slack = [
    '## '+escape(title),
    ...changes.map(item=>'- **'+escape(item.change)+'** · '+escape(item.impact)+
      (item.owner ? ' · '+escape(item.owner) : '')+(item.evidence ? ' · [Evidence]('+item.evidence+')' : '')),
    ...(decision ? ['', '**Decision needed** · '+escape(decision.question)+(decision.owner ? ' · '+escape(decision.owner) : '')] : []),
  ].join('\n')
  const codex = [
    '[Wolfpack report from '+author+']',title,
    ...changes.map(item=>'- '+item.change+' · '+item.impact+(item.owner ? ' · '+item.owner : '')+
      (item.evidence ? ' · '+item.evidence : '')),
    ...(decision ? ['Decision needed · '+decision.question+(decision.owner ? ' · '+decision.owner : '')] : []),
  ].join('\n')
  const body:LiveMessageBody = {
    title,status:decision ? 'needs_input' : 'succeeded',
    ...(decision && {summary:'Decision needed · '+decision.question+(decision.owner ? ' · '+decision.owner : '')}),
    blocks:changes.map(item=>({key:'c-'+item.key,kind:'section',label:item.change,blocks:[
      {key:'i-'+item.key,kind:'text',text:item.impact+(item.owner ? ' · '+item.owner : '')},
    ]})),
    actions:changes.flatMap((item,i)=>item.evidence ? [{kind:'open_evidence',id:'source-'+i,label:'Evidence for '+item.change.slice(0,55),url:item.evidence}] : []),
  }
  return {body,slack,codex}
}

export function workBrief(p:Pack,c:Principal,raw:unknown) {
  c.guard()
  const input = workBriefInput.parse(raw)
  if (scrub(JSON.stringify(input))!==JSON.stringify(input))
    throw new KitError('denied','Remove credential material from the brief.')
  if (new Set(input.changes.map(item=>item.key)).size!==input.changes.length)
    throw new KitError('failed','Use a distinct key for each change.')
  const brief = {...input,changes:[...input.changes].sort((a,b)=>a.key.localeCompare(b.key))}
  const task = p.one('select task from segments where id=? and thread=?',c.run,c.session).task
  const author = p.one('select name from active_agents where id=?',c.member).name
  const source = workBriefSource(p.id,c.member,c.session,brief.stream)
  const {body,slack,codex} = briefRenderings(brief,author)
  return p.tx(()=>{
    const recorded = submittedWorkBrief(p,task)
    if (recorded) return {changed:!!recorded.changed,card:recorded.card,codexText:recorded.codex}
    const prior = p.rows('select id,body from live_messages where source=?',source)[0]
    const changed = !!(brief.changes.length || brief.decision) && JSON.stringify(body)!==prior?.body
    const card = changed ? publishNativeLiveMessage(p,source,c.session,c.member,'Brief',body).id : prior?.id ?? null
    const quiet = 'No material changes since the last brief.'
    p.run('insert into work_brief_runs values(?,?,?,?,?)',task,card,Number(changed),changed?slack:quiet,changed?codex:quiet)
    return {changed,card,codexText:changed?codex:quiet}
  })
}

export function submittedWorkBrief(p:Pack, task:string) {
  return p.rows('select * from work_brief_runs where task=?',task)[0]
}
