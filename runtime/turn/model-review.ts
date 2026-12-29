import type { Pack } from '../store.ts'
import { modelReviewStillAuthorized, nativeModelReview } from '../workshop/model-finding.ts'
import type { JobPath } from './job-path.ts'

// A registered model review: one teammate checks another's finding, on its brief alone.
export function modelReviewPath(p: Pack, t: Record<string, any>): Partial<JobPath> | undefined {
  if (!nativeModelReview(p, t.id)) return
  const allowed = (sender: string, recipient: string) => modelReviewStillAuthorized(p, t.id, sender, recipient)
  return {
    bareWorkspace: true,
    routineModel: false,
    authorize() {
      const sender = p.one('select peer from threads where id=?', t.thread).peer
      if (!allowed(sender, t.owner)) throw Error('The registered model review route is no longer authorized.')
    },
    replyAllowed: allowed,
    startedByFinding: true,
  }
}
