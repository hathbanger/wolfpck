import type { Pack } from './store.ts'
import { pageBody, pageLinks, publishPage } from './pages.ts'
import { sealPreviewRequest, wolfpageDirective, type WolfpageKind as Kind } from './report-intent.ts'
import { telegramTaskScope } from './telegram-owner.ts'
import { scrub } from './credential-redaction.ts'

export const wolfpageName = { plan: 'Wolfplan', poll: 'Wolfpoll', release: 'WolfRelease' } as const
type Source = { id: string; thread: string; owner: string; root: string }

function creationRequest(p: Pack, task: Source) {
  const telegram = telegramTaskScope(p,task.root)
  if (telegram && (telegram.level || telegram.member !== task.owner)) return
  const rows = p.rows(`select json_extract(e.body,'$.text') text from events e
    join tasks t on t.id=e.task and t.thread=e.thread and t.parent is null and t.owner=?
    join active_threads h on h.id=e.thread and h.peer is null and h.owner=t.owner
    where e.task=? and e.thread=? and e.kind='text' and e.author='owner'
      and not exists(select 1 from groups where id=h.id)
      and not exists(select 1 from hidden_messages where event=e.id)
      and ((json_extract(e.body,'$.ownerReportAuthorized')=1 and exists(select 1 from app_threads where id=h.id))
        or (?=1 and exists(select 1 from telegram_owner_chats where thread=h.id)))
    order by e.rowid`,task.owner,task.id,task.thread,Number(!!telegram))
  let request: ReturnType<typeof wolfpageDirective>
  for (const {text} of rows) if (typeof text === 'string') {
    if (/\b(?:chat only|don['’]t (?:publish|create|make|save)|do not (?:publish|create|make|save)|cancel)\b/iu.test(text)) {
      request=undefined
      continue
    }
    const next=wolfpageDirective(text)
    if (next) {
      if (request?.kind===next.kind && request.confidential) next.confidential=true
      request=next
    } else if (request && sealPreviewRequest(text)) request.confidential=true
  }
  return request
}

export function requestedWolfpage(p: Pack, task: Source) {
  return creationRequest(p,task)?.kind
}

export function wolfpagePrompt(kind: Kind) {
  return '\nThe owner requested a private '+wolfpageName[kind]+'. The host creates it automatically from your final Markdown and returns the sign-in link. Do not call pages.publish or send links. ' +
    (kind === 'release' ? 'Start with # Title and a plain summary of 20–800 characters. Use ## Status with one plain line (planned, rolling out, live, rolled back, or unconfirmed). Use unconfirmed without deployment evidence. A merge alone does not establish a live rollout. Add ## Version with one plain version or revision if known. Include ## What changed and ## Verification, then optional ## Next steps, each with short single-line bullets. Separate observed results from pending checks. If untested, say so. Put additional context or links under separate headings.'
      : kind === 'plan' ? 'Start with # Title then a short objective paragraph. Include ## Steps and ## Decisions with one short bullet per item. Include acceptance checks, evidence and limits as needed.'
      : 'Start with # followed by the exact question, then ## Choices with 2 to 10 distinct short bullet points, one per line. Put any context in a separate ## Background section.')
}

const items = (body: string) => body.split('\n').flatMap(line => {
  const value = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/u.exec(line)?.[1]?.trim()
  return value ? [value] : []
})

// Keep every paragraph, even when a model adds extra sections. Only validated
// choices become ballots. A clarification is never converted into a fake poll.
export function typedPage(kind: Kind, markdown: string) {
  const text = markdown.trim()
  const heading = /^#\s+(.+)$/mu.exec(text)
  const title = heading?.[1]?.trim()
  if (!title || heading?.index !== 0 || scrub(text) !== text) return
  const [intro,...blocks] = text.slice(heading[0].length).trim().split(/^##\s+/mu)
  const chunks = blocks.map(block => {
    const [label,...lines] = block.split('\n')
    return {heading:label.trim(),body:lines.join('\n').trim()}
  })
  const find = (label: RegExp) => chunks.find(c => label.test(c.heading))
  if (kind === 'release') {
    const status = find(/^status$/iu)
    const version = find(/^version$/iu)
    const changes = find(/^what changed$/iu)
    const verification = find(/^verification$/iu)
    const next = find(/^next steps$/iu)
    const fields = [status,version,changes,verification,next]
    const sections = chunks.filter(c => !fields.includes(c))
    // Reject ambiguous metadata and partial lists instead of losing caveats.
    if (sections.some(c => fields.some(field => field?.heading.toLowerCase() === c.heading.toLowerCase()))) return
    // Retain checkbox states in evidence, including unchecked manual tests.
    const list = (chunk: typeof changes) => chunk?.body.split('\n').filter(line => line.trim())
      .map(line => /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/u.exec(line)?.[1] ?? '')
    const result = pageBody.safeParse({title,summary:intro.trim(),sections,release:{
      status:status?.body.toLowerCase() ?? 'unconfirmed',version:version?.body,
      changes:list(changes),verification:list(verification),next:list(next),
    }})
    return result.success ? result.data : undefined
  }
  const steps = find(/^(?:implementation |proposed |next )?steps$/iu)
  const decisions = find(/^(?:open )?decisions(?: needed)?$/iu)
  const choices = find(/^(?:choices|options)$/iu)
  const picked = kind==='poll' ? [choices] : [steps,decisions]
  const sections = chunks.filter(c => !picked.includes(c) || c.body.split('\n').some(line=>line.trim() && !items(line).length))
  const summary = intro.trim()
  if (summary.length && (summary.length<20 || summary.length>800)) sections.unshift({heading:'Overview',body:summary})
  if (!sections.length) sections.push(kind==='poll'
    ? {heading:'How to vote',body:'Choose one answer. You can change your vote until the owner closes the poll.'}
    : {heading:'Review',body:'Discuss the proposed steps with the lead before starting work.'})
  const result = pageBody.safeParse({title,
    summary:summary.length>=20 && summary.length<=800 ? summary : kind==='poll' ?
      'Choose one option. You can change your vote until the poll closes.' : 'Review the proposed steps and discuss open questions with the lead.',
    sections, ...(kind==='poll' ? {poll:{question:title,choices:items(choices?.body ?? '')}} :
      {plan:{steps:items(steps?.body ?? ''),decisions:items(decisions?.body ?? '')}})})
  return result.success ? result.data : undefined
}

// Only a modifier on the creation request itself may change the default.
// A plan about preview settings must not opt in to an open preview.
export function requestedConfidentiality(text:string) {
  return wolfpageDirective(text)?.confidential
}

export function saveWolfpage(p: Pack, task: Source, kind: Kind, markdown: string) {
  const existing = p.rows(`select token,revoked from pages where task=? and member=? and json_type(body,?)='object' order by rowid desc limit 1`,
    task.id,task.owner,'$.'+kind)[0]
  if (existing) return existing.revoked === null ? pageLinks(existing.token) : undefined
  const body = typedPage(kind,markdown)
  if (!body) return
  const request=creationRequest(p,task)
  if (request?.kind!==kind) return
  body.confidential=request.confidential
  return publishPage(p,task.owner,task.id,body,{mode:'signed-in',allow:[]})
}
