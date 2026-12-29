import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'
import { requiredEntries, requirementMet } from './required-checks.ts'

// Two complete green observations a day apart on the exact commit Wolfpack pushed.
// A subsequent repair, another contributor's commit, or an incomplete read earns no credit.
export function observePublication(p: Pack, watch: string, s: Row, started: number) {
  if (!s.head) return
  const proof = p.rows(
    `select e.* from watch_repair_evidence e join watch_care_jobs j using(task)
    where j.watch=? and e.published=? and e.published_at<? and e.confirmed_at is null
    and not exists(select 1 from watch_repair_evidence other join watch_care_jobs b using(task)
      where b.watch=j.watch and other.assigned>e.assigned)
    order by e.assigned desc limit 1`,
    watch,
    s.head,
    started,
  )[0]
  if (!proof) return
  const required = s.requiredChecks
  const coverage = s.coverage?.split(' · ') ?? []
  if (
    !required?.complete ||
    !s.baseBranch ||
    required.head !== s.head ||
    required.base !== s.baseBranch ||
    !coverage.includes('Threads complete') ||
    !coverage.includes('Check details complete')
  )
    return
  const green =
    s.state === 'OPEN' &&
    s.ci === 'SUCCESS' &&
    !s.failed?.length &&
    s.threads === 0 &&
    s.review !== 'CHANGES_REQUESTED' &&
    s.mergeable === 'MERGEABLE' &&
    requiredEntries(required).every(requirementMet)
  if (!green) {
    if (proof.green_at !== null) p.run('update watch_repair_evidence set green_at=null where task=?', proof.task)
  } else if (proof.green_at === null)
    p.run('update watch_repair_evidence set green_at=? where task=?', started, proof.task)
  else if (started - proof.green_at >= 86_400_000)
    p.run('update watch_repair_evidence set confirmed_at=? where task=?', started, proof.task)
}
