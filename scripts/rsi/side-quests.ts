import type { DatabaseSync } from 'node:sqlite'

export const questCounts = () => ({
  started: 0,
  met: 0,
  unmet: 0,
  ungraded: 0,
  stopped: 0,
  open: 0,
  checks: 0,
  passed: 0,
  failed: 0,
  unverified: 0,
  cancelled: 0,
  skipped: 0,
  unknown: 0,
  active: 0,
  overlapping: 0,
  answered: 0,
  cited: 0,
})

// Quests are grouped by start, checks by request. Results reflect the latest state of that cohort.
// Keep the contents of goals, chats, commands and receipts inside their source Pack.
export function countQuests(db: DatabaseSync, from: number, to: number, total: ReturnType<typeof questCounts>) {
  const has = (name: string) => !!db.prepare("select 1 from sqlite_schema where name=? and type='table'").get(name)
  if (!has('side_sessions') || !db.prepare("select 1 from pragma_table_info('side_sessions') where name='kind'").get())
    return
  const quests = db.prepare(
    "select stage,met,count(*) n from side_sessions where kind='work' and created>=? and created<? group by stage,met",
  )
  for (const { stage, met, n } of quests.iterate(from, to)) {
    total.started += Number(n)
    const key =
      stage === 'stopped'
        ? 'stopped'
        : stage !== 'returned'
          ? 'open'
          : met === 1
            ? 'met'
            : met === 0
              ? 'unmet'
              : 'ungraded'
    total[key] += Number(n)
  }
  if (!has('side_checks')) return
  const jobs = db.prepare(`select j.state,
    exists(select 1 from side_returns r, json_each(r.body,'$.evidence') e
      where r.side=s.id and r.kind='return' and s.stage='returned' and s.met=1 and json_extract(e.value,'$.id')=j.invocation) cited,
    (select min(m.rowid) from events m where m.thread=s.parent and m.author='owner' and m.kind='text'
      and m.at>=k.at and m.at<k.finished) message,
    s.parent,s.member,k.finished
    from side_checks j join side_sessions s on s.id=j.side
    left join kit_activity k on k.id=j.invocation and k.run=j.run and k.tool='computer.run'
    where j.requested>=? and j.requested<?`)
  const answered = db.prepare(
    "select 1 from events where thread=? and author=? and kind='text' and rowid>? and at<? and length(trim(json_extract(body,'$.text')))>0 limit 1",
  )
  for (const { state, cited, message, parent, member, finished } of jobs.iterate(from, to)) {
    total.checks++
    if (
      state === 'passed' ||
      state === 'failed' ||
      state === 'unverified' ||
      state === 'cancelled' ||
      state === 'skipped' ||
      state === 'unknown'
    )
      total[state]++
    else total.active++
    if (state === 'passed' && cited) total.cited++
    if (message !== null) {
      total.overlapping++
      if (answered.get(parent, member, message, finished)) total.answered++
    }
  }
}
