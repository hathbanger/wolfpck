import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  BadgeCheck,
  BookOpen,
  ChevronDown,
  CircleCheck,
  CircleDot,
  Clock3,
  FileCode2,
  GitMerge,
  GitBranch,
  GitPullRequest,
  GitPullRequestClosed,
  ListFilter,
  MessageCircle,
  MessagesSquare,
  RefreshCw,
  UserRound,
} from 'lucide-react'
import { RightSidebar } from '../RightSidebar'
import { api, type Row } from '../cards'
import { Button } from '../Button'
import { displayTime } from '../display-time'
import {
  githubItemLink,
  sentryItemLink,
} from '../../runtime/toolkit/evidence-url'
import { message } from './useAgentApps'
import { PullRequestChecks } from './PullRequestChecks'
import { Markdown } from '../RepositoryIssueDetail'
import { readIssueDescription, type IssueDescription } from './item-description'
import './item-drawer.css'

const readable = (value: string) => value.toLowerCase().replaceAll('_', ' ')
const titleCase = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1)

function Disclosure({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <details className="item-disclosure">
      <summary>
        {title}
        <ChevronDown size={14} />
      </summary>
      {children}
    </details>
  )
}
function ReviewThreads({
  tracking,
  url,
  openLink,
  discuss,
}: {
  tracking: Row
  url: string
  openLink: (url: string) => void
  discuss: (url: string) => void
}) {
  const threads: Row[] = tracking.threadExamples ?? []
  const count = tracking.threads
  return (
    <section className="item-review" aria-label="Code review">
      <div className="item-section-heading">
        <MessagesSquare />
        <h3>Code review</h3>
        {count != null && (
          <span className={count > 0 ? 'item-open-count' : ''}>
            {count} unresolved
          </span>
        )}
      </div>
      {tracking.review && (
        <p className="item-review-decision">
          <BadgeCheck size={14} />
          {titleCase(readable(tracking.review))}
        </p>
      )}
      {threads.map((t) => (
        <article key={t.url} className="item-review-card">
          <button
            className="review-location"
            onClick={() => openLink(t.url)}
            title={t.path || 'Open review thread'}
          >
            <FileCode2 size={15} />
            <span>
              {t.path?.split('/').pop() || 'Review thread'}
              {t.line && <b>:{t.line}</b>}
            </span>
            <ArrowUpRight size={14} />
          </button>
          <div className="review-comment">
            <div className="review-by">
              {t.author && <strong>@{t.author}</strong>}
              {t.severity && <span>{titleCase(t.severity)} severity</span>}
              {t.outdated && <span>Outdated diff</span>}
              <button
                className="review-discuss"
                onClick={() => discuss(t.url)}
                title="Discuss this thread"
                aria-label="Discuss this thread"
              >
                <MessageCircle size={14} />
              </button>
            </div>
            {t.excerpt && <p>{t.excerpt}</p>}
            {t.suggestion && (
              <Disclosure title="Suggested fix">
                <p>{t.suggestion}</p>
              </Disclosure>
            )}
          </div>
        </article>
      ))}
      {count === 0 && (
        <p className="item-hint">
          <CircleCheck size={14} />
          No unresolved conversations
        </p>
      )}
      {count == null && (
        <p className="item-hint">Review thread data is unavailable.</p>
      )}
      {count > threads.length && (
        <button
          className="item-text-control"
          onClick={() => openLink(url + '/files')}
        >
          View all {count} threads on GitHub
          <ArrowUpRight size={13} />
        </button>
      )}
    </section>
  )
}

export function ItemDrawer({
  pack,
  thread,
  url,
  close,
  discuss,
}: {
  pack: string
  thread: string
  url: string
  close: () => void
  discuss: (url: string) => void
}) {
  const [record, setRecord] = useState<Row | null>(null)
  const [error, setError] = useState(''),
    [loading, setLoading] = useState(true)
  const [revision, reload] = useState(0),
    back = useRef<HTMLButtonElement>(null)
  const github = githubItemLink(url),
    sentry = sentryItemLink(url)
  const kind = record?.kind || github?.kind || 'Sentry issue'
  const name = kind === 'PR' ? 'Pull request' : kind
  const identifier = github ? '#' + github.number : sentry?.id
  const label = name + ' ' + identifier
  useEffect(() => {
    back.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    let live = true
    setLoading(true)
    setError('')
    api
      .command('appsItemDetail', { pack, thread, url, refresh: revision > 0 })
      .then((data) => {
        if (live) setRecord(data)
      })
      .catch((e) => {
        if (live) {
          setError(message(e))
          setRecord(null)
        }
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [pack, thread, url, revision])
  const [description, setDescription] = useState<IssueDescription>()
  useEffect(() => {
    if (record?.kind !== 'Issue') return
    let live = true
    void readIssueDescription(pack, record.url, (name, args) =>
      api.command(name, args),
    ).then((next) => {
      if (live) setDescription(next)
    })
    return () => {
      live = false
    }
  }, [pack, record])
  function openLink(link: string) {
    void api
      .command('openEvidenceLink', { url: link })
      .catch((e) => setError(message(e)))
  }
  const tracking = record?.tracking
  const state = readable(record?.state || 'observed')
  const status = state === 'open' && tracking?.draft ? 'draft' : state
  const Icon =
    kind === 'PR'
      ? state === 'merged'
        ? GitMerge
        : state === 'closed'
          ? GitPullRequestClosed
          : GitPullRequest
      : state === 'closed' || state === 'resolved'
        ? CircleCheck
        : CircleDot
  const facts = [
    ['Assignees', tracking?.assignees?.join(', ')],

    ['Reviews', kind === 'PR' ? tracking?.reviews : undefined],
    ['Linked PRs', tracking?.linked?.join(', ')],
    ['Labels', record?.labels?.join(', ')],
    ['Last seen', record?.lastSeen && displayTime(record.lastSeen)],
    ['Updated', record?.updated && displayTime(record.updated)],
  ].filter(([, value]) => value != null && value !== '')
  // Issues read top to bottom like GitHub, with the actions under the title.
  const issue = record?.kind === 'Issue'
  const shown = description?.url === record?.url ? description : undefined
  const actions = (
    <>
      <Button variant="default" onClick={() => discuss(url)}>
        <MessageCircle size={14} />
        Discuss in chat
      </Button>
      <Button
        onClick={() => openLink(url)}
        aria-label={'Open on ' + (github ? 'GitHub' : 'Sentry')}
      >
        <span className="item-provider-prefix">Open on </span>
        {github ? 'GitHub' : 'Sentry'} <ArrowUpRight size={13} />
      </Button>
    </>
  )
  return (
    <RightSidebar
      label={label + ' details'}
      className="agent-app-sidebar item-drawer"
      close={close}
    >
      <header className="item-topbar">
        <button
          ref={back}
          onClick={close}
          className="app-icon-button"
          aria-label="Back to conversation"
        >
          <ArrowLeft />
        </button>
        <strong>
          {name} <span>{identifier}</span>
        </strong>
        <button
          disabled={loading}
          className="app-icon-button"
          aria-label="Refresh item"
          title="Refresh item"
          onClick={() => reload((n) => n + 1)}
        >
          <RefreshCw className={loading ? 'item-refreshing' : ''} />
        </button>
      </header>
      <div className="item-detail-body" aria-busy={loading}>
        {record && (
          <>
            <section className="item-hero" aria-label="Overview">
              <div className="item-repo">
                <BookOpen size={13} />
                <span>{github?.repo || record.project || sentry?.host}</span>
              </div>
              <h2>{record.title}</h2>
              <div className="item-byline">
                <span className="item-status" data-state={status}>
                  <Icon size={13} />
                  {titleCase(status)}
                </span>
                {record.author?.login && (
                  <span className="item-author">
                    <UserRound size={12} />@{record.author.login}
                    {record.author.type === 'Bot' && ' · Bot'}
                  </span>
                )}
              </div>
              {issue && <div className="item-actions">{actions}</div>}
              {github && <div className="item-pr-facts">
                {kind === 'PR' && <span><GitBranch size={13}/>{record.baseBranch ? <>Into <b>{record.baseBranch}</b></> : 'Target branch unavailable'}</span>}
                <span><MessageCircle size={13}/>{record.totalComments != null ? record.totalComments + (record.totalComments === 1 ? ' comment' : ' comments') : 'Comment count unavailable'}</span>
              </div>}
              {!issue && record.summary &&
                (kind === 'PR' && tracking ? (
                  <Disclosure title="Description">
                    <p>{record.summary}</p>
                  </Disclosure>
                ) : (
                  <p>{record.summary}</p>
                ))}
            </section>
            <div className="item-content">
              {issue && (
                <section className="item-description" aria-label="Description">
                  {!shown ? (
                    <p className="item-hint" role="status">
                      Loading description…
                    </p>
                  ) : 'unavailable' in shown ? (
                    <>
                      {record.summary && <p>{record.summary}</p>}
                      <p className="item-hint">
                        The full description could not be loaded here. Open it
                        on GitHub.
                      </p>
                    </>
                  ) : shown.body ? (
                    <Markdown
                      text={shown.body}
                      url={record.url}
                      onError={setError}
                    />
                  ) : (
                    <p className="item-hint">No description</p>
                  )}
                </section>
              )}
              {kind === 'PR' && tracking && (
                <>
                  <PullRequestChecks
                    checks={tracking.checks ?? []}
                    coverage={tracking.coverage}
                    openLink={openLink}
                  />
                  <ReviewThreads
                    tracking={tracking}
                    discuss={discuss}
                    url={record.url}
                    openLink={openLink}
                  />
                </>
              )}
              {!!facts.length && (
                <details
                  className="item-metadata"
                  open={kind !== 'PR' || !tracking}
                >
                  <summary>
                    <ListFilter size={16} />
                    Details
                    <ChevronDown size={14} />
                  </summary>
                  <dl>
                    {facts.map(([key, value]) => (
                      <div key={key}>
                        <dt>{key}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
              <small className="item-checked">
                <Clock3 size={12} />
                {record.cached ? 'Last observed' : 'Checked'}{' '}
                {displayTime(record.checked)}
              </small>
            </div>
          </>
        )}
        {loading && !record && (
          <p className="item-loading" role="status">
            <RefreshCw size={16} className="item-refreshing" />
            Reading {label}…
          </p>
        )}
        {error && (
          <p className="item-error" role="alert">
            {error}
          </p>
        )}
      </div>
      {!issue && <footer className="item-footer">{actions}</footer>}
    </RightSidebar>
  )
}
