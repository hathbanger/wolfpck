import type { Pack } from './store.ts'
import { mergedWork } from './watering-facts.ts'

type Reader = Pick<Pack, 'rows'>
export type RoomPull = { page: string; repository: string; number: number; started: number }
export type Medal = { page: string; number: number; title: string; url: string; merged: number }

/** Pull requests recorded on assignments that started in this Pack's Watering Holes, including closed rooms. */
export function roomPulls(p: Reader): RoomPull[] {
  return p
    .rows(
      `with recursive started(task,page,at) as (
         select task,page,created from watering_deliveries union all select task,page,created from watering_jobs
       ), work(task,page,at) as (
         select task,page,min(at) from started group by task,page
         union select t.id,w.page,w.at from work w join tasks t on t.parent=w.task
       )
       select c.url,w.page,min(w.at) started from work w join consultation_pr_targets c on c.task=w.task
       group by lower(c.url) order by started`,
    )
    .flatMap(({ url, page, started }) => {
      const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/i.exec(url)
      return match ? [{ page, started, repository: match[1], number: Number(match[2]) }] : []
    })
}

const histories = new Map<string, { at: number; work: ReturnType<typeof mergedWork> }>()
export function mergeHistory(homebase: string) {
  const known = histories.get(homebase)
  if (known && Date.now() - known.at < 60_000) return known.work
  const work = mergedWork(homebase)
  histories.set(homebase, { at: Date.now(), work })
  return work
}

/**
 * A medal needs both records: an agent opened or inspected the pull request during the assignment, and the homebase's
 * default branch contains its merge from after that assignment started. A mention earns nothing.
 */
export async function roomMedals(pulls: RoomPull[], homebase: string): Promise<Medal[]> {
  if (!pulls.length || !homebase) return []
  const { repository, merges } = await mergeHistory(homebase)
  const landed = new Map(merges.flatMap((merge) => (merge.number ? [[merge.number, merge] as const] : [])))
  return pulls
    .flatMap((pull) => {
      const merge = landed.get(pull.number)
      const merged = merge ? Date.parse(merge.at) : 0
      return merge && repository?.toLowerCase() === pull.repository.toLowerCase() && merged >= pull.started
        ? [
            {
              page: pull.page,
              number: pull.number,
              title: merge.title,
              merged,
              url: `https://github.com/${repository}/pull/${pull.number}`,
            },
          ]
        : []
    })
    .sort((a, b) => b.merged - a.merged)
}
