import { displayTime } from './display-time'
import { EvidenceLink } from './EvidenceLink'
import { useState } from 'react'
import { ArrowUpRight, CircleCheck, CircleAlert, Send } from 'lucide-react'
import { externalEvidenceUrl } from '../runtime/toolkit/evidence-url'
import { api, type Row } from './cards'
import { githubRoutine, routineTitles } from '../runtime/routine-kinds'
import { ChatReply } from './ChatReply'

import { triageDigest, type Issue } from './triage-digest'
import { GithubTriageNotice, type TriageReceipts } from './GithubTriageNotice'

export function RoutineNotice({
  event,
  notice,
  dashboard,
  agents,
  draftInvestigation,
  history,
  onError,
  receipts,
  navigate,
  pack,
}: {
  event: Row
  notice: Row
  agents: Row[]
  draftInvestigation: (
    member: string,
    reference: string,
    source: 'sentry' | 'github',
  ) => void
  dashboard?: string | null
  history: () => void
  onError: (message: string) => void
  receipts?: TriageReceipts
  navigate: (thread: string, event?: string) => void
  pack: string
}) {
  const [limit, setLimit] = useState(3)
  const [handoff, setHandoff] = useState<Issue | null>(null)
  const [recipient, setRecipient] = useState('')
  if (notice.outcome === 'failed') {
    const recovered = notice.recoveredAt
    return (
      <div
        className="markdown routine-notice"
        aria-label="Routine check status"
      >
        <strong className="routine-status">
          {recovered ? <CircleCheck size={16} /> : <CircleAlert size={16} />}
          {routineTitles[notice.routine as keyof typeof routineTitles]} · {recovered ? 'recovered' : 'check failed'}
        </strong>
        <p>
          {recovered
            ? 'A later check completed on ' +
              displayTime(recovered) +
              '.'
            : [notice.summary, notice.retryState ? 'Automatic retry '+notice.retryState+'.' :
              notice.retryAt ? 'Next automatic check '+displayTime(notice.retryAt)+'.' : ''].filter(Boolean).join(' ')}
        </p>
        <button className="routine-action" onClick={history}>
          View check history
        </button>
      </div>
    )
  }
  const github = notice.routine === githubRoutine && event.body.githubDigest
  if (github) return <GithubTriageNotice digest={github} event={event.id} pack={pack}
    agents={agents} receipts={receipts} navigate={navigate} onError={onError}/>
  const digest = triageDigest(event.body)
  if (!digest)
    return (
      <ChatReply
        text={event.body.text}
        before={null}
        agentReply
        initiallyExpanded
        pack={pack}
        sharedOnly
        onError={onError}
      >
        {null}
      </ChatReply>
    )
  const open = (url: string) =>
    void api
      .command('openEvidenceLink', { url })
      .catch(() => onError('Could not open the issue link.'))
  const showDashboard =
    externalEvidenceUrl(dashboard) &&
    digest.issues.some(
      (i) =>
        externalEvidenceUrl(i.url) &&
        new URL(i.url).origin === new URL(dashboard).origin,
    )
  const visible = digest.issues
  return (
    <div className="markdown routine-notice" aria-label="Triage digest">
      <strong>{digest.count} Sentry {digest.count === 1 ? 'issue' : 'issues'} to review</strong>
      <p>
        No explicit link or issue ID found in {digest.pulls} open{' '}
        {digest.pulls === 1 ? 'PR' : 'PRs'}.
      </p>
      <ul>
        {visible.slice(0, limit).map((issue, index) => {
          const split = issue.title.indexOf(' · '),
            key = split < 0 ? 'Open issue' : issue.title.slice(0, split)
          const canHandoff =
            agents.length > 0 &&
            externalEvidenceUrl(issue.url) &&
            new URL(issue.url).hostname.endsWith('.sentry.io')
          return (
            <li key={issue.url || index}>
              {externalEvidenceUrl(issue.url) ? (
                <EvidenceLink pack={pack} url={issue.url} open={()=>open(issue.url)}>{key}<ArrowUpRight size={12}/></EvidenceLink>
              ) : (
                <span>{key}</span>
              )}{' '}
              {split < 0 ? issue.title : issue.title.slice(split + 3)}
              {canHandoff && (
                <button
                  className="routine-handoff"
                  aria-label={'Hand off ' + key}
                  title="Hand off to an agent"
                  aria-expanded={handoff?.url === issue.url}
                  onClick={() => {
                    setHandoff(handoff?.url === issue.url ? null : issue)
                    setRecipient(agents.length === 1 ? agents[0].id : '')
                  }}
                >
                  <Send size={13} />
                </button>
              )}
              {issue.reason && (
                <small className="issue-disposition">{issue.reason}</small>
              )}
              {canHandoff && handoff?.url === issue.url && (
                <form
                  className="routine-handoff-form"
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (recipient) {
                      const reference =
                        /^[A-Z][A-Z0-9_-]{0,60}-[A-Z0-9]{1,16}$/i.test(key)
                          ? key + ' · ' + issue.url
                          : issue.url
                      draftInvestigation(
                        recipient,
                        reference,
                        'sentry',
                      )
                      setHandoff(null)
                    }
                  }}
                >
                  <label>
                    Investigate with
                    <select
                      required
                      value={recipient}
                      onChange={(e) => setRecipient(e.target.value)}
                    >
                      <option value="">Choose an agent</option>
                      {agents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="submit"
                    disabled={!recipient}
                    className="button btn-secondary"
                  >
                    Prepare draft
                  </button>
                  <button
                    type="button"
                    className="routine-action"
                    onClick={() => setHandoff(null)}
                  >
                    Cancel
                  </button>
                </form>
              )}
            </li>
          )
        })}
      </ul>
      {visible.length > 3 && (
        <button
          className="routine-action"
          aria-expanded={limit > 3}
          onClick={() =>
            setLimit(
              limit >= visible.length
                ? 3
                : visible.length,
            )
          }
        >
          {limit >= visible.length
            ? 'Show fewer issues'
            : 'Show ' +
              (visible.length - limit) +
              ' more issues'}
        </button>
      )}
      {digest.count > digest.issues.length && (
        <p>
          This check saved {digest.issues.length} of the {digest.count} issue
          titles.
        </p>
      )}
      {digest.limitation && <p>{digest.limitation}</p>}
      {showDashboard && (
        <a
          className="routine-action"
          href={dashboard}
          onClick={(e) => {
            e.preventDefault()
            open(dashboard!)
          }}
        >
          Open current Sentry view <ArrowUpRight size={13} />
        </a>
      )}
    </div>
  )
}
