import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import type { GithubFinding } from './github-triage-model.ts'

type Issue = {
  number: number
  title: string
  url: string
  labels: string[]
  updated: string
  assessment?: { needsPerson: boolean; summary: string }
  triage?: {
    assignees: number | null
    closingPRs: number | null
    pullStatus?: { url: string; draft: boolean; review: string; mergeable: string; mergeState?: string; checks: string }[]
  }
}

export function assessGithubIssue(issue: Issue) {
  const labels = issue.labels.map((label) =>
    label
      .toLowerCase()
      .replace(/[\s_:/-]+/g, ' ')
      .trim(),
  )
  const urgent = labels.find((l) =>
    /^(?:(?:priority|severity) )?(?:p0|critical|blocker|sev ?0)$/.test(l),
  )
  const high = labels.find((l) =>
    /^(?:(?:priority|severity) )?(?:p1|high|urgent|sev ?1)$/.test(l),
  )
  const unclaimed =
    issue.triage?.assignees === 0 && issue.triage.closingPRs === 0
  function nextStep(): [number, string] {
    if (labels.some(l => ['needs human', 'needs decision'].includes(l)) || issue.assessment?.needsPerson)
      return [3, 'Needs a human decision']
    if (urgent) return [1, 'Review priority · ' + urgent]
    if (high) return [2, 'Review priority · ' + high]
    if (labels.some((l) => ['blocked', 'status blocked'].includes(l)))
      return [3, 'Resolve blocker']
    if (
      labels.some((l) =>
        [
          'needs triage',
          'needs context',
          'untriaged',
          'status needs triage',
        ].includes(l),
      )
    )
      return [4, 'Clarify scope']
    if (!unclaimed) return [0, '']
    if (labels.includes('bug') || labels.includes('regression'))
      return [5, 'Investigate bug']
    return [6, 'Choose an owner']
  }
  const [rank, reason] = nextStep()
  const ownership =
    issue.triage?.assignees == null
      ? 'assignment unknown'
      : issue.triage.assignees
        ? 'assigned'
        : 'unassigned'
  const coverage =
    issue.triage?.closingPRs == null
      ? 'PR coverage unknown'
      : issue.triage.closingPRs
        ? 'open PR linked'
        : 'no linked open PR'
  return { rank, reason, previousFormat: reason + ' · ' + ownership + ' · ' + coverage }
}

function loadedPull(issue: Issue) {
  const linkedIssue = githubItemLink(issue.url)
  for (const pr of issue.triage?.pullStatus ?? []) {
    const link = githubItemLink(pr.url)
    if (link?.kind !== 'PR' || link.repo !== linkedIssue?.repo) continue
    const status = pr.draft ? 'Draft' :
      ['ERROR', 'FAILURE'].includes(pr.checks) ? 'Checks failing' :
      pr.mergeable === 'CONFLICTING' ? 'Merge conflicts' :
      pr.review === 'CHANGES_REQUESTED' ? 'Changes requested' :
      pr.review === 'REVIEW_REQUIRED' ? 'Waiting for review' :
      ['EXPECTED', 'PENDING'].includes(pr.checks) ? 'Checks pending' :
      pr.mergeState === 'CLEAN' ? 'Ready to merge' :
      pr.review === 'APPROVED' && pr.checks === 'SUCCESS' ? 'Approved · checks passing' :
      pr.mergeState === 'BLOCKED' ? 'Merge blocked' :
      pr.checks === 'SUCCESS' ? 'Checks passing' : 'Merge status unavailable'
    return { url: link.url, status }
  }
}

function presentFinding(issue: Issue, previous: string | undefined) {
  const { rank, reason, previousFormat } = assessGithubIssue(issue)
  const pull = loadedPull(issue)
  const assigned = !!issue.triage?.assignees
  const linked = !!issue.triage?.closingPRs
  const knownBlocker = pull && ['Checks failing', 'Merge conflicts', 'Changes requested', 'Merge blocked'].includes(pull.status)
  if (!rank && !knownBlocker && !(previous && (assigned || linked))) return
  const decision = reason === 'Needs a human decision'
  const actionable = decision ? 'GitHub flagged this issue for a human decision.' :
    reason.startsWith('Review priority') ? 'GitHub marked this ' + (rank === 1 ? 'critical' : 'high priority') + '.' :
    reason === 'Clarify scope' ? 'GitHub flagged this issue as needing more context.' :
    reason === 'Resolve blocker' ? 'GitHub marked the issue as blocked.' :
    reason === 'Investigate bug' ? 'An unassigned bug has no linked open PR.' :
    !assigned && !linked ? 'This issue has no owner or linked PR.' :
    linked ? 'A linked PR is handling this issue.' : 'This issue has an assignee.'
  const evidence = issue.assessment?.summary || undefined
  const disposition = JSON.stringify({ reason, assigned, linked, pull, evidence })
  let before: { pull?: typeof pull; assigned?: boolean; linked?: boolean } | undefined
  if (previous?.startsWith('{')) {
    try { before = JSON.parse(previous) } catch { /* A legacy receipt can be rechecked. */ }
  }
  const statusAdded = previous === previousFormat && !!pull
  const change = !previous ? 'new' :
    (previous === disposition || (previous === previousFormat && !statusAdded)) ? 'unchanged' : 'changed'
  const changeDetail = statusAdded ? 'Linked PR status is now available.' :
    change !== 'changed' || !before ? undefined :
    pull && before.pull?.url && before.pull.url !== pull.url ? 'A different closing PR is now linked.' :
    pull && before.pull?.status && before.pull.status !== pull.status ? 'Linked PR changed from ' + before.pull.status.toLowerCase() + ' to ' + pull.status.toLowerCase() + '.' :
    linked !== before.linked ? (linked ? 'A closing PR was linked.' : 'The issue no longer has an open closing PR.') :
    assigned !== before.assigned ? (assigned ? 'An assignee was added.' : 'The issue is now unassigned.') : undefined
  const finding: GithubFinding = {
    rank: rank || 7,
    title: '#' + issue.number + ' · ' + issue.title,
    url: issue.url,
    reason: actionable,
    evidence,
    assigned,
    linked,
    pull,
    action: decision ? 'decide' : pull ? 'watch' : 'assign',
    change,
    changeDetail,
  }
  return { finding, disposition }
}

// Recheck recent changes every time. Continue further into a busy backlog on
// later runs without repeating notifications for issues already reviewed.
export async function checkGithubQueue(
  p: Pack,
  member: string,
  read: (input: Row) => Promise<Row>,
) {
  const first = await read({ kind: 'issue', triage: true, evidence: true })
  if (!Number.isInteger(first.total))
    throw Error(
      'GitHub did not return the open issue count. Run the check again.',
    )
  const repo: string = first.repository
  const seen = new Map<number, Issue>()
  function collect(page: Row) {
    if (page.repository !== repo)
      throw Error(
        'The GitHub repository changed during triage. Run the check again.',
      )
    for (const item of page.issues) {
      if (
        item.kind === 'issue' &&
        item.state === 'OPEN' &&
        !seen.has(item.number)
      )
        seen.set(item.number, item)
    }
  }
  collect(first)
  const saved = p.rows(
    'select cursor from github_triage_cursor where member=? and repository=?',
    member,
    repo,
  )[0]?.cursor
  let cursor = first.next ? saved || first.next : null
  const visited = new Set<string>()
  const budget = p.one('select budget from kit_settings').budget
  const pages = Math.max(1, Math.min(16, budget))
  for (let page = 1; cursor && page < pages; page++) {
    if (visited.has(cursor))
      throw Error('GitHub repeated an issue page. Retry this check.')
    visited.add(cursor)
    const pageInput = {
      kind: 'issue',
      triage: true,
      evidence: true,
      expectedRepository: first.configuredRepository,
    }
    let next: Row
    try {
      next = await read({ ...pageInput, cursor })
    } catch (error) {
      // A saved cursor can expire. Restart from today's first page once.
      if (
        page !== 1 ||
        cursor !== saved ||
        !first.next ||
        cursor === first.next ||
        budget <= page + 1
      )
        throw error
      next = await read({ ...pageInput, cursor: first.next })
      page++
    }
    collect(next)
    cursor = next.next
  }
  const marks: [number, string][] = []
  const findings: { finding: GithubFinding; issue: Issue }[] = []
  for (const issue of seen.values()) {
    const previous = p.rows(
      'select disposition from github_triage_seen where member=? and repository=? and number=?',
      member,
      repo,
      issue.number,
    )[0]?.disposition
    const current = presentFinding(issue, previous)
    if (current) findings.push({ finding: current.finding, issue })
    marks.push([issue.number, current?.disposition ?? ''])
  }
  findings.sort(
    (a, b) =>
      Number(a.finding.change === 'unchanged') - Number(b.finding.change === 'unchanged') ||
      (a.finding.rank ?? 7) - (b.finding.rank ?? 7) ||
      b.issue.updated.localeCompare(a.issue.updated) ||
      b.issue.number - a.issue.number,
  )
  const issues = findings.map(({ finding }) => finding)
  const fresh = issues.filter(issue => issue.change !== 'unchanged')
  const paging = !cursor
    ? ''
    : pages === 1
      ? 'Raise the one-call Pack budget to scan beyond the newest page.'
      : 'Backlog scan continues next check.'
  const unknown = [...seen.values()].filter(
    (i) => i.triage?.assignees == null || i.triage?.closingPRs == null,
  ).length
  const limitation = [
    paging,
    unknown
      ? 'Ownership or linked PR data was unavailable for ' +
        unknown +
        (unknown === 1 ? ' issue.' : ' issues.')
      : '',
  ]
    .filter(Boolean)
    .join(' ')
  const priority = issues.filter((item) => (item.rank ?? 7) <= 2).length
  const summary =
    'Checked ' +
    seen.size +
    ' of ' +
    first.total +
    ' open issues in ' +
    repo +
    '. ' +
    (fresh.length
      ? fresh.length + (fresh.length === 1 ? ' finding' : ' findings') + ' added or changed.'
      : 'No new triage findings.') +
    (limitation ? ' ' + limitation : '')
  return {
    outcome: fresh.length ? 'attention' : 'checked',
    summary,
    digest: {
      issues,
      repository: repo,
      checked: seen.size,
      total: first.total as number,
      limitation,
      priority,
    },
    message: fresh.length
      ? [
          summary,
          ...fresh
            .slice(0, 3)
            .map((i) => i.title + ' — ' + i.reason + ' ' + i.url),
        ].join('\n\n')
      : '',
    persist() {
      for (const [number, disposition] of marks) {
        p.run(
          'insert into github_triage_seen values(?,?,?,?) on conflict(member,repository,number) do update set disposition=excluded.disposition',
          member,
          repo,
          number,
          disposition,
        )
      }
      if (cursor)
        p.run(
          'insert into github_triage_cursor values(?,?,?) on conflict(member,repository) do update set cursor=excluded.cursor',
          member,
          repo,
          cursor,
        )
      else
        p.run(
          'delete from github_triage_cursor where member=? and repository=?',
          member,
          repo,
        )
    },
  }
}
