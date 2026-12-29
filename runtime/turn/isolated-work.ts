import type { Pack } from '../store.ts'
import type { JobPath } from './job-path.ts'

// A model comparison, judged only on its brief.
export function isolatedWorkPath(p: Pack, t: Record<string, any>): Partial<JobPath> | undefined {
  if (!t.parent) return
  if (p.rows('select binding from model_evaluation_workers where task=?', t.id)[0]?.binding)
    return { bareWorkspace: true }
}
