export type TriagePull = {
  url: string
  status: string
}

export type GithubFinding = {
  title: string
  url: string
  rank?: number
  reason?: string
  evidence?: string
  pull?: TriagePull
  assigned?: boolean
  linked?: boolean
  action?: 'decide' | 'assign' | 'watch'
  change?: 'new' | 'changed' | 'unchanged'
  changeDetail?: string
}

export type GithubDigest = {
  issues: GithubFinding[]
  repository: string
  checked: number
  total: number
  priority: number
  limitation: string
}

export function findingAction(finding: GithubFinding) {
  return finding.action ?? (/^Needs a human decision\b/.test(finding.reason ?? '') ? 'decide' : 'assign')
}

export function findingGroup(finding: GithubFinding) {
  if (findingAction(finding) === 'decide') return 'attention'
  return finding.pull || finding.assigned || finding.linked || / · (?:assigned|open PR linked)(?: · |$)/.test(finding.reason ?? '')
    ? 'progress'
    : 'attention'
}

export function githubHeadline(digest: GithubDigest, group = findingGroup) {
  const attention = digest.issues.filter(issue => group(issue) === 'attention').length
  const progress = digest.issues.length - attention
  return (attention ? attention + (attention === 1 ? ' needs' : ' need') + ' attention' : 'Nothing needs attention') +
    (progress ? ' · ' + progress + ' in progress' : '')
}
