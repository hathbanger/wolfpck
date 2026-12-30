import { sideOfJob } from './side-origin.ts'
import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'

// What teammates answered a side session. A session is one job that sleeps, so an answer wakes that job instead of
// opening another one. Each answer counts as read once a step that was given it has ended.
export const sideAnswerSchema = `create table side_answers(
  child text primary key references tasks(id) on delete cascade, run text not null, read integer not null default 0);`

/** Everything it handed out, oldest first. */
export const handedOut = (p: Pack, task: string) =>
  p.rows(
    `select c.child task,c.answer,c.unavailable,child.state,child.input question,a.id member,a.name teammate,
        json_extract(e.body,'$.text') text,coalesce(s.read,0) read from consultations c
      join tasks child on child.id=c.child join agents a on a.id=child.owner
      left join events e on e.id=c.answer left join side_answers s on s.child=c.child
      where c.continuation=? order by c.rowid`,
    task,
  )

/** The settled ones of a session's job. Whatever its next step reads and writes depends on what they read. */
export const settledFor = (p: Pack, task: Row) =>
  sideOfJob(p, task) ? handedOut(p, task.id).filter((one) => one.answer || one.unavailable) : []

export const unreadAnswer = (p: Pack, thread: string) =>
  p.rows(
    `select c.child task,case when c.answer is null then coalesce(c.unavailable,'ended') else 'answered' end state
      from consultations c join tasks t on t.id=c.continuation where t.thread=? and (c.answer is not null or c.unavailable is not null)
        and not exists(select 1 from side_answers where child=c.child and read=1) order by c.rowid limit 1`,
    thread,
  )[0]

export const confirmAnswers = (p: Pack, run: string) => p.run('update side_answers set read=1 where run=?', run)
