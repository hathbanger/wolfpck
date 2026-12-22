import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { useLayoutEffect, useRef, useState } from 'react'
import { Activity, Bell, CircleCheck, GitPullRequest, Hammer, RotateCw, TriangleAlert } from 'lucide-react'
import { githubItemLink } from '../runtime/toolkit/evidence-url'
import { Face } from './Chrome'
import { PackIcon } from './PackIcon'
import { displayTime } from './display-time'
import { notificationLine } from './pack-notification-copy'
import './pack-notifications.css'
import type { PackNotificationItem } from '../runtime/pack-inbox'
import { api, type Row } from './cards'
import { Button } from './Button'
import { desktopNotificationUpdates, packInbox, reviewInboxBatches, type InboxQuestion } from './pack-inbox-model'

const notificationStyle = {
  win: { label: 'Win', Icon: CircleCheck },
  blocker: { label: 'Blocker', Icon: TriangleAlert },
  retry: { label: 'Routine retry', Icon: RotateCw },
}

const fallback = { update: 'Open update in chat', card: 'Open question in chat', approval: 'Open approval in chat', report: 'Open review in chat', review: 'Ready for review' }

const chatAction = { update: 'Open update in chat', card: 'Answer in chat', approval: 'Review approval', report: 'Review contribution', review: 'Open review in chat' }

export function PackNotifications({ pack, data, agents, desktop, maintenance, open, refresh }: {
  pack: string
  data: PackSnapshotView
  agents: Row[]
  desktop: boolean
  maintenance?: boolean
  open: (thread: string, event: string) => void
  refresh: () => Promise<unknown>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const answering = useRef(new Set<string>())
  const [inFlight, setInFlight] = useState<Set<string>>(new Set())
  const [answered, setAnswered] = useState<Set<string>>(new Set())
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus() }, [])
  const details = new Map(packInbox(data).map(item => [item.event, item]))
  const items: PackNotificationItem[] = data.pendingNotificationItems ?? []
  const unread = items.filter(item => item.kind === 'update')
  const decisions = items.filter(item => item.kind !== 'update' && !answered.has(details.get(item.id)?.question?.id ?? ''))
  async function markRead() {
    setBusy(true)
    setError('')
    try {
      await reviewInboxBatches(unread.map(item => item.id), events =>
        api.command('inboxReview', { pack, events, reviewed: true }),
      )
    } catch (err) {
      setError((err as Error).message)
    } finally {
      try { await refresh() }
      catch (err) { setError((err as Error).message) }
      setBusy(false)
    }
  }
  function openLink(url: string) {
    void api.command('openEvidenceLink', { url }).catch(err => setError(String(err)))
  }
  function openChat(item: PackNotificationItem) {
    const thread = data.threads.find((row: Row) => row.id === item.thread)
    if (!thread || !agents.some(agent => agent.id === thread.owner)) {
      setError('This conversation is unavailable. Refresh the Pack and try again.')
      return
    }
    open(item.thread, item.id)
  }
  async function answerQuestion(question: InboxQuestion, answer: string) {
    if (maintenance || answering.current.has(question.id)) return
    answering.current.add(question.id)
    setInFlight(new Set(answering.current))
    setError('')
    try {
      await api.command('answerInput', { pack, id: question.id, version: question.version, answer })
      setAnswered(previous => new Set(previous).add(question.id))
    } catch (error) {
      setError((error as Error).message)
    } finally {
      try { await refresh() }
      catch (error) { setError((error as Error).message) }
      answering.current.delete(question.id)
      setInFlight(new Set(answering.current))
    }
  }
  function questionActions(question: InboxQuestion | undefined) {
    if (!question) return null
    return question.choices.map(choice => <Button key={choice.answer} type="button" title={choice.answer}
      disabled={maintenance || inFlight.has(question.id)} onClick={() => void answerQuestion(question, choice.answer)}>
      {choice.label}
    </Button>)
  }
  function desktopRow(item: PackNotificationItem) {
    const detail = details.get(item.id)
    const source = detail?.source ?? 'Pack'
    const SourceIcon = source === 'GitHub' ? GitPullRequest : source === 'Sentry' ? Activity : source === 'Workshop' ? Hammer : Bell
    const system = source === 'GitHub' || source === 'Sentry' || source === 'Workshop'
    const wolf = agents.find(agent => agent.id === detail?.member)
    const subject = source === 'GitHub' ? notificationLine(detail?.title) : detail?.title
    const update = item.kind === 'update'
    const outcome = notificationLine(detail?.detail)
    const leadsWithOutcome = update && !!outcome && (source === 'GitHub' || source === 'Pack')
    const github = source === 'GitHub' ? githubItemLink(detail?.url) : undefined
    const notification = update ? detail?.notification : undefined
    const style = notification && notificationStyle[notification.tone]
    return <li key={item.id} className="pack-notification-row" data-tone={notification?.tone}>
      <div className="pack-notification-avatar" aria-hidden="true">
        {!system && wolf ? <Face agent={wolf} /> : <SourceIcon size={16} />}
      </div>
      <div className="pack-notification-content">
        {style && <p className="pack-notification-kind"><style.Icon size={14} aria-hidden="true" />{style.label}</p>}
        <p className="pack-notification-outcome">{(leadsWithOutcome ? outcome : subject) || fallback[item.kind]}</p>
        {leadsWithOutcome && source === 'GitHub' && subject && <p className="pack-inbox-meta">{subject}</p>}
        {!leadsWithOutcome && outcome && <p className="pack-notification-detail">{outcome}</p>}
        <p className="pack-inbox-meta">
          {wolf ? `${wolf.name} · ` : ''}{source}
          {detail?.at && <time dateTime={new Date(detail.at).toISOString()}>{displayTime(detail.at)}</time>}
        </p>
        {notification?.nextStep && <p className="pack-notification-next">{notification.nextStep}</p>}
        <div className="pack-notification-actions">
          {questionActions(detail?.question)}
          <Button type="button" className="pack-notification-chat" variant={update || detail?.question ? 'ghost' : 'outline'} onClick={() => openChat(item)}>{detail?.question ? 'View in chat' : chatAction[item.kind]}</Button>
          {github && <Button type="button" variant="ghost" onClick={() => openLink(github.url)}>Open {github.kind === 'PR' ? 'PR' : 'issue'} #{github.number}</Button>}
          {item.kind === 'review' && detail?.issues?.map(issue => <Button type="button" variant="ghost" key={issue.url} onClick={() => openLink(issue.url)}>Open issue #{issue.number}</Button>)}
        </div>
      </div>
    </li>
  }
  function list(rows: PackNotificationItem[]) {
    if (desktop) return <ul>{rows.map(desktopRow)}</ul>
    return <ul>{rows.map(item => {
      const detail = details.get(item.id)
      return <li key={item.id} className="pack-inbox-row">
        <div>
          {detail && <div className="pack-inbox-meta">{detail.source}</div>}
          <button className="pack-inbox-title" onClick={() => openChat(item)}>
            {detail?.title ?? fallback[item.kind]}
          </button>
          {detail?.detail && <p>{detail.detail}</p>}
          {!!detail?.question && <div className="pack-notification-actions">{questionActions(detail.question)}</div>}
          {item.kind==='review' && detail?.url && <div className="pack-ready-links">
            <Button onClick={() => void api.command('openEvidenceLink',{url:detail.url}).catch(err=>setError(String(err)))}>Open PR</Button>
            {detail.issues?.map(issue=><Button key={issue.url} onClick={()=>void api.command('openEvidenceLink',{url:issue.url}).catch(err=>setError(String(err)))}>Issue #{issue.number}</Button>)}
          </div>}
        </div>
      </li>
    })}</ul>
  }
  const updates = <section className="pack-notification-updates" aria-labelledby="pack-unread-updates">
    <div className="pack-inbox-heading">
      <h3 id="pack-unread-updates">Unread updates{!desktop && ` (${unread.length})`}</h3>
      {unread.length > 0 && <Button type="button" variant={desktop ? 'ghost' : 'outline'} disabled={busy} onClick={() => void markRead()}>
        {desktop ? 'Mark updates read' : `Mark ${unread.length} updates read`}
      </Button>}
    </div>
    {unread.length ? list(desktop ? desktopNotificationUpdates(unread, details) : unread) : <p className="pack-notification-empty">No unread updates.</p>}
  </section>
  const pending = <section className="pack-notification-decisions" aria-labelledby="pack-pending-decisions">
    <h3 id="pack-pending-decisions">Needs a decision{!desktop && ` (${decisions.length})`}</h3>
    {decisions.length ? list(decisions) : desktop ? (
      <p className="pack-notification-all-clear"><CircleCheck size={17} aria-hidden="true" />You’re all caught up on decisions</p>
    ) : <p className="pack-notification-empty">No pending decisions.</p>}
  </section>
  return <section className="pack-inbox pack-notifications" data-desktop={desktop || undefined} aria-label={`${data.pack.name} notifications`}>
    <header>
      {desktop ? <h1 ref={heading} tabIndex={-1} aria-label={`${data.pack.name} notifications`}>
        <PackIcon name={data.pack.icon} size={24} />
        <span>{data.pack.name}</span>
      </h1> : <h2 ref={heading} tabIndex={-1}>{data.pack.name} notifications</h2>}
      <p role="status" className="pack-notification-counts">
        {desktop ? <><span>{decisions.length} {decisions.length === 1 ? 'decision' : 'decisions'}</span>{' '}<span>{unread.length} unread</span></> :
          `${items.length} pending · ${unread.length} unread · ${decisions.length} need a decision`}
      </p>
    </header>
    {error && <p role="alert">{error}</p>}
    {desktop ? <>{pending}{updates}</> : <>{updates}{pending}</>}
  </section>
}
