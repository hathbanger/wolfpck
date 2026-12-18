import { useEffect, useState } from 'react'
import { ArrowUpRight, Check } from 'lucide-react'
import { findingAction, findingGroup, githubHeadline, type GithubDigest, type GithubFinding } from '../runtime/github-triage-model'
import { githubItemLink } from '../runtime/toolkit/evidence-url'
import { api, type Row } from './cards'
import { EvidenceLink } from './EvidenceLink'
import { Button } from './Button'

type Receipt = { name: string; thread: string; event?: string; state?: string; number?: number }
export type TriageReceipts = { assignments: Record<string, Receipt>; watches: Record<string, Receipt> }
const filters = {
  attention: 'Needs attention',
  progress: 'In progress',
  all: 'All findings',
}
const receiptLabels: Record<string, (name: string) => string> = {
  queued: name => 'Queued for ' + name,
  running: name => name + ' is working',
  waiting_for_input: name => name + ' needs an answer',
  waiting_for_approval: name => name + ' needs approval',
  waiting_for_teammate: name => name + ' is waiting on a teammate',
  completed: name => name + ' finished the assignment',
  blocked: name => name + ' is blocked',
  interrupted: name => name + ' was interrupted',
  cancelled: name => 'Assignment to ' + name + ' was cancelled',
}

export function GithubTriageNotice({digest, event, pack, agents, receipts, navigate, onError}: {
  digest: GithubDigest
  event: string
  pack: string
  agents: Row[]
  receipts?: TriageReceipts
  navigate: (thread: string, event?: string) => void
  onError: (message: string) => void
}) {
  const [filter, setFilter] = useState<keyof typeof filters>('attention')
  const [limit, setLimit] = useState(3)
  const [expanded, setExpanded] = useState('')
  const [member, setMember] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmed, setConfirmed] = useState<Record<string, Receipt>>({})
  const [actionError, setActionError] = useState('')
  function savedReceipt(issue: GithubFinding) {
    const link = githubItemLink(issue.url)
    const pr = githubItemLink(issue.pull?.url)
    return (link && receipts?.assignments[event + '/' + link.url]) ||
      (pr && findingAction(issue) === 'watch' && receipts?.watches[pr.url]) || undefined
  }
  // Use the command receipt until the next Pack snapshot includes the result.
  useEffect(() => {
    if (!Object.keys(confirmed).length) return
    const saved = digest.issues.filter(issue => confirmed[issue.url] && savedReceipt(issue))
    if (saved.length) setConfirmed(previous => {
      const next = {...previous}
      for (const issue of saved) delete next[issue.url]
      return next
    })
  }, [receipts, confirmed, digest, event])
  const receiptFor = (issue: GithubFinding) => savedReceipt(issue) ?? confirmed[issue.url]
  const groupFor = (issue: GithubFinding) => {
    const receipt = receiptFor(issue)
    return receipt?.event && !['blocked','interrupted','cancelled'].includes(receipt.state ?? '')
      ? 'progress' : findingGroup(issue)
  }
  const issues = digest.issues.filter(issue => filter === 'all' || groupFor(issue) === filter)
  const visible = issues.slice(0,limit)
  const remaining = Math.min(15,issues.length-limit)
  const groups = [
    { title:'New and changed', items:visible.filter(issue => issue.change !== 'unchanged') },
    { title:'Earlier findings', items:visible.filter(issue => issue.change === 'unchanged') },
  ].filter(group => group.items.length)
  const open = (url: string) => void api.command('openEvidenceLink',{url})
    .catch(() => onError('Could not open this GitHub link.'))

  async function submit(issue: GithubFinding) {
    setBusy(true)
    setActionError('')
    try {
      const receipt = await api.command('githubTriageAction', {pack,event,issue:issue.url,member,answer:answer.trim() || undefined})
      setConfirmed(previous => ({...previous, [issue.url]:receipt}))
      setExpanded('')
      if (filter === 'attention') setFilter('progress')
    } catch (error) {
      setActionError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="routine-notice github-triage" aria-label="GitHub issue digest">
      <strong className="github-triage-heading">{githubHeadline(digest,groupFor)}</strong>
      <div className="github-triage-filters" role="group" aria-label="Filter GitHub findings">
        {(Object.keys(filters) as (keyof typeof filters)[]).map(key => (
          <button type="button" key={key} aria-pressed={filter === key} disabled={busy} onClick={() => {
            setFilter(key)
            setLimit(3)
            if (!busy) setExpanded('')
          }}>{filters[key]}</button>
        ))}
      </div>
      {!issues.length && <p>{filter === 'attention' ? 'No findings need your attention in this check.' : 'No findings in this view.'}</p>}
      {groups.map(group => <div className="github-triage-group" key={group.title}>
        {groups.length > 1 && <h4>{group.title}</h4>}
        <ul>{group.items.map(issue => {
          const link = githubItemLink(issue.url)
          const pr = githubItemLink(issue.pull?.url)
          const action = findingAction(issue)
          const receipt = receiptFor(issue)
          const title = issue.title.replace(/^#\d+ · /, '')
          const label = action === 'decide' ? 'Answer decision' :
            action === 'watch' && pr ? 'Watch PR #' + pr.number : 'Assign to agent'
          const status = receipt && (
            receipt.number != null ? 'Watching PR #' + receipt.number + ' with ' + receipt.name :
              (receiptLabels[receipt.state ?? ''] ?? (name => 'Assigned to ' + name))(receipt.name)
          )
          const savedAction = receipt && (action !== 'decide' || !!receipt.event)
          return (
            <li className="github-triage-row" key={issue.url}>
              <div className="github-triage-title">
                {link && <EvidenceLink pack={pack} url={link.url} open={() => open(link.url)}>#{link.number}</EvidenceLink>}
                <strong>{title}</strong>
              </div>
              <p className="github-triage-reason">
                {issue.change === 'new' && <span className="github-triage-change">New </span>}
                {issue.change === 'changed' && <span className="github-triage-change">Changed </span>}
                {issue.changeDetail || issue.reason}
              </p>
              {pr && <div className="github-triage-pr">
                <EvidenceLink pack={pack} url={pr.url} open={() => open(pr.url)}>
                  PR #{pr.number}<ArrowUpRight size={12}/>
                </EvidenceLink>
                <span>{issue.pull?.status}</span>
              </div>}
              {(issue.evidence || issue.changeDetail) && <details className="github-triage-evidence">
                <summary>View evidence</summary>
                {issue.changeDetail && issue.reason && <p>{issue.reason}</p>}
                {issue.evidence && <p>{issue.evidence}</p>}
              </details>}
              {savedAction && <button type="button" className="github-triage-receipt" onClick={() => navigate(receipt.thread,receipt.event)}>
                <Check size={14}/><span>{status}</span><ArrowUpRight size={12}/>
              </button>}
              {!savedAction && link && agents.length > 0 && (
                <Button aria-expanded={expanded === issue.url} disabled={busy} onClick={() => {
                  setExpanded(expanded === issue.url ? '' : issue.url)
                  setMember(agents.length === 1 ? agents[0].id : '')
                  setAnswer('')
                  setActionError('')
                }}>{label}</Button>
              )}
              {expanded === issue.url && !savedAction && <form className="github-triage-form" onSubmit={e => {
                e.preventDefault()
                if (!busy && member) void submit(issue)
              }}>
                {actionError && <p className="github-triage-action-error" role="alert">{actionError}</p>}
                {action === 'decide' && <label>What should the agent do next?
                  <textarea required maxLength={3000} value={answer} onChange={e => setAnswer(e.target.value)} />
                </label>}
                <label>{action === 'watch' ? 'Watch with' : 'Send to'}
                  <select required value={member} onChange={e => setMember(e.target.value)}>
                    <option value="">Choose an agent</option>
                    {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                  </select>
                </label>
                <Button type="submit" variant="default" disabled={busy || !member || (action === 'decide' && !answer.trim())}>
                  {action === 'decide' ? 'Send decision' : action === 'watch' ? 'Start watch' : 'Assign issue'}
                </Button>
                <Button type="button" variant="ghost" disabled={busy} onClick={() => setExpanded('')}>Cancel</Button>
              </form>}
            </li>
          )
        })}</ul>
      </div>)}
      {issues.length > 3 && <button type="button" className="routine-action" aria-expanded={limit > 3}
        onClick={() => setLimit(limit >= issues.length ? 3 : limit + 15)}>
        {limit >= issues.length ? 'Show fewer issues' : 'Show ' + remaining + (remaining === 1 ? ' more issue' : ' more issues')}
      </button>}
      <footer>
        Checked {digest.checked} of {digest.total} open issues in {digest.repository}.
        {digest.limitation && ' ' + digest.limitation}
      </footer>
    </section>
  )
}
