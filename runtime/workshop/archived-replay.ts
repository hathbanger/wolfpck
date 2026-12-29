import type { SQLInputValue } from 'node:sqlite'
interface Source { rows(sql: string, ...args: SQLInputValue[]): Record<string, unknown>[] }
// Read only retained receiver rows; repository selectors never leave the source Pack.
export function archivedReplayPassed(source: Source, watch: string, head: string, paths: string[], origin: string, last: string, checked: number, now: number) {
  if (!origin || !last || !/^[a-f0-9]{40}$/.test(head) || !paths.length) return false
  return paths.every(path => replayOutcome(source,watch,head,path,origin,last,checked,now)==='passed')
}

export function replayOutcome(source:Source,watch:string,head:string,path:string,origin:string,last:string,checked:number,now:number) {
  if(!origin || !last || !/^[a-f0-9]{40}$/.test(head))return
  return source.rows(`select x.outcome from watch_runner_checks x join watch_care_jobs j on j.task=x.task
    join watch_repair_rounds r on r.task=x.task and r.head=x.head
    where j.watch=? and x.head=? and x.path=? and x.at>? and x.at<=? and x.task not in (?,?)
    order by x.at desc,x.rowid desc limit 1`,watch,head,path,checked,now,origin,last)[0]?.outcome
}
