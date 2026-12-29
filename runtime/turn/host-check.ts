import { runWatchCheck } from '../github-watches.ts'
import { checkReleaseGoal } from '../release-goals.ts'
import type { Pack } from '../store.ts'
import type { JobPath } from './job-path.ts'

// Scheduled checks the host runs itself: a release goal's progress and a GitHub watch's poll.
export function hostCheckPath(p: Pack, t: Record<string, any>): Partial<JobPath> | undefined {
  if (p.rows('select 1 from release_goal_checks where task=?', t.id).length)
    return { check: (signal) => checkReleaseGoal(p, t, signal) }
  if (p.rows('select 1 from github_watch_checks where task=?', t.id).length)
    return { check: (signal) => runWatchCheck(p, t, signal) }
}
