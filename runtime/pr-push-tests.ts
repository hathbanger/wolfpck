import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'
import { pendingCheck } from './apps/required-checks.ts'
import { failedCheck } from './apps/pr-observation.ts'

export type TestTally = { passed: number; left: number }

/** What a repair's own tests showed when it pushed this commit. */
export function recordPushTests(p: Pack, root: string, url: string, head: string, { passed, left }: TestTally) {
  p.run(
    'insert or ignore into pr_push_tests(head,url,root,passed,left_to_ci,at) values(?,?,?,?,?,?)',
    head,
    url.toLowerCase(),
    root,
    passed,
    left,
    Date.now(),
  )
}

/** The first settled CI result on a pushed commit. A later rerun does not change it. */
export function recordPushCi(p: Pack, url: string, tracking: Row, at = Date.now()) {
  const checks: Row[] = tracking.checks ?? []
  if (!tracking.head || !checks.length || /incomplete/i.test(tracking.coverage ?? '')) return
  if (checks.some((check) => pendingCheck(check.state) || check.state === 'EXPECTED')) return
  p.run(
    'update pr_push_tests set ci=?,ci_at=? where head=? and url=? and ci is null',
    checks.some((check) => failedCheck(check.state)) ? 'failed' : 'passed',
    at,
    tracking.head,
    url.toLowerCase(),
  )
}
