import type { Pack } from './store.ts'

/** The paused job that keeps this one from running: itself, a job above it, or the job a side session was started from. */
export function pausedBy(p: Pack, task: string) {
  return p.rows(
    `with recursive above(id) as (
      select ? union select t.parent from tasks t join above a on a.id=t.id where t.parent is not null
      union select s.origin from side_sessions s join tasks t on t.thread=s.thread join above a on a.id=t.id
    ) select t.id,coalesce(t.display_title,w.title,substr(t.input,1,100)) title from above a
      join task_pauses held on held.task=a.id join tasks t on t.id=a.id left join conversation_work w on w.task=t.id limit 1`,
    task,
  )[0] as { id: string; title: string } | undefined
}

/** A batch keeps the scope the owner approved, so an update never goes into it. */
export const batchOf = (p: Pack, task: string): 'issues' | 'messages' | undefined =>
  p.rows(
    "select 'issues' kind from issue_batches where task=?1 union all select 'messages' from team_message_batches where task=?1",
    task,
  )[0]?.kind

export const answeredOn = (p: Pack, task: string, message: string) =>
  p.rows(
    "select 1 from events where task=? and kind='text' and json_extract(body,'$.conversationTurn')=? limit 1",
    task,
    message,
  ).length > 0

/** A paused job cannot answer, so the chat says what became of the owner's message. */
export function tellStillPaused(p: Pack, work: { task: string; thread: string; owner: string }, message: string) {
  const held = pausedBy(p, work.task)
  if (!held || answeredOn(p, work.task, message)) return
  p.event(work.thread, work.task, work.owner, 'text', {
    text: `I added this to “${held.title}”, but it is still paused, so nothing has started. Tell me to resume it when you want it to continue.`,
    conversationTurn: message,
  })
}
