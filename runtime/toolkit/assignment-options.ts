import { z } from 'zod'
import { specialist, teammateMember } from './tools/fields.ts'
import { canReadFullJobLog } from './github-job-log.ts'
import { hasWorkspaceSession, prAction, type Principal } from './contracts.ts'

// The dispatcher still checks each request, including its target and revision.
// Intersect restrictions here so that a read-only build cannot regain diff.
export const buildIssueActions = ['inspect', 'comment']
export const watchIssueActions = ['inspect', 'diff', 'comment', 'resolve_thread']
export const reviewActions = ['inspect', 'check']
export const repairActions = [...reviewActions, 'update']
export const watchActions = ['list', 'report', 'rerun_failed']

const watchFields: Record<string, readonly string[]> = {
  'github.issue_update': ['replacement', 'beforeText', 'reason', 'line', 'side', 'path'],
  'github.pull_request': ['draft', 'desktopProof', 'hostedFixtureFallback', 'separateFrom', 'draftRevision', 'body'],
  'github.watch': ['kind', 'watcher', 'care', 'policy', 'assist', 'minutes'],
}
function without<T extends z.ZodObject>(input: T, fields: readonly string[]): T {
  const mask = Object.fromEntries(
    fields.filter((field) => Object.hasOwn(input.shape, field)).map((field) => [field, true]),
  )
  return input.omit(mask as Record<string, never>) as unknown as T
}
export const buildQuestions = ['revision', 'fact', 'constraint', 'review']
export const dependencyQuestions = [...buildQuestions, 'recommendation']

export function assignmentOptions(c: Principal, id: string, tool: z.ZodType, readActions?: readonly string[]) {
  if (!(tool instanceof z.ZodObject)) return tool
  let input = c.care ? without(tool, watchFields[prAction(id) ? 'github.pull_request' : id] ?? []) : tool
  if (id === 'computer.run' && !hasWorkspaceSession(c)) return input.extend({ location: z.enum(['inputs']).optional() })

  if (id === 'team.consult') {
    const ask = { member: teammateMember, mode: z.enum(['ask']).optional() }
    if (c.issueBuild) return input.pick({ member: true, topic: true }).extend({ ...ask, focus: z.enum(buildQuestions) })
    if (c.workHandoff && !c.privateAccess) {
      const implement = c.ownerExecution && !c.readOnlyTask && !c.ownerRestraint && c.readOnlyScope !== 'task'
      return input
        .pick({ member: true, topic: true, note: true, success: true, tier: true, lookOnly: true, confidential: true })
        .extend({
          ...ask,
          issueTarget: specialist.shape.issueTarget.describe(
            'Optional for a recommendation. Use the same issue URL as in the quoted topic.',
          ),
          focus: z.enum(implement ? [...dependencyQuestions, 'implement'] : dependencyQuestions),
        })
    }
    if (c.readOnlyScope === 'task') {
      const focus = specialist.shape.focus.exclude(['implement'])
      const recipient = specialist.omit({ reviewTarget: true }).extend({ focus })
      return input
        .omit({ deliveryText: true, reviewTarget: true })
        .extend({ focus, additional: z.array(recipient).max(7).optional() })
    }
  }

  let actions = readActions
  function restrict(allowed: string[]) {
    actions = actions ? actions.filter((action) => allowed.includes(action)) : allowed
  }
  if (id === 'github.issue_update') {
    if (c.prReview && readActions) return input.extend({ action: z.literal('diff') })
    if (c.authenticatedIssue) restrict(['inspect'])
    if (c.issueBuild) restrict(buildIssueActions)
    if (c.care) restrict(watchIssueActions)
  }
  if (id === 'github.watch' && c.care) restrict(c.care.reviewOnly ? watchActions : watchActions.slice(0, 2))
  if (id === 'github.repository') {
    const unavailable = new Set(c.care?.unreadable)
    if (!canReadFullJobLog(c)) unavailable.add('job_log')
    if (unavailable.size) {
      const offered = (input.shape.action as z.ZodOptional<z.ZodEnum>).unwrap().options.map(String)
      restrict(offered.filter((action) => !unavailable.has(action)))
    }
    if (unavailable.has('job_log')) input = without(input, ['find'])
  }
  if (id === 'github.pull_request') {
    if (c.batchReview) restrict(reviewActions)
    if (c.batchRepair || c.care) restrict(repairActions)
  }
  const variant = prAction(id)
  if (id === 'github.pull_request' || variant) {
    // Surface the assigned revision on both the combined tool and direct PR
    // interfaces. Inspect is still valid before the model supplies a revision.
    const assignment = c.batchReview ?? c.batchRepair
    let scoped = input
    if ((!variant || variant === 'check') && (c.batchReview || c.readOnlyScope === 'task')) {
      scoped = scoped.omit({ edits: true, formatPaths: true, reuseDraft: true, draftRevision: true, reviewFix: true })
    }
    if (assignment && variant !== 'open') {
      const revision = z.enum([assignment.head])
      scoped = scoped.extend({
        target: z.enum([assignment.url]),
        revision: variant === 'check' || variant === 'update' ? revision : revision.optional(),
      })
    }
    if (actions) return scoped.extend({ action: z.enum([...actions]).optional() })
    return scoped
  }
  if (actions) {
    const action = z.enum([...actions])
    return input.extend({ action: input.shape.action.isOptional() ? action.optional() : action })
  }
  return input
}
