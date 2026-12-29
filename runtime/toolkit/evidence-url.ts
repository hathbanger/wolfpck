const githubWorkUrl =
  /^https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100})\/(issues|pull)\/([1-9]\d{0,8})(?:\/(files|commits|checks))?\/?(?:#(?:issuecomment-[1-9]\d*|discussion_r[1-9]\d*|pullrequestreview-[1-9]\d*))?$/i
// Shared by the renderer and the Electron host before opening an external URL.
export function externalEvidenceUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 24000) return false
  if (/^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9._-]{0,99}\/issues\/new\?[^#\s\\]+$/i.test(value)) {
    const params = new URL(value).searchParams
    return params.size === 2 && !!params.get('title')?.trim() && !!params.get('body')?.trim()
  }
  if (value.length > 500) return false
  return (
    [
      githubWorkUrl,
      /^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}\/(?:pulls|issues)\?q=[a-z0-9%_.~:+/-]+$/i,
      /^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}\/blob\/[a-z0-9._-]+(?:\/[a-z0-9_().@-]+)+\/?(?:#L\d+(?:-L\d+)?)?$/i,
      /^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}\/settings\/environments$/i,
      /^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}\/(?:issues\/[1-9]\d*#issuecomment-[1-9]\d*|actions(?:\/runs\/[1-9]\d*(?:\/job\/[1-9]\d*)?)?)$/i,
      /^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}(?:\/issues(?:\/[1-9]\d*)?|\/pull\/[1-9]\d*|\/tree\/[a-f0-9]{40})?\/?$/i,
      /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.sentry\.io\/issues\/(?:[1-9]\d{0,24}|[a-z0-9][a-z0-9_-]{0,90}-[a-z0-9]{1,16})\/?$/i,
      /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.sentry\.io\/issues\/\?project=(?:-1|[1-9]\d{0,24})&statsPeriod=[1-9]\d{0,2}[hd]$/,
      /^https:\/\/drive\.google\.com\/open\?id=[\w-]{1,200}$/,
      /^https:\/\/x\.com\/[a-z0-9_]{1,15}\/status\/\d{1,24}$/i,
      /^(?:http:\/\/127\.0\.0\.1:[1-9]\d{1,4}|https:\/\/[a-z0-9][a-z0-9-]{0,62}\.[a-z0-9-]{1,63}\.ts\.net|https:\/\/[a-z0-9][a-z0-9-]{0,62}\.ngrok-free\.(?:app|dev))\/p\/[a-f0-9]{48}(?:\.md|\.json)?$/,
    ].some((pattern) => pattern.test(value)) &&
    !value.split('/').some((segment) => segment === '.' || segment === '..')
  )
}

export function githubItemLink(value: unknown) {
  if (typeof value !== 'string' || !externalEvidenceUrl(value)) return
  const match = githubWorkUrl.exec(value)
  if (match) {
    const repo = match[1].toLowerCase(),
      kind = match[2].toLowerCase() === 'pull' ? 'PR' : 'Issue'
    return {
      repo,
      number: Number(match[3]),
      kind,
      url:
        'https://github.com/' +
        repo +
        '/' +
        (kind === 'PR' ? 'pull' : 'issues') +
        '/' +
        match[3],
    }
  }
}

export function githubIssueLinks(text: string) {
  return new Map(
    (text.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/[1-9]\d*\b/gi) ?? [])
      .flatMap(url => {
        const issue = githubItemLink(url)
        return issue ? [[issue.url, url] as const] : []
      }),
  )
}

export const homeClosingIssueFields = 'headRepository{id} closingIssuesReferences(first:1){totalCount nodes{url state}}'

export function homeClosingIssue(
  pr: { headRepository?: { id?: string } | null; closingIssuesReferences?: {
    totalCount: number; nodes?: { url?: string; state?: string }[]
  } | null },
  repo: { id?: string; nameWithOwner?: string },
) {
  const closing = pr.closingIssuesReferences
  if (!repo.id || pr.headRepository?.id !== repo.id || closing?.totalCount !== 1 ||
      closing.nodes?.length !== 1 || closing.nodes[0].state !== 'OPEN') return
  const issue = githubItemLink(closing.nodes[0].url)
  if (issue?.kind === 'Issue' && issue.repo === repo.nameWithOwner?.toLowerCase()) return issue.url
}

export function sentryItemLink(value: unknown) {
  if (!externalEvidenceUrl(value)) return
  const url = new URL(value)
  const id = /^\/issues\/([\w-]+)\/?$/.exec(url.pathname)?.[1]
  if (url.hostname.endsWith('.sentry.io') && id) return { host: url.hostname, id, url: url.origin + '/issues/' + id }
}
