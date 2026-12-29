import { verifyPlanWork } from '../page-work.ts'
import type { Pack } from '../store.ts'
import type { JobPath } from './job-path.ts'

// Work on a saved plan. It sees only this task and brings in nobody else.
export function planWorkPath(p: Pack, t: Record<string, any>): Partial<JobPath> | undefined {
  if (!p.rows('select 1 from page_work where root=?', t.root).length) return
  return { taskScoped: true, coordinates: false, verify: () => verifyPlanWork(p, t.root) }
}
