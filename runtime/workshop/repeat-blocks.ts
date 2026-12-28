import { createHash } from 'node:crypto'
import { trackConversationWork } from '../conversation-work.ts'
import { scrub } from '../credential-redaction.ts'
import { howlBackground } from '../howl-background.ts'
import type { Pack } from '../store.ts'
import { workshopEngineer } from './watch-engineering.ts'

const day = 86_400_000
export const repeatBlocks = { cases: 3, windowMs: 14 * day, examples: 5 }

const hasTable = (w: Pack, name: string) =>
  w.rows("select 1 from sqlite_master where type='table' and name=?", name).length > 0

export function installRepeatBlocks(w: Pack) {
  w.run(`create table if not exists workshop_repeat_blocks(task text primary key references tasks,
    resource text not null, cases integer not null, opened integer not null)`)
}

export function repeatBlockBrief(w: Pack, resource: string, cases: number, now: number, closing = '') {
  const examples = w.rows(
    `select id,request from workshop_permission_cases where coalesce(target_resource,reported_resource)=?
      and created>=? order by created desc limit ?`,
    resource,
    now - repeatBlocks.windowMs,
    repeatBlocks.examples,
  )
  return [
    `Agents keep getting blocked on ${resource}. Latch has handled ${cases} permission cases for it in the last two weeks, one at a time.`,
    'Find what those cases have in common and fix the cause in Wolfpack, so agents stop hitting it. Reproduce it in a disposable Pack first and verify through the original entry point.',
    'If the blocks are correct, make the refusal say plainly what the agent should do instead. Do not widen anyone’s access or weaken an approval check.',
    'Reply with the shared cause, what you changed, how you checked it, and which kinds of case it will not stop.',
    closing,
    howlBackground,
    examples
      .map((row) => `- ${row.id}: ${JSON.stringify(scrub(String(row.request)).replace(/\s+/g, ' ').slice(0, 300))}`)
      .join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Latch clears each block on its own. When the same tool keeps blocking agents, give engineering one job to fix the cause.
 * Only one of these jobs is open at a time, and only cases opened after the last job for a tool count towards the next. */
export function escalateRepeatBlocks(w: Pack, now = Date.now()) {
  if (!hasTable(w, 'workshop_permission_cases') || w.one('select paused from pack').paused) return
  installRepeatBlocks(w)
  if (
    w.rows(`select 1 from workshop_repeat_blocks b join tasks t on t.id=b.task join roots r on r.id=t.root
      where r.cancelled=0 and t.state not in ('completed','failed','blocked','interrupted','cancelled')`).length
  )
    return
  const repeat = w.rows(
    `select resource,count(*) cases from (
        select coalesce(c.target_resource,c.reported_resource) resource,c.created from workshop_permission_cases c
        where c.mode='repair' and c.created>=?) c
      where resource is not null and c.created>coalesce((select max(opened) from workshop_repeat_blocks b where b.resource=c.resource),0)
      group by resource having cases>=? order by cases desc,resource limit 1`,
    now - repeatBlocks.windowMs,
    repeatBlocks.cases,
  )[0]
  if (!repeat) return
  const brief = repeatBlockBrief(w, repeat.resource, repeat.cases, now)
  w.tx(() => {
    const engineer = workshopEngineer(w)
    const root = createHash('sha256')
      .update(JSON.stringify(['repeat-block', repeat.resource, now]))
      .digest('hex')
    w.run('insert into roots(id,objective) values(?,?)', root, brief)
    const task = w.task(root, engineer.owner, engineer.thread, brief)
    const origin = w.event(engineer.thread, task, 'system', 'text', { text: brief })
    trackConversationWork(w, engineer.thread, task, brief, origin)
    w.run('insert into workshop_repeat_blocks values(?,?,?,?)', task, repeat.resource, repeat.cases, now)
  })
}
