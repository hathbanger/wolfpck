import { z } from 'zod'
import type { Pack } from '../store.ts'

export const feedbackKind = z.enum(['preference', 'product', 'skill', 'evaluation', 'outcome'])
export type CaseKind = Exclude<z.infer<typeof feedbackKind>, 'preference'>

// Eligibility for a private draft, never proof that a defect or a fix exists.
// The fallback also covers old reviews produced before Sage returned a kind.
export function describesInteraction(text: string) {
  return (
    /\b(?:when|if|after|on)\b[^.!?\n]{0,80}\b(?:taps?|clicks?|opens?|launches?|swipes?|presses?|selects?)\b/i.test(
      text,
    ) &&
    /\b(?:app|screen|view|panel|window|tab|sidebar|menu|button|dialog|notification|keyboard|toolbar)\b/i.test(text) &&
    /\b(?:show|hide|display|open|bring|load|navigate|scroll|prevent|flash|flashing|instead|should)\b/i.test(text)
  )
}

// Keep the original version IDs so source removal, corrections and undo still
// retire the exact evidence. The side table distinguishes cases from preferences.
export function installSageCases(w: Pack) {
  const installed = w.rows("select 1 from sqlite_master where name='workshop_feedback_cases'").length
  w.tx(() => {
    w.db.exec(`
      create table if not exists workshop_feedback_cases(
        version text primary key references workshop_memory_versions,
        kind text not null check(kind in ('product','skill','evaluation','outcome')),
        test text not null, created integer not null, legacy integer not null default 0);
      create table if not exists workshop_feedback_steps(
        version text not null references workshop_feedback_cases,
        sequence integer not null, action text not null, evidence text not null, at integer not null,
        evidence_key text unique, target text, proof text unique, primary key(version,sequence));
      create view if not exists workshop_feedback_history as
        select v.rowid as seq,v.id,v.task,v.pack,v.member,v.source,v.guidance,v.dismissed,
          substr(v.topic,instr(v.topic,':')+1) as topic,
          case when c.legacy then 'case:'||v.topic else v.topic end as track,
          c.kind,c.test,c.created,c.legacy
        from workshop_memory_versions v left join workshop_feedback_cases c on c.version=v.id;
      create view if not exists workshop_feedback_current as
        select v.* from workshop_feedback_history v
        where v.dismissed=0 and not exists(select 1 from workshop_feedback_history n
          where n.pack=v.pack and n.member=v.member and n.track=v.track and n.seq>v.seq and n.dismissed=0)
        and not exists(select 1 from workshop_feedback_steps s where s.version=v.id and s.action='dismissed');
    `)
    if (installed) return
    // Do not change any original guidance, receipts or owner-reviewed preferences.
    for (const v of w.rows(`select v.id,v.guidance,e.at from workshop_memory_versions v
      join workshop_memory_news n on n.task=v.task join events e on e.id=n.event
      where v.dismissed=0 and not exists(select 1 from workshop_memory_feedback f where f.version=v.id)`)) {
      if (describesInteraction(v.guidance))
        w.run("insert into workshop_feedback_cases values(?,'product',?,?,1)", v.id, v.guidance, v.at)
    }
  })
}

const common = new Set(
  'a an the and or to in for from of with on by is are i we me my your this that it you please can could would should check show give use include future request requests when if after before without someone always never what how do did does fix make'.split(
    ' ',
  ),
)
const families = [
  ['notification', 'notifications', 'push', 'alert', 'alerts'],
  ['tap', 'taps', 'tapped', 'tapping', 'click', 'clicks', 'clicking', 'clicked', 'press', 'pressed', 'presses'],
  ['swipe', 'swipes', 'swiped', 'swiping'],
  ['select', 'selects', 'selected', 'selecting'],
  ['ios', 'iphone', 'ipad'],
  ['previous', 'last', 'old', 'prior'],
  ['chat', 'conversation', 'thread'],
  ['open', 'opens', 'opened', 'opening', 'launch', 'launched', 'launches'],
  ['load', 'loading', 'loads'],
  ['message', 'messages', 'reply', 'replies'],
  ['report', 'reports'],
  ['navigate', 'navigation', 'navigating'],
  ['flash', 'flashes', 'flashing', 'flashed'],
]
const stems = new Map(families.flatMap((words) => words.map((word) => [word, words[0]] as const)))
const broad = new Set(
  'ios android mac desktop mobile app screen view button message report chat build previous open load tap'.split(' '),
)
function terms(text: string) {
  return new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => !common.has(t)).map((t) => stems.get(t) ?? t),
  )
}

export function guidanceMatcher(context: string) {
  const words = terms(context)
  return (topic: string, detail: string, incident: boolean) => {
    const subject = terms(topic)
    const description = terms(detail)
    let score = 0,
      matches = 0,
      specific = 0,
      topical = 0
    for (const word of words) {
      const inTitle = subject.has(word)
      if (!inTitle && !description.has(word)) continue
      matches++
      if (!broad.has(word)) specific++
      if (inTitle) topical++
      score += inTitle ? 3 : 1
    }
    // A platform name or a generic verb alone should not pull in a UI incident.
    if (incident && describesInteraction(detail)) {
      // A reported interaction needs an action or symptom as well as a target.
      const actions = ['tap', 'open', 'navigate', 'load', 'flash', 'swipe', 'select']
      if (!actions.some((a) => words.has(a) && (subject.has(a) || description.has(a)))) return 0
    }
    if (incident) return specific && matches >= 2 && (topical || specific >= 2) ? score : 0
    return (topical && (specific || subject.size === 1 || matches >= 2)) || (specific && matches >= 2) ? score : 0
  }
}
