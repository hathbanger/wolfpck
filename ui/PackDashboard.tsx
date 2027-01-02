import { useEffect, useMemo, useState } from 'react'
import {
  Activity, ArrowDownLeft, ArrowRight, ArrowUpRight, Check, CheckCheck,
  CircleDashed, Clock3, Command, GitMerge, Layers3, Radio, Signal, UsersRound,
} from 'lucide-react'
import { api, type Row } from './cards'
import { BehaviorChange } from './BehaviorChange'
import { Face } from './Chrome'
import { EvidenceLink } from './EvidenceLink'
import { PackIcon } from './PackIcon'
import { displayTime } from './display-time'
import { startVisibleInterval } from './visible-interval'
import { NetworkMap } from './NetworkMap'
import { TaskForceCard } from './TaskForceCard'
import type { packDashboard } from '../runtime/pack-dashboard'
import './pack-dashboard.css'

type Dashboard = Awaited<ReturnType<typeof packDashboard>>
const count = (n: number) => (n ?? 0).toLocaleString()
const stateName: Record<string, string> = {
  persisted: 'Confirmed', awaiting_receipt: 'Awaiting receipt', unknown: 'Unconfirmed',
  attempting: 'Sending', queued: 'Queued', expired: 'Expired', cancelled: 'Cancelled',
}
const pendingStates = ['queued', 'attempting', 'awaiting_receipt', 'unknown']
const wireKind = (kind: string | null) => kind
  ? kind.replace(/_/g, ' ').replace(/^./, first => first.toUpperCase())
  : 'Envelope'

function useDashboard(pack: string) {
  const [view, setView] = useState<Dashboard>()
  const [error, setError] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  useEffect(() => {
    let disposed = false
    let reading = false
    let dirty = false
    let timer: number | undefined
    let lastStart = -Infinity
    function queue(delay = 0) {
      dirty = true
      if (disposed || reading || document.hidden || timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        if (!disposed && !document.hidden) void read()
      }, Math.max(delay, 900 - (performance.now() - lastStart), 0))
    }
    async function read() {
      dirty = false
      reading = true
      lastStart = performance.now()
      let retry = false
      try {
        const next = await api.command('packDashboard', { pack })
        if (!disposed) {
          setView(next)
          setError(false)
        }
      } catch {
        if (!disposed) setError(true)
        retry = true
      } finally {
        reading = false
        if (dirty || retry) queue(retry ? 5000 : 0)
      }
    }
    const stop = startVisibleInterval(queue, 10_000, { pack, refreshOnWake: true })
    queue()
    return () => {
      disposed = true
      clearTimeout(timer)
      stop()
    }
  }, [pack, refreshTick])
  return { view, error, setView, refresh: () => setRefreshTick(n => n + 1) }
}

function DeliveryList({ rows, chat, compact = false }: {
  rows: Row[]
  chat: (thread: string) => void
  compact?: boolean
}) {
  if (!rows.length) return <p className="dash-empty">No matching deliveries.</p>
  return <ul className={'dash-deliveries' + (compact ? ' compact' : '')}>
    {rows.map(row => {
      const sending = row.state === 'attempting' || row.state === 'awaiting_receipt'
      const Icon = row.kind === 'receipt' ? ArrowDownLeft : ArrowUpRight
      const time = row.confirmed ?? row.queued
      return (
        <li key={row.id} data-state={row.state}>
          <span className="delivery-icon"><Icon size={16} aria-hidden="true" /></span>
          <div className="delivery-route">
            <strong>{row.sender ?? 'Former agent'} <ArrowRight size={12} aria-hidden="true" /> {row.recipient ?? 'Former agent'}</strong>
            <small>{wireKind(row.kind)}{row.tries > 1 && ' · ' + row.tries + ' attempts'}
              {time && <><span aria-hidden="true"> · </span><time title={displayTime(time)} dateTime={new Date(time).toISOString()}>
                {new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
              </time></>}
            </small>
          </div>
          <div className="delivery-end">
            <span className={'delivery-state' + (sending ? ' sending' : '')}>
              {row.state === 'persisted' ? <Check size={12} /> : sending ? <i /> : null}
              {stateName[row.state] ?? row.state}
            </span>
            {!compact && row.thread && <button type="button"
              aria-label={'Open conversation between ' + (row.sender ?? 'former agent') + ' and ' + (row.recipient ?? 'former agent')}
              onClick={() => chat(row.thread)}><ArrowUpRight size={15} /></button>}
          </div>
        </li>
      )
    })}
  </ul>
}

export function PackDashboard({ pack, info, agents, network, go, chat }: {
  pack: string
  info: Row
  agents: Row[]
  network: boolean
  go: (page: string) => void
  chat: (thread: string) => void
}) {
  const { view, error, setView, refresh } = useDashboard(pack)
  const [selected, setSelected] = useState<string>()
  const [filter, filterBy] = useState('all')
  const [outcomeLinkFailed, setOutcomeLinkFailed] = useState(false)
  const [hiringSaving, setHiringSaving] = useState(false)
  const [hiringError, setHiringError] = useState(false)
  const [secondSaving, setSecondSaving] = useState(false)
  const [secondError, setSecondError] = useState(false)
  const members = useMemo(() => new Map(agents.map(agent => [agent.id, agent])), [agents])
  if (!view) return <p className="dash-loading" role="status">
    {error ? 'Couldn’t load Pack activity. Retrying…' : 'Connecting to Pack activity…'}
  </p>

  const { metrics, peers, flow, traffic, routes, work, week, wins, sentryPrReviews, capacityHiring, leadership, outcomes = [], taskForce } = view
  async function chooseSecond(member: string) {
    if (!leadership || secondSaving) return
    setSecondSaving(true)
    setSecondError(false)
    try {
      const second = await api.command('packSecondSet', {pack, member: member || null})
      setView(current => current?.leadership ? {...current,leadership:{...current.leadership,second}} : current)
    } catch { setSecondError(true) } finally { setSecondSaving(false) }
  }
  async function toggleCapacityHiring() {
    if (!capacityHiring?.alpha || hiringSaving) return
    setHiringSaving(true)
    setHiringError(false)
    try {
      const policy = await api.command('packCapacityHiringSet', {pack, member:capacityHiring.alpha.member, enabled:!capacityHiring.enabled})
      setView(current => current ? {...current,capacityHiring:policy} : current)
    } catch { setHiringError(true) } finally { setHiringSaving(false) }
  }
  const online = peers.filter(peer => peer.port).length
  const envelopes = (predicate: (row: Row) => boolean) =>
    flow.reduce((sum, row) => sum + (predicate(row) ? row.n : 0), 0)
  const confirmed = envelopes(row => row.state === 'persisted' && row.kind !== 'receipt')
  const receipts = envelopes(row => row.kind === 'receipt')
  const pending = envelopes(row => pendingStates.includes(row.state) && row.kind !== 'receipt')
  const retries = flow.reduce((sum, row) => sum + row.retries, 0)
  const selectedPeer = peers.find(peer => peer.id === selected)
  const matchesPeer = (row: Row) => !selectedPeer ||
    (row.senderId ? row.senderId === selected : row.sender === selectedPeer.name) ||
    (row.recipientId ? row.recipientId === selected : row.recipient === selectedPeer.name)
  const peerTraffic = traffic.filter(matchesPeer)
  const newest = peerTraffic.slice().sort((a, b) =>
    (b.confirmed ?? b.queued ?? 0) - (a.confirmed ?? a.queued ?? 0))
  const history = peerTraffic.filter(row => filter === 'all' ||
    (filter === 'messages' ? row.kind !== 'receipt' : filter === 'receipt' ? row.kind === 'receipt' : pendingStates.includes(row.state)))
  const peak = Math.max(1, ...week.map(day => day.messages))
  const running = work.filter(row => row.running > 0).length

  return (
    <section className="pack-dashboard" aria-label={network ? 'Network activity' : 'Pack dashboard'}>
      <header className="dash-header">
        <div className="dash-identity">
          <span className="dash-pack-icon"><PackIcon name={info.icon} size={32} /></span>
          <div><small>{network ? info.name : 'Pack dashboard'}</small><h2>{network ? 'Network' : info.name}</h2></div>
        </div>
        <div className="dash-header-controls">
          <span className="dash-live" data-state={error ? 'stale' : info.paused ? 'paused' : 'live'}>
            <i />{error ? 'Reconnecting' : info.paused ? 'Pack paused' : 'Live'}
          </span>
          <nav aria-label="Pack dashboard views">
            <button type="button" aria-current={network ? undefined : 'page'} onClick={() => go('Dashboard')}>Overview</button>
            <button type="button" aria-current={network ? 'page' : undefined} onClick={() => go('Network')}><Radio size={14} /> Network</button>
          </nav>
        </div>
      </header>

      <div className="dash-signals">
        {(network ? [
          { icon: Signal, name: 'Listening peers', value: online, detail: 'of ' + count(peers.length) + ' agents' },
          { icon: CheckCheck, name: 'Confirmed deliveries', value: confirmed, detail: count(receipts) + ' receipt envelopes' },
          { icon: Clock3, name: 'Pending messages', value: pending, detail: count(retries) + ' retries recorded' },
          { icon: CircleDashed, name: 'Rejected envelopes', value: metrics.rejected, detail: 'all time' },
        ] : [
          { icon: Activity, name: 'Working now', value: metrics.running, detail: count(running) + ' active agents' },
          { icon: CheckCheck, name: 'Completed runs', value: metrics.completed, detail: 'all time' },
          { icon: Radio, name: 'Confirmed deliveries', value: confirmed, detail: count(online) + ' peers listening' },
          { icon: Command, name: 'Tool calls', value: metrics.tools, detail: count(metrics.calls) + ' model calls' },
        ]).map(({ icon: Icon, name, value, detail }) => (
          <div className="dash-stat" key={name}>
            <span>{name}<Icon size={16} aria-hidden="true" /></span>
            <strong>{count(value)}</strong><small>{detail}</small>
          </div>
        ))}
      </div>

      {!network && taskForce && <TaskForceCard pack={pack} data={taskForce} chat={chat} onChanged={refresh} />}

      {!network && <section className="dash-card" aria-label="Outcomes">
        <header><div><CheckCheck size={16} /><h3>Outcomes</h3></div></header>
        {sentryPrReviews && <div aria-label="Reviewed Sentry pull requests">
          <p>{sentryPrReviews.stale && 'At last review · '}Open PRs: {sentryPrReviews.openPrs} · Expected to close: {sentryPrReviews.expected} · Diagnostic: {sentryPrReviews.diagnostics}</p>
          <p>Sentry status {sentryPrReviews.provider}; historical resolutions below are provider evidence, not current status.</p>
          <small>{sentryPrReviews.stale ? 'Stale GitHub evidence · Refresh review before acting' : 'GitHub evidence'} · {new Date(sentryPrReviews.checkedAt).toISOString()}</small>
          <ul className="dash-data-list dash-outcomes">
            {sentryPrReviews.rows.map(row => <li key={`${row.issue}/${row.number}`}>
              <div><strong>{row.issueUrl ? <EvidenceLink pack={pack} url={row.issueUrl} open={() => {
                void api.command('openEvidenceLink', {url:row.issueUrl}).catch(() => setOutcomeLinkFailed(true))
              }}>{row.issue}</EvidenceLink> : row.issue} → <a href={row.prUrl} onClick={e => {
                e.preventDefault()
                void api.command('openEvidenceLink', {url:row.prUrl}).catch(() => setOutcomeLinkFailed(true))
              }}>#{row.number}</a></strong>
              <small>{row.state} · {row.base} · CI {row.ci}{row.reviewedHead !== row.observedHead && ' · head changed; review required'}</small>
              <small>{row.verdict} Next: {row.next}</small>
              <small><a href={row.evidenceUrl} onClick={e => {
                e.preventDefault()
                void api.command('openEvidenceLink', {url:row.evidenceUrl}).catch(() => setOutcomeLinkFailed(true))
              }}>Reviewed diff</a> · {row.reviewedHead.slice(0, 8)}</small></div>
            </li>)}
          </ul>
        </div>}
        {!!sentryPrReviews && <h4>Provider-confirmed resolutions ({outcomes.filter(o => o.kind === 'sentry.resolved').length} recent activities)</h4>}
        {outcomes.length ? <ul className="dash-data-list dash-outcomes">
          {outcomes.map(outcome => <li key={outcome.kind + '/' + outcome.id}>
            <div>
              <small>Sentry resolved</small>
              <strong><EvidenceLink pack={pack} url={outcome.url} open={() => {
                setOutcomeLinkFailed(false)
                void api.command('openEvidenceLink', {url:outcome.url}).catch(() => setOutcomeLinkFailed(true))
              }}>
                {outcome.title}<ArrowUpRight size={13} aria-hidden="true" />
              </EvidenceLink></strong>
              <small>Reported by {outcome.reporter}</small>
            </div>
            <time dateTime={new Date(outcome.at).toISOString()}>{displayTime(outcome.at)}</time>
          </li>)}
        </ul> : <p className="dash-empty">Verified Sentry closures will appear here.</p>}
        {outcomeLinkFailed && <p role="status">Couldn’t open the evidence link.</p>}
      </section>}

      <div className="dash-relay">
        <section className="dash-map-panel" aria-label="Pack network">
          <header><div><Radio size={16} /><h3>Pack network</h3></div><small>{online} listening <span aria-hidden="true">·</span> {pending} pending</small></header>
          <NetworkMap peers={peers} agents={members} routes={routes} traffic={traffic} selected={selected} select={setSelected} />
          <div className="dash-map-legend">
            <span><i />Message</span><span><i />Receipt / confirmed</span>
            {selectedPeer && <button type="button" onClick={() => setSelected(undefined)}>Clear {selectedPeer.name} filter</button>}
          </div>
        </section>
        <section className="dash-stream" aria-label="Delivery stream">
          <header><div><Activity size={16} /><h3>{selectedPeer ? selectedPeer.name + ' traffic' : 'Delivery stream'}</h3></div>
            {network ? <small>Latest {Math.min(peerTraffic.length, 60)}</small> :
              <button type="button" onClick={() => go('Network')}>All traffic <ArrowUpRight size={13} /></button>}
          </header>
          <DeliveryList rows={newest.slice(0, 5)} chat={chat} compact />
          {!traffic.length && <small className="dash-empty">Deliveries appear as your agents message each other.</small>}
        </section>
      </div>

      {network ? (
        <>
          <div className="dash-columns">
            <section className="dash-card">
              <header><div><Signal size={16} /><h3>Peer directory</h3></div><small>QUIC · WebTransport</small></header>
              {peers.length ? <ul className="dash-data-list">
                {peers.map(peer => <li key={peer.id}>
                  <Face agent={members.get(peer.id) ?? peer} />
                  <button type="button" onClick={() => setSelected(peer.id === selected ? undefined : peer.id)}>
                    <strong>{peer.name}</strong>
                    {peer.identity && <small title={peer.identity}>{peer.identity}</small>}
                  </button>
                  <small>{peer.port ? 'Listening · ' + peer.port : 'On demand'}</small>
                </li>)}
              </ul> : <p className="dash-empty">Add an agent to create a peer.</p>}
            </section>
            <section className="dash-card">
              <header><div><Layers3 size={16} /><h3>Most active routes</h3></div><small>All time</small></header>
              {routes.length ? <ul className="dash-data-list">
                {routes.map(route => <li key={(route.senderId ?? route.sender) + '/' + (route.recipientId ?? route.recipient)}>
                  <strong>{route.sender} → {route.recipient}</strong>
                  <small>{count(route.confirmed)} of {count(route.messages)} confirmed</small>
                </li>)}
              </ul> : <p className="dash-empty">Routes appear after the first deliveries.</p>}
            </section>
          </div>
          <section className="dash-card" aria-label="Delivery history">
            <header>
              <div><CheckCheck size={16} /><h3>Delivery history</h3></div>
              <select aria-label="Filter delivery history" value={filter} onChange={event => filterBy(event.target.value)}>
                <option value="all">All traffic</option><option value="messages">Messages</option>
                <option value="receipt">Receipts</option><option value="pending">Pending</option>
              </select>
            </header>
            <DeliveryList rows={history} chat={chat} />
            <p className="dash-footnote">{count(metrics.received)} received · Up to 60 recent envelopes</p>
          </section>
        </>
      ) : (
        <>
          <section className="dash-card" aria-label="Team workload">
            <header><div><UsersRound size={16} /><h3>Team workload</h3></div>
              <div>
                {agents.length > 0 && <BehaviorChange pack={pack} agents={agents} />}
                <button type="button" onClick={() => go('Tasks')}>Open tasks <ArrowUpRight size={13} /></button>
              </div>
            </header>
            {capacityHiring?.alpha && <div className="dash-hiring-policy">
              <div><strong>Automatic recruitment</strong><small>{capacityHiring.alpha.name} can add one specialist for a verified sustained shortage when enabled.</small></div>
              <button type="button" aria-label="Automatic recruitment" aria-pressed={capacityHiring.enabled} disabled={hiringSaving} onClick={() => void toggleCapacityHiring()}>{capacityHiring.enabled ? 'Enabled' : 'Enable'}</button>
            </div>}
            {hiringError && <p className="dash-footnote" role="alert">Couldn’t change recruitment. Check owner access and refresh.</p>}
            {leadership?.alpha && <div className="dash-hiring-policy">
              <div><strong>Chief of Staff</strong><small>Takes watches, reviews, follow-ups and therapy off the Alpha.</small></div>
              <select aria-label="Chief of Staff" value={leadership.second?.member ?? ''} disabled={secondSaving} onChange={event => void chooseSecond(event.target.value)}>
                <option value="">None</option>
                {leadership.contacts.filter(contact => contact.member !== leadership.alpha?.member).map(contact =>
                  <option key={contact.member} value={contact.member}>{contact.name}</option>)}
              </select>
            </div>}
            {secondError && <p className="dash-footnote" role="alert">Couldn’t change the Chief of Staff. Check owner access and refresh.</p>}
            {work.length ? <ul className="dash-roster">
              {work.map(row => {
                const state = row.availability === 'paused' ? 'Paused' : row.availability === 'at_capacity' ? 'At capacity' : row.availability === 'working' ? 'Working' : 'Available'
                const activity = [row.running && `${count(row.running)} active`, row.queued && `${count(row.queued)} queued`, (row.waiting + row.needsInput) && `${count(row.waiting + row.needsInput)} waiting`, row.paused && `${count(row.paused)} paused`, row.needsReview && `${count(row.needsReview)} to review`].filter(Boolean).join(' · ')
                const agent = members.get(row.id) ?? agents.find(agent => agent.name === row.name)
                const thread = peers.find(peer => peer.id === agent?.id)?.thread
                return <li key={row.id ?? row.name} data-state={state}>
                  <Face agent={agent ?? row} busy={row.running > 0} />
                  <div><strong>{row.name}</strong><small>{activity || `${count(row.completedRoots)} completed`}</small></div>
                  <span className="dash-agent-state"><i />{state}</span>
                  {thread && <button type="button" onClick={() => chat(thread)} aria-label={'Chat with ' + row.name}><ArrowUpRight size={14} /></button>}
                </li>
              })}
            </ul> : <button type="button" onClick={() => go('Add agent')}>Add your first agent</button>}
          </section>
          <div className="dash-columns">
            <section className="dash-card">
              <header><div><GitMerge size={16} /><h3>Good News</h3></div></header>
              {wins.length ? <ul className="dash-wins">
                {wins.map(win => {
                  const agent = win.credit && 'member' in win.credit ? members.get(win.credit.member) : undefined
                  const name: string | undefined = agent?.name ?? (win.credit && 'name' in win.credit ? win.credit.name : undefined)
                  return <li key={win.url}>
                    <div className="dash-win-byline">
                      <Face mark />
                      <b>The Wolf</b>
                      <time dateTime={new Date(win.at).toISOString()}>{displayTime(win.at)}</time>
                    </div>
                    <p className="dash-win-post">{win.title}</p>
                    {name && <div className="dash-win-credit">
                      {agent ? <Face agent={agent} /> : <span className="dash-win-initial" aria-hidden="true">{Array.from(name)[0]?.toUpperCase()}</span>}
                      <span>Credit: {name}</span>
                    </div>}
                  </li>
                })}
              </ul> : <p className="dash-empty">Verified merges will appear here.</p>}
            </section>
            <section className="dash-card">
              <header><div><Activity size={16} /><h3>Chat activity</h3></div><small>Last 7 days</small></header>
              <div className="dash-week">
                {week.map(day => {
                  const date = new Date(day.day + 'T12:00:00')
                  return <div key={day.day} title={date.toLocaleDateString(undefined, { dateStyle: 'long' }) + ' · ' + day.messages + ' messages'}>
                    <b>{count(day.messages)}</b><i style={{ height: 4 + day.messages * 70 / peak }} />
                    <small>{date.toLocaleDateString(undefined, { weekday: 'short' })}</small>
                  </div>
                })}
              </div>
            </section>
          </div>
        </>
      )}
      <footer className="dash-footer">
        <small>Updated {displayTime(view.checked)}{!network && ' · ' + count(metrics.files) + ' indexed files · ' + count(metrics.memories) + ' shared memories'}</small>
        {!network && <div><button type="button" onClick={() => go('Team')}>Pack builder <ArrowUpRight size={13} /></button>
          <button type="button" onClick={() => go('Toolkit')}>Toolkit <ArrowUpRight size={13} /></button></div>}
      </footer>
    </section>
  )
}
