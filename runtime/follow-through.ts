import { inaccessibleWatch, liveWatch, watchState } from './orchestration-receipts.ts'
import type { Pack } from './store.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'

const future =
  /\b(?:i(?:'|’)ll|i will|we(?:'|’)ll|i(?:'|’)m going to)\s+(?:then\s+|also\s+)?(?:check|report|follow up|circle back|let you know|ping you|update you|send|merge|verify|confirm|keep an eye|monitor|watch|look again|re-?run|retry|post)\b[^.!?\n]{0,160}?\b(?:once|when|after|as soon as|tomorrow|tonight|later|shortly|in (?:\d+|a few|an?) (?:min(?:ute)?s?|hours?)|at \d{1,2}(?::\d{2})?|by \d)/i
const conditional =
  /\b(?:once|when|after|as soon as)\b[^.!?\n]{0,160}?\b(?:i(?:'|’)ll|i will|we(?:'|’)ll)\s+(?:then\s+|also\s+)?(?:check|report|merge|verify|confirm|send|post|close|ship|deploy|let you know|update you|ping you)\b/i
const open = /\b(?:i(?:'|’)ll|i will)\s+(?:report back|follow up|circle back|let you know|keep you posted|check back|get back to you)\b/i

// A host warning must never change the answer or the bytes used to match a published report.
export function checkFollowUp(p: Pack, task: {id:string; thread:string; owner:string}, text: string, request: string) {
  if (promisesFollowUp(text) && unbackedPromise(text,followThrough(p,task),request))
    p.event(task.thread,task.id,'system','text',{text:'This follow-up needs a schedule or an assignment.'})
}

export function promisesFollowUp(text: string) {
  return future.test(text) || conditional.test(text) || open.test(text)
}

type Merge = { number: number; url: string }
type FollowThrough = {
  merges: Merge[]
  routines: { everyMinutes: number; instruction: string }[]
  assignments: string[]
}
function pullTargets(text: string) {
  const urls = Array.from(text.matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/gi),
    match => githubItemLink(match[0])).filter(item => item?.kind === 'PR')
  if (urls.length) return urls.map(item => ({number:item!.number,repo:item!.repo}))
  return [...new Set(Array.from(text.matchAll(/#(\d+)\b/g), match => Number(match[1])))]
    .map(number => ({number,repo:undefined}))
}

export function unbackedPromise(text: string, evidence: FollowThrough, request = '') {
  return text.split(/(?<=[!?]|\.)\s+|\n+/).some(sentence => {
    if (!promisesFollowUp(sentence)) return false
    if (/\bmerge\b/i.test(sentence)) {
      const explicit = pullTargets(sentence)
      const targets = explicit.length ? explicit : pullTargets(request)
      if (!targets.length) return evidence.merges.length !== 1
      return !targets.every(target => evidence.merges.some(merge => merge.number === target.number &&
        (!target.repo || githubItemLink(merge.url)?.repo === target.repo)))
    }
    const targets = pullTargets(sentence)
    const matches = (routine: FollowThrough['routines'][number]) => targets.every(target =>
      pullTargets(routine.instruction).some(item => item.number === target.number && (!target.repo || item.repo === target.repo)))
    const minutes = /\bin (\d+)\s*(minutes?|mins?|hours?)\b/i.exec(sentence)
    if (minutes) {
      const interval = Number(minutes[1]) * (/^hour/i.test(minutes[2]) ? 60 : 1)
      return !evidence.routines.some(routine => routine.everyMinutes === interval && matches(routine))
    }
    if (/\b(?:when|after|as soon as) (?:[\w'’-]+ ){0,3}(?:finishes|replies|is done|returns)\b/i.test(sentence))
      return !evidence.assignments.some(name => new RegExp('(?:^|\\W)' + name.replace(/[.*+?^$${}()|[\]\\]/g, '\\$&') + '(?:$|\\W)', 'i').test(sentence)) &&
        !(evidence.assignments.length === 1 && /\b(?:the (?:agent|teammate|specialist)|they)\b/i.test(sentence))
    return !evidence.routines.some(matches)
  })
}

export function followThrough(p: Pack, task: {id:string; thread:string; owner:string}): FollowThrough {
  return {
    merges: p.rows(`select w.number,w.url from watch_merge m join github_watches w on w.id=m.watch
      join watch_events receipt on receipt.watch=w.id
      join events e on e.id=substr(receipt.stamp,13) and e.thread=w.thread
      ${liveWatch}
      where w.thread=? and w.member=? and w.status='watching' and ${watchState}='OPEN'
      and receipt.stamp like 'owner-merge:%' and e.author='owner' and e.kind='text'
      and not exists(select 1 from hidden_messages where event=e.id)
      and not context_expired(e.task)
      and not (${inaccessibleWatch})
      group by w.id`,task.thread,task.owner) as Merge[],
    routines: p.rows(`select every_minutes everyMinutes,instruction from chat_routines
      where request_task=? and stopped=0 and next_at is not null`,task.id) as FollowThrough['routines'],
    assignments: p.rows(`select a.name from background_assignments b join consultations c on c.child=b.child
      join tasks t on t.id=b.child join active_agents a on a.id=t.owner
      where b.lead=? and c.unavailable is null and t.state not in ('blocked','cancelled','interrupted')`,task.id)
      .map(r=>String(r.name)),
  }
}
