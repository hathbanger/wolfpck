import { visibleReply } from './reply-samples.ts'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { normalizeUsage } from './model-usage.ts'
import { buildInfo } from './version.ts'
import { feedbackFocuses, replyVerdicts } from './reply-verdicts.ts'

const verdict = z.enum(replyVerdicts).nullable()
const focus = z.enum(feedbackFocuses).nullable()
const input = z.object({
  thread: z.uuid(),
  event: z.uuid(),
  verdict,
  expected: verdict,
  focus: focus.optional(),
  expectedFocus: focus.optional(),
})
const focusColumn = "json_extract(f.evidence,'$.feedbackFocus') focus"

// Only rate visible replies from Pack members. Never accept a client-supplied
// task, author, build, model, usage, prompt or verdict timestamp as evidence.
const target = visibleReply + ' and e.thread=?'

export function replyFeedback(p: Pack, thread: string) {
  return p.rows(
    `select e.id event, f.verdict,${focusColumn} from reply_feedback f join events e on e.id=f.event ${target}`,
    thread,
  )
}

type Reply = { id: string; thread: string; task: string | null; author: string; body: string; at: number }
function evidence(p: Pack, w: Pack | undefined, e: Reply) {
  const b = JSON.parse(e.body)
  const task = e.task && p.rows('select id,root,owner from tasks where id=? and thread=?', e.task, e.thread)[0]
  const turn =
    typeof b.conversationTurn === 'string' &&
    p.rows(
      'select id,diagnostics from conversation_turns where id=? and thread=? and member=?',
      b.conversationTurn,
      e.thread,
      e.author,
    )[0]
  const segment =
    typeof b.segment === 'string' &&
    p.rows(
      `select s.id,s.binding,s.manifest from segments s join tasks t on t.id=s.task
     where s.id=? and s.thread=? and t.owner=? and s.task=?`,
      b.segment,
      e.thread,
      e.author,
      e.task,
    )[0]
  const diag = turn && turn.diagnostics ? JSON.parse(turn.diagnostics) : null
  const binding = segment && segment.binding ? JSON.parse(segment.binding) : (diag?.binding ?? diag?.attempts?.at(-1))
  const usage = diag?.modelCalls === 1 ? normalizeUsage(diag.usage) : undefined
  const recall = segment && segment.manifest ? JSON.parse(segment.manifest).memoryRecall : null
  // Work replies can cover several model calls. Limit the totals to this
  // task and speaker through this reply, even when it is rated much later.
  const calls =
    task && task.owner === e.author && !turn
      ? p.rows(
          `select provider,model,measured,input,cached,output,cost,ms from model_usage
      where task=? and member=? and at<=? order by at,rowid`,
          task.id,
          e.author,
          e.at,
        )
      : []
  const model = binding
  const measured = calls.length > 0 && calls.every((c) => c.measured)
  const sum = (key: string) => calls.reduce((n, c) => n + c[key], 0)
  const tools = segment
    ? p.rows(
        `select tool,outcome,count(*) n from kit_activity where run=? and member=? and at<=?
      group by tool,outcome order by tool,outcome`,
        segment.id,
        e.author,
        e.at,
      )
    : null
  const skills =
    segment && w && w.rows("select 1 from sqlite_master where type='table' and name='skill_uses'").length
      ? w.rows(
          `select name,scope,version from skill_uses where pack=? and task=? and agent=? and run=? and at<=? order by name,scope,version`,
          p.id,
          e.task,
          e.author,
          segment.id,
          e.at,
        )
      : null
  const memories = segment
    ? p.rows(
        `select distinct doc,version from source_context where context=? and doc like 'memory/%' order by doc,version`,
        segment.id,
      )
    : null
  const prompts =
    task || turn
      ? p.rows(
          `select id from events o where thread=? and author='owner' and kind='text'
      and at<=? and (case when ? is not null then id=? else task=? end)
      and not exists(select 1 from hidden_messages where event=o.id) limit 2`,
          e.thread,
          e.at,
          turn ? turn.id : null,
          turn ? turn.id : null,
          e.task,
        )
      : []
  const request = prompts.length === 1 ? prompts[0] : null
  const build = buildInfo()
  return {
    task: task ? task.id : null,
    root: task ? task.root : null,
    segment: segment ? segment.id : null,
    turn: turn ? turn.id : null,
    request: request?.id ?? null,
    // A rating on an old message cannot establish which build produced it.
    build: build.started <= e.at && !build.dirty ? build.commit : null,
    provider: model?.provider ?? null,
    model: model?.model ?? null,
    calls: turn ? (diag?.modelCalls ?? null) : calls.length || null,
    input: measured ? sum('input') : (usage?.input ?? null),
    cached: measured ? sum('cached') : (usage?.cached ?? null),
    output: measured ? sum('output') : (usage?.output ?? null),
    cost: measured && calls.every((c) => c.cost != null) ? sum('cost') : (usage?.cost ?? null),
    elapsedMs: diag?.elapsedMs ?? (calls.length && calls.every((c) => c.ms != null) ? sum('ms') : null),
    usageScope: turn ? 'conversation' : task && task.owner === e.author ? 'task-through-reply' : null,
    tools,
    skills,
    availableMemories: memories,
    recalled: recall?.added ?? null,
    cited: recall?.cited ?? null,
    learnedVersion: b.learnedVersion ?? null,
    privateRevision: b.privateRevision ?? null,
  }
}

export function setReplyFeedback(p: Pack, w: Pack | undefined, raw: unknown) {
  const { thread, event, verdict, expected, focus, expectedFocus } = input.parse(raw)
  if (focus && !verdict) throw Error('Rate the reply before adding a reason.')
  return p.tx(() => {
    const e = p.rows(`select e.* from events e ${target} and e.id=?`, thread, event)[0] as Reply | undefined
    if (!e) throw Error('This reply is no longer available for feedback.')
    const row = p.rows(`select f.verdict,${focusColumn} from reply_feedback f where event=?`, event)[0]
    const saved = row?.verdict ?? null
    const prior = row?.focus ?? null
    // Legacy retries can keep the rating. Do not silently erase a newer reason on a stale client.
    const next = verdict && focus === undefined && verdict === saved ? prior : (focus ?? null)
    const result = { event, verdict, focus: next }
    if (saved === verdict && prior === next) return result
    if (saved !== expected || prior !== (expectedFocus ?? null))
      throw Error('Feedback changed on another device. Refresh this chat and try again.')
    if (!verdict) p.run('delete from reply_feedback where event=?', event)
    else if (row)
      p.run(
        `update reply_feedback set verdict=?,at=?,evidence=json_patch(evidence,json_object('feedbackFocus',?)) where event=?`,
        verdict,
        Date.now(),
        next,
        event,
      )
    else
      p.run(
        'insert into reply_feedback(event,verdict,at,evidence) values(?,?,?,?)',
        event,
        verdict,
        Date.now(),
        JSON.stringify({ ...evidence(p, w, e), ...(next && { feedbackFocus: next }) }),
      )
    return result
  })
}
