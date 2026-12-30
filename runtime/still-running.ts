import { chatRoutineList } from './chat-routines.ts'
import type { Pack } from './store.ts'

const both = (parts: string[]) => parts.join(' and ')
const some = (n: number, one: string, more: string) => (n ? [`${n} ${n === 1 ? one : more}`] : [])
const short = (text: string) => {
  const line = text.replace(/\s+/g, ' ')
  return line.length > 80 ? line.slice(0, 79) + '…' : line
}
const sides = `select s.thread from side_sessions s join tasks origin on origin.id=s.origin where origin.root=$root`

/** What goes on by itself after a job is paused: pull requests of its chat or its own, and the schedules it set up. */
function stillRunning(p: Pack, job: string) {
  const { root, thread } = p.one('select root,thread from tasks where id=?', job)
  const pulls = p.db
    .prepare(
      `with chats(id) as (select $thread union ${sides}), going as (select w.number,w.url,
        exists(select 1 from watch_care c where c.watch=w.id) repairs,
        exists(select 1 from watch_merge m where m.watch=w.id and not exists(select 1 from serial_issue_batch_watches s
          join task_pauses held on held.task=s.batch where s.watch=w.id and s.consent=m.consent)) merges
        from github_watches w where w.status='watching' and json_extract(w.snapshot,'$.state')='OPEN'
        and (w.thread in (select id from chats)
          or exists(select 1 from watch_subscribers u join chats on chats.id=u.thread where u.watch=w.id)
          or exists(select 1 from consultation_pr_targets pr join tasks t on t.id=pr.task
            where t.root=$root and pr.opened=1 and pr.url=w.url collate nocase)))
      select number,url,max(repairs) repairs,max(merges) merges from going
      where repairs or merges group by lower(url) order by number`,
    )
    .all({ $root: root, $thread: thread })
  const schedules = p.db
    .prepare(
      `select r.id from chat_routines r join tasks t on t.id=r.request_task
      where r.stopped=0 and (t.root=$root or t.thread in (${sides})) order by r.rowid`,
    )
    .all({ $root: root })
    .map(({ id }) => chatRoutineList(p, undefined, String(id))[0])
    .filter((r) => r && ['scheduled', 'finishing', 'watching'].includes(r.status))
  if (!pulls.length && !schedules.length) return ''
  const going =
    pulls.length + schedules.length > 3
      ? both([
          ...some(pulls.length, 'pull request being repaired or merged', 'pull requests being repaired or merged'),
          ...some(schedules.length, 'scheduled check or report', 'scheduled checks or reports'),
        ])
      : [
          ...pulls.map(
            ({ number, url, repairs, merges }) =>
              `[#${number}](${url}) (${both([...(repairs ? ['repairs'] : []), ...(merges ? ['merge when ready'] : [])])})`,
          ),
          ...schedules.map((r) => `“${short(r.watchTitle ?? r.instruction)}” (scheduled)`),
        ].join(', ')
  return `\n\nStill going by itself: ${going}. To stop any of it, tell me which, or turn it off in Routines.`
}

export const pausedReply = (p: Pack, job: { id: string; title: string; displayTitle?: string | null }) =>
  'Paused “' + (job.displayTitle ?? job.title) + '” and its descendants.' + stillRunning(p, job.id)
