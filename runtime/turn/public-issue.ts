import { publicIssueHandoffAllowed } from '../public-issue-handoff.ts'
import type { Pack } from '../store.ts'
import type { JobPath } from './job-path.ts'

// A public GitHub issue the owner approved for a teammate, who gets the issue and nothing else.
export function publicIssuePath(p: Pack, t: Record<string, any>): Partial<JobPath> | undefined {
  if (!p.rows('select 1 from public_issue_handoffs where child=?', t.id).length) return
  return {
    bareWorkspace: true,
    briefOnly: true,
    replyAllowed: () => publicIssueHandoffAllowed(p, t.id),
  }
}
