import {
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from 'lucide-react'
import type { IssuePull } from '../runtime/repository-issues'
import { api } from './cards'

export function IssuePullLinks({
  pulls,
  repository,
  expanded = false,
  onError,
}: {
  pulls: IssuePull[] | null
  repository: string
  expanded?: boolean
  onError: (error: unknown) => void
}) {
  if (!pulls?.length)
    return (
      <span className="issue-empty-field">
        {pulls ? 'No linked PR' : 'PR links unavailable'}
      </span>
    )
  function link(pr: IssuePull) {
    const owner = pr.repository.nameWithOwner
    const label =
      (owner.toLowerCase() === repository.toLowerCase() ? '' : owner) +
      '#' +
      pr.number
    const state =
      pr.state === 'MERGED'
        ? 'Merged'
        : pr.state === 'CLOSED'
          ? 'Closed'
          : pr.isDraft
            ? 'Draft'
            : 'Open'
    const Icon = {
      Merged: GitMerge,
      Closed: GitPullRequestClosed,
      Draft: GitPullRequestDraft,
      Open: GitPullRequest,
    }[state]
    const url = 'https://github.com/' + owner + '/pull/' + pr.number
    return (
      <a
        className={'issue-pr-link ' + state.toLowerCase()}
        key={url}
        href={url}
        aria-label={state + ' PR ' + label + ' · ' + pr.title}
        title={pr.title}
        onClick={(e) => {
          e.preventDefault()
          void api.command('openRepositoryLink', { url }).catch(onError)
        }}
      >
        <Icon size={13} />
        <span>
          {state} {label}
          {expanded ? ' · ' + pr.title : ''}
        </span>
      </a>
    )
  }
  const visible = expanded ? pulls.length : 2
  const remaining = pulls.slice(visible)
  return (
    <div className="issue-pr-links">
      {!pulls.some((pr) => pr.state === 'OPEN') && (
        <span className="issue-empty-field">No open PR</span>
      )}
      {pulls.slice(0, visible).map(link)}
      {!!remaining.length && (
        <details>
          <summary>{remaining.length} more</summary>
          {remaining.map(link)}
        </details>
      )}
    </div>
  )
}
