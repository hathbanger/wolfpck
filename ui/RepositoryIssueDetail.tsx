import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { X, ArrowUpRight, Copy, Send } from 'lucide-react'
import type { IssueDetail } from '../runtime/repository-issues'
import { api } from './cards'
import { copyText } from './clipboard'
import { IssuePullLinks } from './IssuePullLinks'
import { IssueOrganization, type OrganizationChange } from './IssueOrganization'

export type IssueAgent = { name: string; thread: string }
export const issueError = (e: unknown) =>
  String(e instanceof Error ? e.message : e)
const stamp = (s: string) =>
  new Date(s).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
const displayBody = (text: string) =>
  text.replace(/\n*<!-- wolfpack:[a-f0-9-]+ -->\s*$/, '')
export function Markdown({
  text,
  url,
  onError,
}: {
  text: string
  url: string
  onError: (e: string) => void
}) {
  function open(href: string) {
    try {
      const target = new URL(href, url)
      void api
        .command('openDocumentLink', { url: target.href })
        .catch((e) => onError(issueError(e)))
    } catch {
      onError('This link is unavailable.')
    }
  }
  return (
    <div className="issue-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          img: ({ src, alt }) =>
            typeof src === 'string' ? (
              <a
                href={src}
                onClick={(e) => {
                  e.preventDefault()
                  open(src)
                }}
              >
                {alt || 'Open image'} ↗
              </a>
            ) : (
              <em>{alt}</em>
            ),
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(event) => {
                event.preventDefault()
                if (href) open(href)
              }}
            >
              {children}
            </a>
          ),
        }}
      >
        {displayBody(text)}
      </ReactMarkdown>
    </div>
  )
}
type Editor = 'view' | 'edit' | 'send' | 'organize'
type IssueDraft = {
  title: string
  body: string
  comment: string
  instruction: string
  thread: string
  editor: Editor
  revision: string
}
export type IssueTarget = { pack: string; home: string; remote: string; repository: string; number: number | 'new' }
export type IssueLocation = Omit<IssueTarget, 'pack'> & { edit: string }
export type IssueDrafts = Map<number | 'new', IssueDraft>
function hasIssueDraft(draft: IssueDraft): boolean {
  return !!(draft.comment || draft.instruction || draft.editor === 'edit' && (draft.title || draft.body))
}
type Props = {
  drafts: IssueDrafts
  pack: string
  repository: string
  number: number | 'new'
  target?: IssueTarget
  agents: IssueAgent[]
  back: () => void
  onWriting: (writing: boolean) => void
  changed: () => void
  show: (n: number) => void
  chat: (thread: string, event?: string) => void
}
export function RepositoryIssueDetail({
  pack,
  repository,
  number,
  target,
  agents,
  back,
  changed,
  onWriting,
  drafts,
  show,
  chat,
}: Props) {
  const draft = drafts.get(number)
  const [issue, setIssue] = useState<IssueDetail>()
  const [error, setError] = useState(''),
    [notice, setNotice] = useState('')
  const [editor, setEditor] = useState<Editor>(
    draft?.editor ?? (number === 'new' ? 'edit' : 'view'),
  )
  const [title, setTitle] = useState(draft?.title ?? ''),
    [body, setBody] = useState(draft?.body ?? ''),
    [comment, setComment] = useState(draft?.comment ?? '')
  const [thread, setThread] = useState(
      draft?.thread ?? agents[0]?.thread ?? '',
    ),
    [instruction, setInstruction] = useState(draft?.instruction ?? '')
  const [busy, setBusy] = useState(false),
    [more, setMore] = useState(false),
    [reload, setReload] = useState(0)
  const [preview, setPreview] = useState(false)
  const live = useRef(true),
    pending = useRef(false),
    revision = useRef(draft?.revision ?? ''),
    receipt = useRef<{ input: string; id: string; target?: IssueTarget }>({ input: '', id: '' }),
    recovery = useRef(!draft),
    savedEdit = useRef<string | undefined>(undefined),
    latestDraft = useRef<IssueDraft | null>(draft ?? null),
    savedDraft = useRef<string | undefined>(undefined)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const home = target?.home, remote = target?.remote
  function checkpoint(next: IssueDraft | null) {
    const value = next && hasIssueDraft(next) ? next : null
    latestDraft.current = value
    if (value) drafts.set(number, value)
    else drafts.delete(number)
    if (!home || !remote || !issue || !api.maintenanceStorage) return
    const snapshot = JSON.stringify(value)
    if (snapshot === savedDraft.current) return
    const edit = crypto.randomUUID()
    api.maintenanceStorage('saveIssueRecovery', {
      pack, home, remote, repository, number, edit, draft: value,
    })
    savedEdit.current = edit
    savedDraft.current = snapshot
  }
  useLayoutEffect(() => {
    try { checkpoint({ title, body, comment, instruction, thread, editor, revision: revision.current }) }
    catch (e) { setError(issueError(e)) }
  }, [
    drafts,
    pack,
    home,
    remote,
    repository,
    number,
    title,
    body,
    comment,
    instruction,
    thread,
    editor,
    notice,
    issue,
  ])
  const url = 'https://github.com/' + repository + '/issues/' + number
  useEffect(() => {
    if (number === 'new') return
    let valid = true
    async function load() {
      try {
        const data: IssueDetail = await api.command('repositoryIssueDetail', {
          pack, repository, number, ...(home && remote ? { workspace: { home, remote } } : {}),
        })
        if (!valid) return
        if (recovery.current && home && remote && api.maintenanceStorage) {
          const connection = await api.connectionStatus?.(true)
          if (!valid) return
          const role = connection?.role
          if (connection?.url && (connection.state !== 'connected' || !role))
            throw Error('Wait for the paired server before restoring an issue.')
          const canSend = !role || role !== 'viewer'
          const canWrite = !role || role === 'admin' || role === 'operator'
          const canEdit = canWrite && data.viewerCanUpdate && !data.archived
          const canComment = canWrite && !data.archived && (!data.locked || data.viewerCanUpdate)
          const saved: { edit: string; draft: IssueDraft | null } | null = api.maintenanceStorage('readIssueDraft', {
            pack, home, remote, repository, number,
          })
          recovery.current = false
          if (saved?.draft) {
            const value = saved.draft
            const agentExists = agents.some(agent => agent.thread === value.thread)
            if (canEdit && value.editor === 'edit') {
              setTitle(value.title)
              setBody(value.body)
              revision.current = value.revision
              setEditor('edit')
            } else if (canSend && value.editor === 'send') {
              setEditor('send')
            }
            if (canComment) setComment(value.comment)
            if (canSend) {
              setInstruction(value.instruction)
              setThread(agentExists ? value.thread : '')
            }
          }
        }
        setIssue(data)
      } catch (e) {
        if (!valid) return
        setError(issueError(e))
      }
    }
    void load()
    return () => {
      valid = false
    }
  }, [pack, repository, number, home, remote, reload])
  function retry() {
    setError('')
    setReload((v) => v + 1)
  }
  const pendingKey = 'issue-request/' + pack + '/' + repository + '/' + number
  async function id(input: string) {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(input),
    )
    const fingerprint = Array.from(new Uint8Array(digest), (n) =>
      n.toString(16).padStart(2, '0'),
    ).join('')
    if (receipt.current.input !== fingerprint) {
      const saved = sessionStorage.getItem(pendingKey)?.split('/')
      const previousKey = saved?.[0] === fingerprint && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(saved[1])
        ? saved[1] : undefined
      const key = previousKey ?? crypto.randomUUID()
      if (!live.current) throw Error('The issue view closed before the request was sent.')
      if (target && api.maintenanceStorage) {
        // Commit the key before the RPC. Retrying the same payload can recover
        // an accepted write whose response never reached this window.
        const stored = api.maintenanceStorage('reserveIssueRequest', { ...target, fingerprint, key })
        receipt.current = { input: fingerprint, id: stored.key, target }
        return receipt.current.id
      }
      receipt.current = {
        input: fingerprint,
        id: key,
      }
      sessionStorage.setItem(pendingKey, fingerprint + '/' + receipt.current.id)
    }
    return receipt.current.id
  }
  function confirmed() {
    const { target: address, input: fingerprint, id: key } = receipt.current
    if (address && api.maintenanceStorage)
      api.maintenanceStorage('finishIssueRequest', { ...address, fingerprint, key })
    sessionStorage.removeItem(pendingKey)
    receipt.current = { input: '', id: '' }
  }
  async function perform(action: string, organization?: OrganizationChange) {
    if (pending.current) return
    const submittedRevision = revision.current
    pending.current = true
    onWriting(true)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (action === 'send') {
        if (!agents.some((a) => a.thread === thread))
          throw Error('Choose an active Pack agent.')
        const text = instruction.trim() + '\n\nGitHub issue: ' + url
        const key = await id(JSON.stringify([action, thread, text]))
        if (!live.current) return
        await api.command('message', { pack, thread, fresh: true, key, text })
        if (live.current) {
          const current = latestDraft.current
          if (current?.instruction === instruction && current.thread === thread) {
            checkpoint({ ...current, instruction: '', editor: 'view' })
            if (!latestDraft.current && target && savedEdit.current && api.maintenanceStorage)
              api.maintenanceStorage('clearIssueLocation', { ...target, edit: savedEdit.current })
          }
          confirmed()
          chat(thread)
        }
        return
      }
      const args = {
        pack,
        repository,
        action,
        ...organization,
        ...(typeof number === 'number' ? { number } : {}),
        ...(action === 'edit' || action === 'create'
          ? { title: title.trim(), body }
          : {}),
        ...(action === 'comment' ? { body: comment.trim() } : {}),
        ...(action === 'edit' ? { updated: submittedRevision }
          : ['close', 'reopen', 'organize'].includes(action) ? { updated: issue?.updatedAt } : {}),
      }
      const request = await id(JSON.stringify(args))
      if (!live.current) return
      const result = await api.command('repositoryIssueAction', { ...args, request })
      if (!live.current) return
      if (action === 'create') {
        confirmed()
        changed()
        drafts.delete(number)
        show(result.number)
        return
      }
      const current = latestDraft.current
      if (action === 'comment' && current?.comment === comment) {
        checkpoint({ ...current, comment: '' })
        setComment('')
      } else if (action === 'edit' && current && current.title === title &&
          current.body === body && current.revision === submittedRevision) {
        checkpoint({ ...current, title: '', body: '', revision: '', editor: 'view' })
        setTitle('')
        setBody('')
        revision.current = ''
        setEditor('view')
      }
      confirmed()
      changed()
      setNotice(
        action === 'comment'
          ? 'Comment posted on GitHub.'
          : action === 'edit' || action === 'organize'
            ? 'Changes saved on GitHub.'
            : action === 'close'
              ? 'Issue closed.'
              : 'Issue reopened.',
      )
      setIssue(undefined)
      setReload((v) => v + 1)
    } catch (e) {
      if (live.current) setError(issueError(e))
    } finally {
      pending.current = false
      onWriting(false)
      if (live.current) setBusy(false)
    }
  }
  async function moreComments() {
    const cursor = issue?.comments.pageInfo.endCursor
    if (!cursor || more || busy) return
    setMore(true)
    setError('')
    try {
      const data: IssueDetail = await api.command('repositoryIssueDetail', {
        pack,
        repository,
        number,
        cursor,
      })
      if (live.current)
        setIssue((prev) => {
          if (!prev || prev.comments.pageInfo.endCursor !== cursor) return prev
          const seen = new Set(prev.comments.nodes.map((c) => c.id))
          return {
            ...prev,
            comments: {
              ...data.comments,
              nodes: [
                ...prev.comments.nodes,
                ...data.comments.nodes.filter((c) => !seen.has(c.id)),
              ],
            },
          }
        })
    } catch (e) {
      if (live.current) setError(issueError(e))
    } finally {
      if (live.current) setMore(false)
    }
  }
  function edit() {
    if (issue) {
      setTitle(issue.title)
      setBody(displayBody(issue.body))
      revision.current = issue.updatedAt
    }
    setPreview(false)
    setError('')
    setEditor('edit')
  }
  return (
    <article
      className="repository-issues issue-reader"
      aria-label={number === 'new' ? 'New issue' : 'Issue details'}
    >
      <div className="issue-reader-bar">
        <div className="issue-kicker">
          {repository}
          {number !== 'new' && ' / #' + number}
        </div>
        <button
          className="issue-dismiss"
          aria-label="Close issue details"
          title="Close issue details (Esc)"
          disabled={busy}
          onClick={back}
        >
          <X size={18} />
        </button>
      </div>
      {error && (
        <div role="alert" className="issue-alert">
          {error}{' '}
          {number !== 'new' && (
            <button disabled={busy} onClick={retry}>
              Refresh issue
            </button>
          )}
        </div>
      )}
      {notice && (
        <p role="status" className="issue-notice">
          {notice}
        </p>
      )}
      {editor === 'edit' ? (
        <form
          className="issue-form"
          onSubmit={(e) => {
            e.preventDefault()
            void perform(number === 'new' ? 'create' : 'edit')
          }}
        >
          <h2>{number === 'new' ? 'New issue' : 'Edit issue'}</h2>
          {issue && issue.updatedAt !== revision.current && (
            <details className="issue-box">
              <summary>Review the newer GitHub version</summary>
              <strong>{issue.title}</strong>
              <Markdown text={issue.body} url={url} onError={setError} />
              <button
                type="button"
                className="issue-outline"
                onClick={() => {
                  revision.current = issue.updatedAt
                  setNotice(
                    'Your draft now uses the displayed GitHub revision.',
                  )
                }}
              >
                Keep my draft against this version
              </button>
            </details>
          )}
          <label>
            Title
            <input
              autoFocus
              required
              maxLength={256}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label htmlFor="issue-body">Description</label>
          <button
            type="button"
            className="issue-outline"
            onClick={() => setPreview(!preview)}
          >
            {preview ? 'Write Markdown' : 'Preview Markdown'}
          </button>
          {preview ? (
            <Markdown
              text={body || 'No description.'}
              url={url}
              onError={setError}
            />
          ) : (
            <textarea
              id="issue-body"
              rows={11}
              maxLength={65000}
              placeholder="Describe the issue in Markdown…"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          )}
          <div className="issue-actions">
            <button
              className="issue-primary"
              disabled={
                busy || !title.trim() || (number === 'new' && !body.trim())
              }
            >
              {number === 'new' ? 'Create issue' : 'Save changes'}
            </button>
            <button
              type="button"
              className="issue-outline"
              disabled={busy}
              onClick={() => {
                if (number === 'new') {
                  drafts.delete(number)
                  back()
                } else {
                  setEditor('view')
                }
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : issue ? (
        <>
          <header className="issue-detail-head">
            <h2>{issue.title}</h2>
            <div className="issue-byline">
              <b className={'issue-state ' + issue.state.toLowerCase()}>
                {issue.state === 'OPEN' ? 'Open' : 'Closed'}
              </b>
              <span>
                {issue.author ? '@' + issue.author.login : 'Deleted user'}{' '}
                opened {stamp(issue.createdAt)}
              </span>
              <span>Updated {stamp(issue.updatedAt)}</span>
            </div>
          </header>
          <div className="issue-actions">
            <button
              className="issue-primary"
              disabled={!agents.length || busy}
              onClick={() => {
                setEditor(editor === 'send' ? 'view' : 'send')
                setError('')
              }}
            >
              <Send size={14} /> Send to Pack
            </button>
            <button
              className="issue-outline"
              onClick={() =>
                void api
                  .command('openRepositoryLink', { url })
                  .catch((e) => setError(issueError(e)))
              }
            >
              GitHub <ArrowUpRight size={14} />
            </button>
            <button
              className="issue-outline"
              type="button"
              onClick={async () => {
                setNotice('')
                try {
                  await copyText(url)
                  setNotice('Issue link copied.')
                } catch {
                  setNotice('Couldn’t copy the issue link. Try again.')
                }
              }}
            >
              <Copy size={14} aria-hidden="true" />
              {notice === 'Issue link copied.' ? 'Copied' : 'Copy link'}
            </button>
            {!issue.archived &&
              (issue.viewerCanAssign ||
                issue.viewerCanLabel ||
                issue.viewerCanSetMilestone) && (
                <button
                  className="issue-outline"
                  disabled={busy}
                  onClick={() =>
                    setEditor(editor === 'organize' ? 'view' : 'organize')
                  }
                >
                  Organize
                </button>
              )}
            {issue.viewerCanUpdate && !issue.archived && (
              <button className="issue-outline" disabled={busy} onClick={edit}>
                Edit issue
              </button>
            )}
            {!issue.archived &&
              (issue.state === 'OPEN'
                ? issue.viewerCanClose
                : issue.viewerCanReopen) && (
                <button
                  className="issue-outline"
                  disabled={busy || more}
                  onClick={() =>
                    void perform(issue.state === 'OPEN' ? 'close' : 'reopen')
                  }
                >
                  {issue.state === 'OPEN' ? 'Close issue' : 'Reopen issue'}
                </button>
              )}
          </div>
          {editor === 'organize' && (
            <IssueOrganization
              issue={issue}
              pack={pack}
              repository={repository}
              busy={busy}
              change={(change) => void perform('organize', change)}
            />
          )}
          {editor === 'send' && (
            <form
              className="issue-form issue-box"
              onSubmit={(e) => {
                e.preventDefault()
                void perform('send')
              }}
            >
              <label>
                Pack agent
                <select
                  required
                  value={thread}
                  onChange={(e) => setThread(e.target.value)}
                >
                  <option value="" disabled>Choose an agent</option>
                  {agents.map((a) => (
                    <option key={a.thread} value={a.thread}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Instructions
                <textarea
                  autoFocus
                  required
                  rows={3}
                  maxLength={15000}
                  placeholder="What should this agent do with the issue?"
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                />
              </label>
              <div>
                <button
                  className="issue-primary"
                  disabled={busy || !instruction.trim()}
                >
                  Send assignment
                </button>
              </div>
            </form>
          )}
          <dl className="issue-facts">
            <div>
              <dt>Assignees</dt>
              <dd>
                {issue.assignees.nodes.map((a) => '@' + a.login).join(', ') ||
                  'Unassigned'}
              </dd>
            </div>
            <div>
              <dt>Labels</dt>
              <dd>
                {issue.labels.nodes.map((l) => l.name).join(', ') || 'None'}
              </dd>
            </div>
            <div>
              <dt>Linked PRs</dt>
              <dd>
                <IssuePullLinks
                  expanded
                  repository={repository}
                  pulls={issue.linkedPulls}
                  onError={(e) => setError(issueError(e))}
                />
              </dd>
            </div>
            {issue.milestone && (
              <div>
                <dt>Milestone</dt>
                <dd>{issue.milestone.title}</dd>
              </div>
            )}
          </dl>
          <section aria-label="Description" className="issue-description">
            <Markdown
              text={issue.body || 'No description provided.'}
              url={url}
              onError={setError}
            />
          </section>
          <section className="issue-discussion">
            <h3>
              Discussion <span>{issue.comments.totalCount}</span>
            </h3>
            {issue.comments.nodes.map((c) => (
              <article key={c.id} className="issue-comment">
                <header>
                  <b>{c.author ? '@' + c.author.login : 'Deleted user'}</b>
                  <time>{stamp(c.createdAt)}</time>
                </header>
                <Markdown text={c.body} url={url} onError={setError} />
              </article>
            ))}
            {issue.comments.pageInfo.hasNextPage && (
              <button
                className="issue-outline"
                disabled={more || busy}
                onClick={() => void moreComments()}
              >
                {more ? 'Loading…' : 'Load more comments'}
              </button>
            )}
            {!issue.comments.totalCount && (
              <p className="issue-kicker">No comments yet.</p>
            )}
            {issue.archived ? (
              <p>Repository archived.</p>
            ) : (
              <form
                className="issue-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void perform('comment')
                }}
              >
                <label>
                  Add a comment{issue.locked ? ' · Locked discussion' : ''}
                  <textarea
                    required
                    rows={3}
                    maxLength={65000}
                    placeholder="Write a Markdown comment…"
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                  />
                </label>
                <div>
                  <button
                    disabled={busy || more || !comment.trim()}
                    className="issue-outline"
                  >
                    Post comment
                  </button>
                </div>
              </form>
            )}
          </section>
        </>
      ) : (
        !error && <p role="status">Loading issue…</p>
      )}
    </article>
  )
}
