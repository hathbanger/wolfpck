import { access, invoke } from '../toolkit/host.ts'
import type { Principal, Row } from '../toolkit/contracts.ts'
import type { Pack } from '../store.ts'
import { githubItemLink, sentryItemLink } from '../toolkit/evidence-url.ts'
import { readModel } from './data.ts'
import { templates } from './templates.ts'
import { issueEvidence } from './issue-presentation.ts'

export async function itemDetail(
  p: Pack,
  c: Principal,
  thread: string,
  url: string,
  refresh: boolean,
  lookup = invoke,
) {
  const ref = githubItemLink(url),
    sentry = sentryItemLink(url)
  if (sentry) {
    access(p, c, 'sentry.issues')
    const model = () => readModel(
      p,
      c,
      { ...templates['issue-queue'], capabilities: ['sentry'] },
      thread,
    )
    const matches = (r: Row) => {
      const other = sentryItemLink(r.url)
      return (
        other?.host === sentry.host &&
        (other.id === sentry.id || r.title.split(' · ')[0] === sentry.id)
      )
    }
    let cached = model().records.find(matches)
    if (!cached || refresh) {
      const result = await lookup(p, c, 'sentry.issues', {
        query: 'issue:' + sentry.id,
        limit: 12,
      })
      const record =
        result.outcome === 'ok' && (result.data as Row).items.find(matches)
      if (record)
        return {
          kind: 'Sentry issue',
          title: record.title,
          url: record.url,
          checked: Date.now(),
          summary: record.detail,
        }
      cached = model().records.find(matches)
      if (result.outcome === 'denied' || !cached)
        throw Error(
          result.outcome === 'ok'
            ? 'This issue was not returned by the connected Sentry project.'
            : result.summary,
        )
      access(p, c, 'sentry.issues')
    }
    const info = cached.presentation
    return {
      kind: 'Sentry issue',
      title: info.subject,
      url: cached.url,
      state: info.sourceState,
      checked: cached.checked,
      summary: info.summary,
      project: info.project,
      lastSeen: info.lastSeen,
      cached: true,
    }
  }
  if (!ref) throw Error('Choose an issue or pull request link.')
  const result = await lookup(p, c, 'github.issues', {
    expectedRepository: ref.repo,
    number: ref.number,
    evidence: true,
  })
  if (result.outcome !== 'ok') {
    // Explicitly opened references can also point to repositories outside the homebase.
    if (['stale', 'setup_required'].includes(result.outcome)) {
      const other = await lookup(p, c, 'github.issue_update', {
        action: 'inspect',
        target: url,
      })
      if (other.outcome === 'ok') {
        const info = other.data as Row,
          actual = githubItemLink(info.url)
        if (
          actual?.repo === ref.repo &&
          actual.number === ref.number &&
          (ref.kind !== 'PR' || actual.kind === 'PR')
        ) {
          const lines = String(info.text || '').split('\n\n')
          if (actual.kind === 'PR' && lines[0].startsWith('Current PR head:'))
            lines.shift()
          return {
            kind: actual.kind,
            url: actual.url,
            title: lines.shift(),
            author: info.author,
            baseBranch: info.baseBranch,
            totalComments: info.totalComments,
            state: info.status,
            updated: info.updated,
            checked: Date.now(),
            summary: issueEvidence(lines.join('\n\n')).summary,
          }
        }
      }
      throw Error(other.summary)
    }
    throw Error(result.summary)
  }
  const data = result.data as Row
  const item = data.issues.find((i: Row) => {
    const actual = githubItemLink(i.url)
    return (
      actual?.repo === ref.repo &&
      actual.number === ref.number &&
      (ref.kind !== 'PR' || actual.kind === 'PR')
    )
  })
  if (!item) throw Error('GitHub did not return this issue or pull request.')
  const assessment = issueEvidence(item.excerpt || '')
  return {
    kind: item.kind === 'pull_request' ? 'PR' : 'Issue',
    url: item.url,
    title: item.title,
    author: item.author,
    state: item.state,
    checked: data.checkedAt,
    updated: item.updated,
    labels: item.labels,
    summary: assessment.summary || assessment.reason,
    tracking: item.tracking,
    baseBranch: item.baseBranch,
    totalComments: item.totalComments ?? (item.kind === 'issue' ? item.tracking?.comments : undefined),
  }
}
