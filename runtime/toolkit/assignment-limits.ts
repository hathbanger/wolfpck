import { hasWorkspaceSession, KitError, sessionAllows, type Principal, type Row } from './contracts.ts'
import { canReadFullJobLog } from './github-job-log.ts'

// Wording for assignments whose host checks refuse part of what a tool generally offers.
// Nothing here grants or removes access: checkHostAction and checkCommandSource decide every call.

export const homebaseUnavailable =
  'The live homebase is unavailable to this assignment. Use location=inputs with approved indexed files or stdin.'
const inputsRoute = 'location=inputs with source and revision-pinned files, or stdin'
const edits =
  'Each edit replaces one unique before string, or creates a new file when before is empty. Supply test file paths in tests.'

export function scopedDescription(c: Principal, id: string, description: string) {
  if (id === 'computer.run' && !hasWorkspaceSession(c))
    return `Run a local command with literal arguments in a temporary directory. This assignment cannot use the live homebase, so location=workspace is refused. Use ${inputsRoute}. For truncated output, pass outputEvidence to computer.output.`
  if (id === 'team.consult') {
    if (c.issueBuild)
      return 'Ask the backlog lead one question and wait. Omit topic for the assigned issue. To verify a PR, use focus=review and its published URL as topic.'
    if (c.workHandoff && !c.privateAccess)
      return 'Ask one eligible teammate and wait. Say what you need in topic. For review, use the URL of the PR published by this assignment. The shared brief already supplies the context.'
  }
  if (id === 'github.issue_update') {
    if (c.issueBuild)
      return `This issue build may inspect GitHub issues and pull requests in ${c.issueBuild.repository}, supplied as full URLs${c.readOnlyScope === 'task' ? '' : `, and comment with body on ${c.issueBuild.url} only`}. Other actions and targets are refused.`
    if (c.care)
      return `Inspect any issue or pull request, or diff any pull request, in the watched repository${c.care.repositories?.length ? ' or another repository you watch' : ''}, by full URL. A diff read continues on the revision it began with; pass nextPage and nextOffset to go on.${c.readOnlyScope === 'task' ? '' : ` Comment or resolve a thread on ${c.care.url} only. For an inline reply use the comment permalink ending in #discussion_rID. resolve_thread takes the threadId and the pull request revision you reviewed.`}`
  }
  if (id === 'github.watch' && c.care)
    return `Report the outcome of ${c.care.url}, or list its watch. report takes target, disposition and note. handled needs a fresh complete thread list, a reply and resolution on each thread, and none left open. waiting names the next dependency and picks what is missing in the missing field. needs_decision asks the owner one question about unresolved behavior. critical also takes impact and evidence.${c.care.reviewOnly ? ' After inspecting a failed Actions run that failed for a passing reason, rerun_failed takes target, revision, runId, attempt and note, once per run and revision.' : ''}`
  if (id === 'github.repository' && !canReadFullJobLog(c))
    return 'Read repository files, releases, workflows, runs and jobs. For CI, list jobs by run ID and use job_diagnostics with a job ID for the commit, failed steps and annotations. Full logs are unavailable here. Read files by path with base for a branch or revision for a commit SHA.'
  if (id === 'github.repository' && c.care)
    return `${description} You may read any file, commit, check or job in this repository.${c.care.unreadable?.includes('permissions') ? ' GitHub does not show this account the Actions settings of this repository.' : ''}`
  if (id === 'github.pull_request') {
    if (c.care)
      return `Inspect any pull request in the watched repository by full URL, or a branch with base and no target. Reading in pages stays on the revision it began with. Check or update only ${c.care.url}, at the revision returned by inspect. ${edits} An update also takes a commit title. Edits you checked are saved: reuseDraft=true with the same target and revision applies them again, plus any edits you add. For a merge conflict, check with revision and baseRevision from inspect, then edit only the files it names and pass tests. For a formatter failure, pass formatPaths, or [] for all changed files. For recurring review findings add reviewFix. Workflow and action files cannot be edited here; put that patch in your reply.`
    if (c.batchRepair)
      return `Inspect, check or update only ${c.batchRepair.url}. Check and update use revision=${c.batchRepair.head}. ${edits} An update also takes a commit title.`
    if (c.batchReview)
      return `Inspect ${c.batchReview.url}, or check it with revision=${c.batchReview.head} and test file paths in tests. Edits, updates and other pull requests are refused.`
  }
  return description
}

export function assignmentLimits(c: Principal) {
  const limits: string[] = []
  if (!hasWorkspaceSession(c))
    limits.push(
      'The live homebase is unavailable: computer.run with location=workspace and workspace.edit are refused.' +
        (sessionAllows(c, 'computer.run') ? ` Run local checks with ${inputsRoute}.` : '') +
        ' If a check needs the homebase itself, report it as unverified and say that an owner chat assignment can run it.',
    )
  if (c.issueBuild)
    limits.push(`Through github.issue_update, comment only on ${c.issueBuild.url}. Do not close or review items.`)
  if (c.care) limits.push(`Change only ${c.care.url}. Reading is not limited to it.`)
  const only = c.batchRepair?.url ?? c.batchReview?.url
  if (only) limits.push(`Pull request work in this assignment is limited to ${only}.`)
  return limits.length ? '\nLimits of this assignment (they override general tool guidance): ' + limits.join(' ') : ''
}

// The homebase named as the place to work, not as a subject ("the homebase setting").
const homebaseUse =
  /\b(?:in|inside|within|from|against|on|use|using|verify|check|test|inspect|run)\s+(?:(?:a|the|our|this|that|your)\s+)?(?:(?:live|mounted|selected|pack(?:['’]s)?|wolfpack)\s+)*homebase\b(?!\s+(?:setting|config|doc|path|field|option|picker|resolver|selection|code|feature)\w*)/iu
const checkWord = /\b(?:verif\w+|check\w*|test\w*|run(?:s|ning)?|execut\w+|reproduc\w+|inspect\w*|confirm\w*)\b/iu
const negation = /\b(?:not|never|without|cannot|unavailable)\b|n['’]t\b/iu

// The check and the place may sit in different sentences, in either order. Only a negation
// before the place rules it out: "verify in the homebase that nothing is clipped" still asks.
function asksForHomebaseCheck(text: unknown) {
  if (typeof text !== 'string' || !checkWord.test(text)) return false
  return text.split(/(?<=[.!?;])\s+|\n|\bbut\b/iu).some((sentence) => {
    const use = homebaseUse.exec(sentence)
    return !!use && !/location=inputs/iu.test(sentence) && !negation.test(sentence.slice(0, use.index))
  })
}

// A sender without the homebase shares that limit with the teammates on its job.
// An app draft is limited by its own task, so it says nothing about the recipient.
export function checkHandoffHomebase(c: Principal, input: Row) {
  if (hasWorkspaceSession(c) || c.appDraft) return
  const handoffs: Row[] = [input, ...(input.additional ?? [])]
  if (handoffs.flatMap((h) => [h.topic, h.note, h.success]).some(asksForHomebaseCheck))
    throw new KitError(
      'denied',
      'Not sent: this asks for a check in the live homebase, which the recipient cannot reach from this assignment. Ask for location=inputs checks with revision-pinned files, or leave the homebase check to an owner chat assignment and report it as unverified.',
      'context',
    )
}
