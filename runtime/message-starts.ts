import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'

// When a job first gets each message the owner wrote, so waiting is measured instead of guessed. Messages from before this
// was recorded have no start.
export const messageStartSchema = `create table message_starts(event text primary key references events, task text not null,
    member text not null, sent integer not null, started integer, aside integer not null default 0, running integer not null default 0);
  create index message_starts_sent on message_starts(sent);
  insert into message_starts(event,task,member,sent) select e.id,e.task,t.owner,e.at from events e join tasks t on t.id=e.task
    where e.author='owner' and e.kind='text';`

/** Called as a job is claimed: a message sent to a running job is read when that job is claimed again. */
export const noteMessageStarts = (p: Pack, task: Row, now: number) =>
  p.run(
    `insert or ignore into message_starts select e.id,?1,?2,e.at,?4,
        (select count(*) from side_sessions s join tasks t on t.thread=s.thread and t.root=s.root where s.member=?2 and t.state='running' and t.id!=?1),
        (select count(*) from tasks where state='running')
      from events e where e.task=?1 and e.thread=?3 and e.author='owner' and e.kind='text'`,
    task.id,
    task.owner,
    task.thread,
    now,
  )
