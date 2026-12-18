import { PawPrint } from 'lucide-react'
import type { ActivityRow } from '../runtime/github-activity'
import { githubItemLink } from '../runtime/toolkit/evidence-url'
import { displayTime } from './display-time'
import type { Row } from './cards'
import './github-activity.css'

const issuePriority: Record<string, number> = { 'Needs decision': 0, Held: 1, Running: 2, Waiting: 3, Queued: 4, Closed: 5 }

export function GithubActivity({ id, body, author, open }: { id: string; body: Row; author: string; open: (url: string) => void }) {
  const title = body.category === 'issue_queue' ? 'Issue queue' : 'Merge Watch'
  const rows: ActivityRow[] = body.rows ?? []
  const history: ActivityRow[] = body.history ?? []
  const queue = body.category === 'issue_queue'
  const preview = queue ? [...rows].sort((a,b) => (issuePriority[a.state] ?? 6) - (issuePriority[b.state] ?? 6) || b.at - a.at).slice(0,4) : rows
  function link(url: string, label: string) {
    if (!githubItemLink(url)) return <span>{label}</span>
    return <a href={url} onClick={event => { event.preventDefault(); open(url) }}>{label}</a>
  }
  function row(item: ActivityRow, detail = false) {
    return <li key={detail ? item.id : item.url}>
      <div className="pawprint-row">
        {link(item.url, item.label)}{item.state && <span>{item.state}</span>}
        <time dateTime={new Date(item.at).toISOString()}>{displayTime(item.at)}</time>
        {/^(Closed|Merged)$/.test(item.state) && <PawPrint size={13} aria-hidden="true"/>}
      </div>
      {(detail || queue && ['Needs decision', 'Held'].includes(item.state)) && (item.detail || item.feedback) &&
        <div className="pawprint-detail">{item.detail} {item.feedback && link(item.feedback, 'View feedback')}</div>}
    </li>
  }
  return <article className="entry pawprint" id={id} aria-label={`${title} · ${author}`}>
    <header><PawPrint size={15} aria-hidden="true"/> <strong>{title}</strong> · {author}</header>
    {preview.length ? <ul className="pawprint-latest" data-queue={queue || undefined}>{preview.map(item => row(item))}</ul> : <p>{body.text}</p>}
    {!!history.length && <details>
      <summary>Show changes</summary>
      <section className="pawprint-history" aria-label={`${title} changes`}>
        <strong>{title} changes</strong>
        <ol>{history.map(item => row(item, true))}</ol>
      </section>
    </details>}
  </article>
}
