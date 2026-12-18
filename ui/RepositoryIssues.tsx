import { startVisibleInterval } from './visible-interval'
import { useEffect, useRef, useState } from 'react'
import { deploymentDrainMessage } from '../runtime/deployment-maintenance'
import {
  ArrowUpRight,
  ChevronLeft,
  CircleCheck,
  Milestone,
  UserRound,
  Plus,
  Search,
  ChevronRight,
  CircleDot,
  GitFork,
  MessageSquare,
  RefreshCw,
} from 'lucide-react'
import {
  RepositoryIssueDetail,
  issueError,
  type IssueAgent,
  type IssueDrafts,
  type IssueLocation,
  type IssueTarget,
} from './RepositoryIssueDetail'
import type {
  IssueFilters,
  IssuePage,
  IssueRemote,
} from '../runtime/repository-issues'
import { api, serverUnreachableMessage } from './api'
import { IssuePullLinks } from './IssuePullLinks'
import './repository-issues.css'

export function useIssueRemote(pack: string, home: string) {
  const [saved, setSaved] = useState<{
    pack: string
    home: string
    remote: IssueRemote | null
  }>({ pack, home, remote: null })
  const [revision, setRevision] = useState(0)
  const sameWorkspace = saved.pack === pack && saved.home === home
  if (!sameWorkspace) setSaved({ pack, home, remote: null })
  useEffect(() => {
    if (!pack || !home) return
    let live = true,
      checking = false
    function record(remote: IssueRemote | null) {
      if (!live) return
      setSaved(previous => previous.pack === pack && previous.home === home
        ? { pack, home, remote }
        : previous)
    }
    async function check(fresh = false) {
      if (checking) return
      checking = true
      try {
        const remote: IssueRemote | null = await api.command('issueRemote', {
          pack,
          ...(fresh ? { fresh: true } : {}),
        })
        record(remote)
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        // The last remote keeps the current Issues view and draft mounted until
        // the connection can verify the same workspace again.
        if (message !== deploymentDrainMessage && message !== serverUnreachableMessage &&
            !/^Runtime (?:unavailable|restarted|disconnected)\b/.test(message)) record(null)
      } finally {
        checking = false
      }
    }
    void check(true)
    const stopPolling = startVisibleInterval(check, 30000, { refreshOnWake: true, pack })
    return () => {
      live = false
      stopPolling()
    }
  }, [pack, home, revision])
  return {
    remote: sameWorkspace ? saved.remote : null,
    refresh: () => setRevision((r) => r + 1),
  }
}
const date = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
})
function age(stamp: string) {
  const days = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(stamp)) / 86400000),
  )
  return days === 0
    ? '<1 day'
    : days === 1
      ? '1 day'
      : days.toLocaleString() + ' days'
}
type Position = { after: string | null; offset: number }
const first: Position = { after: null, offset: 0 }

export function RepositoryIssues({
  pack,
  home,
  remote,
  refreshRemote,
  agents,
  chat,
}: {
  pack: string
  home: string
  remote: IssueRemote | null
  agents: IssueAgent[]
  chat: (thread: string, event?: string) => void
  refreshRemote: () => void
}) {
  const repository = remote?.repository
  const defaults: IssueFilters = {
    sort: 'oldest',
    state: 'open',
    text: '',
    label: '',
    assignee: '',
    size: 25,
  }
  const [filters, setFilters] = useState(defaults)
  const [text, setText] = useState(''),
    [label, setLabel] = useState(''),
    [assignee, setAssignee] = useState('')
  const [view, setView] = useState<number | 'new' | 'list'>('list')
  const listPane = useRef<HTMLDivElement>(null),
    detailPane = useRef<HTMLElement>(null)
  const drafts = useRef<IssueDrafts>(new Map())
  const trigger = useRef<HTMLElement | null>(null)
  const [writing, setWriting] = useState(false)
  function target(number: number | 'new'): IssueTarget | undefined {
    return home && remote?.name && repository
      ? { pack, home, remote: remote.name, repository, number }
      : undefined
  }
  useEffect(() => {
    if (!home || !remote?.name || !repository || !api.maintenanceStorage) return
    try {
      const location: IssueLocation | null = api.maintenanceStorage('readIssueLocation', {
        pack, home, remote: remote.name, repository,
      })
      if (location && typeof location.number === 'number') setView(location.number)
    } catch (error) {
      setLinkError(issueError(error))
    }
  }, [pack, home, remote?.name, repository])
  function clearLocation() {
    if (!api.maintenanceStorage || view === 'list') return
    const address = target(view)
    if (!address) return
    const location: IssueLocation | null = api.maintenanceStorage('readIssueLocation', address)
    if (location?.number === view)
      api.maintenanceStorage('clearIssueLocation', { ...address, edit: location.edit })
  }
  function apply(change: Partial<IssueFilters>) {
    setFilters((f) => ({ ...f, ...change }))
    move([first])
  }
  function show(n: number | 'new') {
    if (writing) return
    if (
      document.activeElement instanceof HTMLElement &&
      listPane.current?.contains(document.activeElement)
    )
      trigger.current = document.activeElement
    setView(n)
  }
  function back() {
    if (writing) return
    try { clearLocation() } catch (error) { setLinkError(issueError(error)) }
    setView('list')
    requestAnimationFrame(() => {
      const target = trigger.current?.isConnected
        ? trigger.current
        : listPane.current
      target?.focus({ preventScroll: true })
      if (target?.closest('.issue-list'))
        target.scrollIntoView({ block: 'nearest' })
    })
  }
  useEffect(() => {
    if (view === 'list') return
    detailPane.current?.scrollTo({ top: 0 })
    if (listPane.current?.clientWidth)
      listPane.current
        .querySelector('.issue-list li[data-selected=true]')
        ?.scrollIntoView({ block: 'nearest' })
    // The new-issue form focuses its title input.
    if (view !== 'new') detailPane.current?.focus({ preventScroll: true })
  }, [view])
  const [pages, setPages] = useState<Position[]>([first])
  const [version, setVersion] = useState(0)
  const [loaded, setLoaded] = useState<{
    key: string
    page?: IssuePage
    error?: string
  }>()
  const [linkError, setLinkError] = useState('')
  const { after, offset } = pages[pages.length - 1]
  const key = JSON.stringify([pack, repository, filters, after, version])
  useEffect(() => {
    if (!repository) return
    let current = true
    api
      .command('repositoryIssues', {
        pack,
        repository,
        ...filters,
        cursor: after,
      })
      .then((page: IssuePage) => {
        if (current) setLoaded({ key, page })
      })
      .catch((e: unknown) => {
        if (current) setLoaded({ key, error: issueError(e) })
      })
    return () => {
      current = false
    }
  }, [key])
  const current = loaded?.key === key ? loaded : undefined
  const page = current?.page
  const hasNext =
    !!page?.next && !(page.searchLimited && offset + page.issues.length >= 1000)
  function move(next: Position[]) {
    setPages(next)
    setView('list')
    listPane.current?.scrollTo({ top: 0 })
  }
  const open = (url: string) => {
    setLinkError('')
    void api
      .command('openRepositoryLink', { url })
      .catch((e) => setLinkError(issueError(e)))
  }
  function pagination(label: string) {
    return (
      <nav className="issue-pages" aria-label={label}>
        <button
          type="button"
          aria-label="Previous page"
          disabled={pages.length === 1}
          onClick={() => move(pages.slice(0, -1))}
        >
          <ChevronLeft size={16} />
        </button>
        <span>Page {pages.length}</span>
        <button
          type="button"
          aria-label="Next page"
          disabled={!hasNext}
          onClick={() => {
            if (page?.next && hasNext)
              move([
                ...pages,
                { after: page.next, offset: offset + page.issues.length },
              ])
          }}
        >
          <ChevronRight size={16} />
        </button>
      </nav>
    )
  }
  const selected = repository && view !== 'list'
  return (
    <div
      className={'issue-workspace' + (selected ? ' has-selection' : '')}
      onKeyDown={(e) => {
        if (
          selected &&
          e.key === 'Escape' &&
          !e.defaultPrevented &&
          !e.nativeEvent.isComposing &&
          !(
            e.target instanceof HTMLElement &&
            e.target.closest('input,textarea,select,[contenteditable=true]')
          )
        ) {
          e.stopPropagation()
          back()
        }
      }}
    >
      <div
        className="issue-list-pane"
        ref={listPane}
        tabIndex={-1}
        inert={writing}
      >
        <article
          className="repository-issues issue-board"
          aria-label="Repository issues"
        >
          <header className="issue-heading">
            <div>
              {repository && (
                <button
                  className="issue-repo"
                  onClick={() =>
                    open(
                      'https://github.com/' +
                        (page?.repository ?? repository) +
                        '/issues',
                    )
                  }
                >
                  <GitFork size={14} />
                  {page?.repository ?? repository}
                  <ArrowUpRight size={13} />
                </button>
              )}
              <h2>
                {filters.state === 'open'
                  ? 'Open issues'
                  : filters.state === 'closed'
                    ? 'Closed issues'
                    : 'All issues'}{' '}
                {page?.enabled && <span>{page.total.toLocaleString()}</span>}
              </h2>
            </div>
            {repository && (
              <div className="issue-actions">
                {page?.enabled && (
                  <button className="issue-primary" onClick={() => show('new')}>
                    <Plus size={15} />
                    New issue
                  </button>
                )}
                <button
                  className="issue-refresh"
                  onClick={() => {
                    refreshRemote()
                    move([first])
                    setVersion((v) => v + 1)
                  }}
                >
                  <RefreshCw size={15} />
                  Refresh
                </button>
              </div>
            )}
          </header>
          {linkError && <p role="alert">{linkError}</p>}
          {!repository ? (
            <p>
              {remote
                ? 'This Git remote has no connected issue tracker. Wolfpack can list issues from a GitHub.com remote.'
                : 'This homebase has no connected Git remote.'}
            </p>
          ) : (
            <>
              <form
                className="issue-search"
                onSubmit={(e) => {
                  e.preventDefault()
                  const direct = /^#([1-9]\d{0,8})$/.exec(text.trim())
                  if (direct) {
                    show(Number(direct[1]))
                    return
                  }
                  apply({
                    text: text.trim(),
                    label: label.trim(),
                    assignee: assignee.trim(),
                  })
                }}
              >
                <label className="issue-query">
                  <Search size={16} />
                  <input
                    aria-label="Search issues"
                    placeholder="Search issues or jump to #number"
                    maxLength={180}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                  />
                </label>
                <input
                  aria-label="Filter by label"
                  placeholder="Label"
                  maxLength={100}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
                <input
                  list="issue-assignees"
                  aria-label="Filter by assignee"
                  placeholder="Assignee"
                  maxLength={100}
                  value={assignee}
                  onChange={(e) => setAssignee(e.target.value)}
                />
                <datalist id="issue-assignees">
                  <option value="@me">Assigned to me</option>
                  <option value="unassigned">Unassigned</option>
                </datalist>
                <button className="issue-outline" type="submit">
                  Search
                </button>
                {(filters.text || filters.label || filters.assignee) && (
                  <button
                    className="issue-outline"
                    type="button"
                    onClick={() => {
                      setText('')
                      setLabel('')
                      setAssignee('')
                      apply({ text: '', label: '', assignee: '' })
                    }}
                  >
                    Clear filters
                  </button>
                )}
              </form>
              <div className="issue-toolbar">
                <div className="issue-status-tabs" aria-label="Issue state">
                  {(['open', 'closed', 'all'] as const).map((state) => (
                    <button
                      key={state}
                      aria-pressed={filters.state === state}
                      onClick={() => apply({ state })}
                    >
                      {state[0].toUpperCase() + state.slice(1)}
                    </button>
                  ))}
                </div>
                <div className="issue-selects">
                  <label>
                    Sort by{' '}
                    <select
                      aria-label="Issue order"
                      value={filters.sort}
                      onChange={(e) =>
                        apply({ sort: e.target.value as IssueFilters['sort'] })
                      }
                    >
                      <option value="oldest">Oldest first</option>
                      <option value="newest">Newest first</option>
                      <option value="updated">Recently updated</option>
                      <option value="comments">Most discussed</option>
                    </select>
                  </label>
                  <label>
                    Per page{' '}
                    <select
                      aria-label="Issues per page"
                      value={filters.size}
                      onChange={(e) =>
                        apply({
                          size: Number(e.target.value) as IssueFilters['size'],
                        })
                      }
                    >
                      {[25, 50, 100].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {pagination('Issue pagination')}
              </div>
              {current?.error ? (
                <div role="alert" className="issue-feedback">
                  {current.error}{' '}
                  <button
                    onClick={() => {
                      refreshRemote()
                      setVersion((v) => v + 1)
                    }}
                  >
                    Retry
                  </button>
                </div>
              ) : !page ? (
                <p className="issue-feedback" role="status">
                  Loading issues…
                </p>
              ) : !page.enabled ? (
                <p className="issue-feedback">
                  Issues are disabled for this repository.
                </p>
              ) : !page.issues.length ? (
                <p className="issue-feedback">
                  {pages.length === 1
                    ? 'No issues match this view.'
                    : 'There are no more issues on this page.'}
                </p>
              ) : (
                <>
                  {page.searchLimited && (
                    <p className="issue-kicker">
                      GitHub search returns the first 1,000 matches. Narrow your
                      filters to see more.
                    </p>
                  )}
                  <div className="issue-columns">
                    <span role="status">
                      {(offset + 1).toLocaleString()}–
                      {(offset + page.issues.length).toLocaleString()} of{' '}
                      {page.total.toLocaleString()}
                    </span>
                  </div>
                  <div className="issue-grid-head" aria-hidden="true">
                    <span>Issue</span>
                    <span>Assignees</span>
                    <span>Linked PRs</span>
                    <span>Activity</span>
                  </div>
                  <ul className="issue-list">
                    {page.issues.map((issue) => {
                      const StateIcon =
                        issue.state === 'OPEN' ? CircleDot : CircleCheck
                      const opened = date.format(new Date(issue.createdAt)),
                        updated = date.format(new Date(issue.updatedAt))
                      return (
                        <li
                          key={issue.number}
                          data-selected={view === issue.number}
                        >
                          <div className="issue-summary">
                            <StateIcon
                              className={
                                'issue-open-icon ' + issue.state.toLowerCase()
                              }
                              size={16}
                              aria-label={
                                issue.state === 'OPEN'
                                  ? 'Open issue'
                                  : 'Closed issue'
                              }
                            />
                            <div className="issue-content">
                              <button
                                className="issue-title"
                                aria-controls={
                                  view === issue.number
                                    ? 'repository-issue-inspector'
                                    : undefined
                                }
                                aria-expanded={view === issue.number}
                                onClick={() => show(issue.number)}
                              >
                                {issue.title}
                              </button>
                              <div className="issue-meta">
                                <span>#{issue.number}</span>
                                <span title={'Opened ' + opened}>
                                  Opened {age(issue.createdAt)} ago
                                </span>
                                {issue.author && (
                                  <span>by @{issue.author.login}</span>
                                )}
                                {issue.milestone && (
                                  <span title="Milestone">
                                    <Milestone size={12} />
                                    {issue.milestone.title}
                                  </span>
                                )}
                              </div>
                              {!!issue.labels.nodes.length && (
                                <div className="issue-labels">
                                  {issue.labels.nodes.map((l) => (
                                    <button
                                      key={l.name}
                                      title={'Filter by ' + l.name}
                                      onClick={() => {
                                        setLabel(l.name)
                                        apply({ label: l.name })
                                      }}
                                    >
                                      {l.name}
                                    </button>
                                  ))}
                                  {issue.labels.totalCount >
                                    issue.labels.nodes.length && (
                                    <span>
                                      +
                                      {issue.labels.totalCount -
                                        issue.labels.nodes.length}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                          <div
                            className="issue-row-assignees issue-cell"
                            aria-label="Assignees"
                          >
                            <span
                              className="issue-inline-heading"
                              aria-hidden="true"
                            >
                              Assignees
                            </span>
                            {issue.assignees.nodes.length ? (
                              issue.assignees.nodes.map((a) => (
                                <span className="issue-person" key={a.login}>
                                  <UserRound size={12} />@{a.login}
                                </span>
                              ))
                            ) : (
                              <span className="issue-empty-field">
                                Unassigned
                              </span>
                            )}
                          </div>
                          <div
                            className="issue-row-prs issue-cell"
                            aria-label="Linked pull requests"
                          >
                            <span
                              className="issue-inline-heading"
                              aria-hidden="true"
                            >
                              Linked PRs
                            </span>
                            <IssuePullLinks
                              pulls={issue.linkedPulls}
                              repository={page.repository}
                              onError={(e) => setLinkError(issueError(e))}
                            />
                          </div>
                          <div
                            className="issue-row-activity issue-cell"
                            aria-label="Activity"
                          >
                            <span
                              className="issue-inline-heading"
                              aria-hidden="true"
                            >
                              Activity
                            </span>
                            <time
                              dateTime={issue.updatedAt}
                              title={'Last updated ' + updated}
                            >
                              {updated}
                            </time>
                            <span className="issue-comments-count">
                              <MessageSquare size={12} />
                              {issue.comments.totalCount}{' '}
                              {issue.comments.totalCount === 1
                                ? 'comment'
                                : 'comments'}
                            </span>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                  {(hasNext || pages.length > 1) && (
                    <footer>{pagination('Bottom issue pagination')}</footer>
                  )}
                </>
              )}
            </>
          )}
        </article>
      </div>
      {repository && view !== 'list' && (
        <aside
          className="issue-inspector"
          id="repository-issue-inspector"
          ref={detailPane}
          tabIndex={-1}
          aria-label={view === 'new' ? 'Create issue' : 'Issue #' + view}
        >
          <RepositoryIssueDetail
            key={view}
            pack={pack}
            repository={repository}
            number={view}
            target={target(view)}
            agents={agents}
            chat={chat}
            back={back}
            show={show}
            changed={() => setVersion((v) => v + 1)}
            drafts={drafts.current}
            onWriting={setWriting}
          />
        </aside>
      )}
    </div>
  )
}
