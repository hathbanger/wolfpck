import { ownerCommandText } from './consultation.ts'
import type { Pack } from './store.ts'

// A strong positive signal for foreground routing, not permission to publish.
// Ambiguous requests remain with normal conversation/steering classification.
export type ReportIntent = 'request' | 'format' | 'preference'

export function publicPageCreationIntent(text: string) {
  return /^(?:(?:please|also|now|hey|yo)[,\s]+)*(?:(?:can|could|will|would)\s+you\s+)?(?:please\s+)?(?:publish|create|make|write)\s+(?:me\s+)?(?:a |the )?public (?:wolfpack )?page\b/iu.test(text.trim())
}
export function wolfpageRequest(raw: string) {
  return wolfpageDirective(raw)?.kind
}

export type WolfpageKind = 'plan' | 'poll' | 'release'

export function wolfpageDirective(raw:string) {
  const text = raw.replace(/"[^"\n]*"|“[^”\n]*”|`[^`\n]*`|^>[^\n]*/gmu, ' ')
  // A standalone deployment veto leaves the Page request intact. This only
  // classifies the output format. The full instruction still reaches the wolf.
  if (/\b(?:(?:don['’]t|do not|never)(?!\s+deploy(?:[ \t]+(?:anything|it|yet))?[ \t]*(?:[.!?;\n]|$))|instead of|no need|chat only|if approved)\b/iu.test(text)) return
  // An introductory mention ("Wolfpoll is the format.") must not hide a
  // later creation instruction. Prefer an explicit verb over shorthand.
  const requests = /(?:^|[.!?\n]\s*)(?:(?:hey|please|now|also|omg|ok|let['’]?s|can you|could you|will you|would you)[,\s]+)*(?:((?:can|could) i get|i want(?=\s+an?\s)|make|write|give|send|create|deliver|prepare|draft|build|return|come back with|put (?:this|it) (?:in|on|into))\s+(?:me\s+)?)?((?:(?:an?|the|my|private|new|owner[- ]only|confidential|non[- ]?confidential)\s+)*)wolf(?:page\s+)?(plan|poll|release)\b/giu
  const matches = [...text.trim().matchAll(requests)]
  const selected = matches.find(m=>m[1]) ?? matches.find(m=>!m[2] || /^confidential\s+$/iu.test(m[2]))
  if (!selected) return
  const kind=selected[3].toLowerCase() as WolfpageKind
  const modifiers=matches.filter(m=>m[3].toLowerCase()===kind)
    .flatMap(m=>m[2].toLowerCase().match(/\b(?:owner[- ]only|(?:non[- ]?)?confidential)\b/g) ?? [])
  // Conflicting instructions err on the side of secrecy. Only an explicit
  // creation verb can opt a private template into a standard preview.
  const sealed=modifiers.some(m=>m==='confidential' || m.startsWith('owner')) || sealPreviewRequest(text)
  const standard=selected[1] && /\bnon[- ]?confidential\b/iu.test(selected[2])
  return {kind,confidential:sealed ? true : standard ? false : undefined}
}

export function sealPreviewRequest(text:string) {
  return /\b(?:make|keep)\s+(?:it|the preview|this)\s+confidential\b/iu.test(text)
}

export function ownerReportIntent(raw: string): ReportIntent | undefined {
  const text = ownerCommandText(raw.replace(/^(?:hey|hi|brother|fam)[!,:.\s]+/iu, ''))
    .replace(/"[^"\n]*"|“[^”\n]*”|`[^`\n]*`|^>[^\n]*/gmu, ' ')
    .trim()
  if (wolfpageRequest(text)) return 'request'
  if (!text || /^(?:(?:please|actually)[,\s]+)*(?:do not|don['’]t|never)\b/iu.test(text)) return
  if (publicPageCreationIntent(text)) return 'request'
  const page = /\b(?:wolfpack\s+pages?|(?:in|as|on|to|with)\s+(?:(?:a|the)\s+)?(?:private\s+|public\s+)?page)\b/iu
  const deliverable = /\b(?:reports?|long (?:outputs?|replies|answers)|write[- ]?ups?|(?:status|project|detailed) breakdowns?)\b/iu
  if (page.test(text) && deliverable.test(text) &&
      (/^(?:(?:please|you\s+should)\s+)*(?:always|from now on|going forward|by default)\b/iu.test(text) ||
       /^(?:if|when|whenever)\b[^,\n]{1,140}\b(?:ask|asks|request|requests|need|needs)\b/iu.test(text) ||
       /^(?:reports?|reports? and long outputs)\s*:/iu.test(text))) return 'preference'
  if (page.test(text) && /^(?:(?:please|also|actually|be sure to)[,\s]+)*(?:(?:can|could|will|would)\s+you\s+)?(?:put|deliver|publish|write|do|make|move|send)\s+(?:this|that|it|(?:the|your|my)\s+(?:full\s+)?(?:report|write[- ]?up|findings|results?))\b/iu.test(text)) return 'format'
  const request = text.replace(/^(?:for|based on|using|given)\s+[^,.!?\n]{1,160},\s*/iu, '')
  if (/^(?:(?:please|also|now)[,\s]+)*(?:(?:can|could|will|would)\s+you\s+)?(?:please\s+)?(?:(?:give|send|show)\s+me|(?:write|prepare|make|create|produce|draft|compile|generate|deliver|publish)(?:\s+me)?)\s+(?:(?:a|an|the|my)\s+)?(?:(?:full|detailed|weekly|daily|annual|monthly|quick|brief|short|concise|status|incident|progress)\s+){0,3}(?:report|write[- ]?up|(?:detailed|project|status)\s+breakdown)\b/iu.test(request)) return 'request'
}

const deliveryKey = 'owner-report-delivery'
export function saveOwnerReportPreference(p: Pack, thread: string, task: string, requestKey: string) {
  // Called only by authenticated personal ingress, after the source is accepted.
  const source = p.rows(`select e.id from events e join app_threads h on h.id=e.thread
    where json_extract(e.body,'$.requestKey')=? and e.task=? and e.thread=? and e.author='owner' and e.kind='text' and h.peer is null
    and coalesce(json_extract(e.body,'$.lane'),'')<>'operator'`,requestKey,task,thread)[0]
  if (!source) return
  p.run('insert into owner_inputs values(?,?) on conflict(key) do update set value=excluded.value',
    deliveryKey,JSON.stringify({ format:'page',source:source.id }))
}

export function ownerReportPreference(p: Pack): { format:'page'; source:string } | undefined {
  const saved = p.rows('select value from owner_inputs where key=?',deliveryKey)[0]
  return saved && JSON.parse(saved.value)
}
