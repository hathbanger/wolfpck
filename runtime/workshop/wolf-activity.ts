import { shownState } from '../answerable.ts'
import { z } from 'zod'
import { digest, type Pack } from '../store.ts'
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
   ) select t.owner,${shownState()} state,t.id in (select id from paused_branch) held,count(*) total
   from tasks t join roots r on r.id=t.root join active_threads h on h.id=t.thread
   where r.cancelled=0 and t.state in ('running','queued','awaiting_delivery','waiting_for_input','waiting_for_approval','review_pending','waiting_for_teammate','waiting_for_event')
   group by 1,2,3`)) {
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

// Operator assignments, commands and scheduled ticks can all share this
// thread. The author alone does not establish a personal request.
const directAsk = `o.author='owner' and o.kind='text' and json_extract(o.body,'$.peopleOwner')=1
 and json_type(o.body,'$.text')='text' and length(trim(json_extract(o.body,'$.text')))>0
 and coalesce(json_extract(o.body,'$.lane'),json_extract(o.body,'$.operator'),
   json_extract(o.body,'$.wateringHole'),json_extract(o.body,'$.routineId')) is null
 and not exists(select 1 from chat_routine_ticks where task=o.task)
 and not exists(select 1 from tasks t join durable_goals g on g.root=t.root where t.id=o.task)
 and not exists(select 1 from hidden_messages where event=o.id)
 and not context_expired(o.task) and not context_expired(json_extract(o.body,'$.segment'))`
const directThreads = 'select id from app_threads where peer is null and id not in (select id from groups)'

export function recentDMs(p: Pack, member: string) {
  return p
    .rows(
      `select o.id, o.at,o.thread,json_extract(o.body,'$.text') question
 from events o join active_threads h on h.id=o.thread
 where h.owner=? and h.id in (${directThreads}) and ${directAsk}
 order by o.rowid desc limit 10`,
      member,
    )
    .map((row) => {
      const text = scrub(row.question)
      return {
        id: String(row.id),
        at: Number(row.at),
        version: digest(JSON.stringify([row.thread, row.id, text])),
        thread: String(row.thread),
        question: text.slice(0, 4000),
        shortened: text.length > 4000,
      }
    })
}

// Resolve the request first, even if hidden, so we never fall back to an
// older ask. A fast answer points to its turn. A worker replies on the task.
export function wolfReplies(p: Pack, member: string, now = Date.now()) {
  return p
    .rows(
      `with ranked as (
 select e.id event, o.id request,o.rowid ordinal,
 row_number() over(partition by o.id order by e.rowid desc) n
 from events e
 join events o on o.id=coalesce(json_extract(e.body,'$.conversationTurn'),(
   select q.id from events q where q.task=e.task and q.thread=e.thread and q.author='owner'
   and q.kind='text' and q.rowid<e.rowid order by q.rowid desc limit 1))
 where e.author=? and e.kind='text' and e.at>? and e.at<=?
 and o.thread=e.thread and o.rowid<e.rowid and ${directAsk})
 select e.id event,e.at,e.thread,json_extract(e.body,'$.text') answer,f.verdict,
 json_extract(f.evidence,'$.feedbackFocus') focus,
 r.request,json_extract(o.body,'$.text') question
 from ranked r join events e on e.id=r.event join events o on o.id=r.request
 left join reply_feedback f on f.event=e.id ${visibleReply}
 and r.n=1 and h.owner=e.author and h.id in (${directThreads})
 and coalesce(json_extract(e.body,'$.lane'),json_extract(e.body,'$.operator'),
              json_extract(e.body,'$.wateringHole'),json_extract(e.body,'$.routineId'),json_extract(e.body,'$.acknowledgment'),
              json_extract(e.body,'$.consultationOpening'),json_extract(e.body,'$.pair')) is null
 and not exists(select 1 from chat_routine_ticks where task=e.task)
 and (e.task is null or exists(select 1 from tasks t where t.id=e.task and t.owner=e.author and t.thread=e.thread
      and t.state in ('completed','failed','blocked','interrupted','cancelled')))
 order by e.at desc,r.ordinal desc limit 5`,
      member,
      now - week,
      now,
    )
    .map((r) => {
      const text = scrub(r.answer)
      const question = scrub(r.question)
      return {
        event: String(r.event),
        request: String(r.request),
        question: question.slice(0, 4000),
        shortened: question.length > 4000,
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
  if (!wolfReplies(p, member).some((row) => row.event === event && row.thread === thread))
    throw Error('This reply is unavailable for this wolf.')
  return setReplyFeedback(p, workshop, raw)
}
