import { z } from 'zod'
import type { Pack } from '../store.ts'
import { scrub } from '../credential-redaction.ts'
import { visibleReply } from '../reply-samples.ts'
import { setReplyFeedback } from '../reply-feedback.ts'
import type { FeedbackFocus, ReplyVerdict } from '../reply-verdicts.ts'

const day = 86400000
const week = day * 7
function empty(at: number, packPaused: boolean) {
  return {
    at,
    packPaused,
    running: 0,
    queued: 0,
    input: 0,
    waiting: 0,
    paused: 0,
    completed: 0,
    previous: 0,
    stopped: 0,
    daily: Array<number>(7).fill(0),
    rated: 0,
    positive: 0,
    feedback: {} as Partial<Record<ReplyVerdict, number>>,
  }
}
export type WolfActivity = ReturnType<typeof empty>

// One set of queries per Pack. Like Blueprint comparisons, each window counts
// a terminal task only if its recorded events fit entirely inside that window.
export function wolfActivity(p: Pick<Pack, 'one' | 'rows'>, now: number) {
  const stats = new Map<string, WolfActivity>()
  const packPaused = !!p.one('select paused from pack').paused
  function get(id: string) {
    let s = stats.get(id)
    if (!s) {
      s = empty(now, packPaused)
      stats.set(id, s)
    }
    return s
  }
  const end = now + 1,
    start = end - week
  for (const row of p.rows(
    `select owner,state,firstAt>=? recent,cast((? - lastAt) / ? as integer) ago,count(*) total
 from (select t.owner,t.state,min(e.at) firstAt,max(e.at) lastAt
 from tasks t join events e on e.task=t.id
 where t.state in ('completed','blocked','failed','interrupted')
 group by t.id having min(e.at)>=? and max(e.at)<? and (min(e.at)>=? or max(e.at)<?))
 group by owner,state,recent,ago`,
    start,
    now,
    day,
    start - week,
    end,
    start,
    start,
  )) {
    const s = get(row.owner)
    if (row.state === 'completed') {
      if (row.recent) {
        s.completed += row.total
        s.daily[6 - row.ago] += row.total
      } else s.previous += row.total
    } else if (row.recent) s.stopped += row.total
  }
  for (const r of p.rows(`with recursive paused_branch(id) as (
     select task from task_pauses union select t.id from tasks t join paused_branch b on t.parent=b.id
   ) select t.owner,t.state,t.id in (select id from paused_branch) held,count(*) total
   from tasks t join roots r on r.id=t.root join active_threads h on h.id=t.thread
   where r.cancelled=0 and t.state in ('running','queued','awaiting_delivery','waiting_for_input','waiting_for_approval','review_pending','waiting_for_teammate','waiting_for_event')
   group by t.owner,t.state,held`)) {
    const s = get(r.owner)
    if (r.state === 'running') s.running += r.total
    else if (r.held) s.paused += r.total
    else if (['queued', 'awaiting_delivery'].includes(r.state)) s.queued += r.total
    else if (['waiting_for_input', 'waiting_for_approval', 'review_pending'].includes(r.state)) s.input += r.total
    else s.waiting += r.total
  }
  for (const r of p.rows(
    `select e.author,f.verdict,count(*) total from reply_feedback f
 join events e on e.id=f.event ${visibleReply} and e.at>=? and e.at<? group by e.author,f.verdict`,
    start,
    end,
  )) {
    const s = get(r.author)
    s.rated += r.total
    s.feedback[r.verdict as ReplyVerdict] = r.total
    if (r.verdict === 'nailed') s.positive += r.total
  }
  return get
}

// Reply text is read only when the owner opens one member's review tab.
export function wolfReplies(p: Pack, member: string, now = Date.now()) {
  return p
    .rows(
      `select e.id event,e.at,e.thread,json_extract(e.body,'$.text') answer,f.verdict,
 json_extract(f.evidence,'$.feedbackFocus') focus
 from events e left join reply_feedback f on f.event=e.id ${visibleReply}
 and e.author=? and e.at>? and e.at<=? order by e.at desc,e.rowid desc limit 5`,
      member,
      now - week,
      now,
    )
    .map((r) => {
      const text = scrub(r.answer)
      return {
        event: String(r.event),
        thread: String(r.thread),
        at: Number(r.at),
        text: text.slice(0, 6000),
        truncated: text.length > 6000,
        verdict: r.verdict as ReplyVerdict | null,
        focus: r.focus as FeedbackFocus | null,
      }
    })
}
export type WolfReply = ReturnType<typeof wolfReplies>[number]
export function rateWolfReply(p: Pack, workshop: Pack, member: string, raw: unknown) {
  const { event, thread } = z.object({ event: z.uuid(), thread: z.uuid() }).parse(raw)
  if (!p.rows('select 1 from events where id=? and thread=? and author=?', event, thread, member).length)
    throw Error('This reply is unavailable for this wolf.')
  return setReplyFeedback(p, workshop, raw)
}
