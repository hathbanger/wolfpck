import { useState } from 'react'
import { ArrowUpRight, ChevronDown, Pause, Play, RefreshCw } from 'lucide-react'
import { api } from './cards'
import type { TaskForceBucket, TaskForceSnapshot } from '../runtime/task-force'
import './task-force-card.css'

const BUCKET_META: Array<{ key: TaskForceBucket; label: string; tone: 'ready' | 'moving' | 'blocked' }> = [
  { key: 'ready', label: 'Ready', tone: 'ready' },
  { key: 'ci', label: 'In CI', tone: 'moving' },
  { key: 'threads', label: 'Threads', tone: 'blocked' },
  { key: 'changes', label: 'Changes req.', tone: 'blocked' },
  { key: 'failed', label: 'CI failed', tone: 'blocked' },
  { key: 'conflict', label: 'Conflict', tone: 'blocked' },
  { key: 'draft', label: 'Draft', tone: 'moving' },
]

const FLOW_STAGES: Array<{ key: TaskForceBucket; label: string; tone: 'ready' | 'moving' | 'blocked' }> = [
  { key: 'draft', label: 'Draft', tone: 'moving' },
  { key: 'failed', label: 'CI failed', tone: 'blocked' },
  { key: 'conflict', label: 'Conflict', tone: 'blocked' },
  { key: 'changes', label: 'Changes req.', tone: 'blocked' },
  { key: 'threads', label: 'Threads', tone: 'blocked' },
  { key: 'ci', label: 'In CI', tone: 'moving' },
  { key: 'ready', label: 'Ready', tone: 'ready' },
]

const DEFAULT_VISIBLE_LANES = 6

function formatCadence(minutes: number) {
  if (!minutes || minutes <= 0) return 'Scheduled'
  if (minutes % 1440 === 0) return minutes === 1440 ? 'Every day' : `Every ${minutes / 1440}d`
  if (minutes % 60 === 0) return minutes === 60 ? 'Every hour' : `Every ${minutes / 60}h`
  return `Every ${minutes}m`
}

function formatCountdown(nextAt: number | null) {
  if (!nextAt) return null
  const diffMs = nextAt - Date.now()
  if (diffMs <= 60_000) return 'Due now'
  const mins = Math.round(diffMs / 60_000)
  if (mins < 60) return `Next in ${mins}m`
  const hours = Math.floor(mins / 60)
  const rem = mins % 60
  return rem > 0 ? `Next in ${hours}h ${rem}m` : `Next in ${hours}h`
}

function formatAgo(at: number) {
  const diffSec = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (diffSec < 60) return 'just now'
  const mins = Math.round(diffSec / 60)
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

export function TaskForceCard({
  pack,
  data,
  chat,
  onChanged,
}: {
  pack: string
  data: TaskForceSnapshot
  chat: (thread: string) => void
  onChanged: () => void
}) {
  const [busy, setBusy] = useState<'run' | 'toggle' | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [filter, setFilter] = useState<TaskForceBucket | 'all' | 'active'>('all')
  const [showAll, setShowAll] = useState(false)
  const { routine, funnel, queue, scorecard, squad = [], laps = [] } = data

  if (!routine && funnel.total === 0 && queue.length === 0) return null

  const countdown = routine && !routine.paused ? formatCountdown(routine.nextAt) : null
  const buckets = funnel.buckets
  const activeCount = funnel.active ?? 0
  const comments = scorecard?.comments
  const threadsClear = comments?.threadSources === funnel.total && comments?.openThreads === 0
  const maxStage = Math.max(1, ...FLOW_STAGES.map(({ key }) => buckets?.[key] ?? 0))
  const activeByBucket = new Set<TaskForceBucket>()
  for (const lane of funnel.lanes) {
    if (lane.lastActivity?.active) activeByBucket.add(lane.bucket)
  }
  const activeFilter =
    filter === 'active'
      ? activeCount === 0
        ? 'all'
        : 'active'
      : filter !== 'all' && buckets && (buckets[filter] ?? 0) === 0
        ? 'all'
        : filter
  const filteredLanes =
    activeFilter === 'all'
      ? funnel.lanes
      : activeFilter === 'active'
        ? funnel.lanes.filter((lane) => lane.lastActivity?.active)
        : funnel.lanes.filter((lane) => lane.bucket === activeFilter)
  const visibleLanes = showAll ? filteredLanes : filteredLanes.slice(0, DEFAULT_VISIBLE_LANES)
  const hiddenCount = filteredLanes.length - visibleLanes.length

  async function runNow() {
    if (!routine || busy) return
    setBusy('run')
    setErr(null)
    try {
      await api.command('routineRunNow', { pack, id: routine.id })
      onChanged()
    } catch {
      setErr('Couldn’t start a lap right now.')
    } finally {
      setBusy(null)
    }
  }

  async function togglePause() {
    if (!routine || busy) return
    setBusy('toggle')
    setErr(null)
    try {
      await api.command('chatRoutineControl', {
        pack,
        id: routine.id,
        control: {
          action: routine.paused ? 'resume' : 'pause',
          revision: routine.revision,
        },
      })
      onChanged()
    } catch {
      setErr('Couldn’t update the schedule.')
    } finally {
      setBusy(null)
    }
  }

  function openExternal(url: string) {
    void api.command('openEvidenceLink', { url }).catch(() => {
      setErr('Couldn’t open link.')
    })
  }

  return (
    <section className="dash-card tf-card" aria-label="Task Force">
      <header className="tf-header">
        <div className="tf-title">
          <span
            className="tf-dot"
            data-state={!routine ? 'idle' : routine.paused ? 'paused' : 'live'}
            aria-hidden="true"
          />
          <h3>Task Force</h3>
          {routine && (
            <small className="tf-meta">
              {formatCadence(routine.everyMinutes)}
              {routine.paused ? ' · Paused' : countdown ? ` · ${countdown}` : ''}
              {routine.runs > 0 ? ` · Lap ${routine.runs}` : ''}
            </small>
          )}
        </div>
        {routine && (
          <div className="tf-actions">
            <button type="button" className="tf-btn" disabled={busy !== null} onClick={runNow}>
              <RefreshCw size={13} aria-hidden="true" />
              {busy === 'run' ? 'Starting…' : 'Run lap'}
            </button>
            <button type="button" className="tf-btn" disabled={busy !== null} onClick={togglePause}>
              {routine.paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
              {routine.paused ? 'Resume' : 'Pause'}
            </button>
            <button type="button" className="tf-btn tf-btn-quiet" onClick={() => chat(routine.thread)}>
              {routine.memberName}
              <ArrowUpRight size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </header>

      {err && (
        <p className="tf-error" role="status">
          {err}
        </p>
      )}

      {scorecard && (
        <div
          className="tf-scorecard tf-scorecard-top"
          data-linear={scorecard.linear ? 'true' : undefined}
          aria-label="Autonomy scorecard"
        >
          {scorecard.linear && (
            <div className="tf-metric" data-celebrate={scorecard.linear.closed7d > 0 ? 'true' : undefined}>
              <small>
                {scorecard.linear.reportedProject ? `${scorecard.linear.reportedProject} assigned` : 'Linear assigned'}
              </small>
              <strong>{scorecard.linear.assignedOpen.toLocaleString()}</strong>
              {scorecard.linear.closed7d > 0 && (
                <span className="tf-metric-sub tf-metric-win">
                  {scorecard.linear.closed7d} closed · 7d
                  {scorecard.linear.recentClosed.length > 0
                    ? ` · ${scorecard.linear.recentClosed.slice(0, 3).join(', ')}`
                    : ''}
                </span>
              )}
              {scorecard.linear.updatedAt != null && (
                <span className="tf-metric-sub">
                  {scorecard.linear.reportedProject ? 'Reported' : 'Updated'} {formatAgo(scorecard.linear.updatedAt)}
                </span>
              )}
            </div>
          )}
          <div className="tf-metric">
            <small>Merged PRs · 7d</small>
            <strong>{scorecard.merged7d.toLocaleString()}</strong>
            <span className="tf-metric-sub">
              {funnel.total} open · {activeCount} active
            </span>
          </div>
          {comments && funnel.total > 0 && (
            <div className="tf-metric" data-celebrate={threadsClear && comments.total > 0 ? 'true' : undefined}>
              <small>PR comments</small>
              <strong>{!comments.commentSources ? '—' : comments.total.toLocaleString()}</strong>
              {comments.commentSources < funnel.total && (
                <span className="tf-metric-sub">
                  Count from {comments.commentSources} of {funnel.total} PRs
                </span>
              )}
              <span className={threadsClear ? 'tf-metric-sub tf-metric-win' : 'tf-metric-sub'}>
                {!comments.threadSources
                  ? 'Thread count unavailable'
                  : threadsClear
                    ? 'No open threads'
                    : `${comments.openThreads.toLocaleString()} open ${comments.openThreads === 1 ? 'thread' : 'threads'}${comments.threadSources < funnel.total ? ` on ${comments.threadSources} of ${funnel.total} PRs` : ''}`}
              </span>
            </div>
          )}
          <div className="tf-metric">
            <small>Active wolves</small>
            <strong>{scorecard.activeWolves.toLocaleString()}</strong>
            <span className="tf-metric-sub">{squad.filter((m) => m.state === 'working').length} working now</span>
          </div>
          <div className="tf-metric">
            <small>Shared playbooks</small>
            <strong>{scorecard.playbooks.toLocaleString()}</strong>
            {scorecard.latestPlaybook && <span className="tf-metric-sub">{scorecard.latestPlaybook}</span>}
          </div>
        </div>
      )}

      {funnel.total > 0 && (
        <div className="tf-flow" aria-label="PR pipeline flow">
          {FLOW_STAGES.filter(({ key }) => (buckets?.[key] ?? 0) > 0).map(({ key, label, tone }) => {
            const count = buckets[key] ?? 0
            const pct = Math.max(12, Math.round((count / maxStage) * 100))
            const selected = activeFilter === key
            const hasLive = activeByBucket.has(key)
            return (
              <button
                key={key}
                type="button"
                className="tf-flow-stage"
                aria-pressed={selected}
                data-tone={tone}
                data-active={selected ? 'true' : undefined}
                data-live={hasLive ? 'true' : undefined}
                onClick={() => {
                  setFilter(selected ? 'all' : key)
                  setShowAll(false)
                }}
              >
                <span className="tf-flow-label">
                  {hasLive && <i className="tf-pulse" aria-hidden="true" />}
                  <span>{label}</span>
                </span>
                <strong className="tf-flow-count">{count}</strong>
                <span className="tf-flow-track" aria-hidden="true">
                  <span style={{ width: `${pct}%` }} />
                </span>
              </button>
            )
          })}
          {scorecard && (
            <div className="tf-flow-stage tf-flow-done" data-tone="ready">
              <span className="tf-flow-label">Merged · 7d</span>
              <strong className="tf-flow-count">{scorecard.merged7d}</strong>
              <span className="tf-flow-track" aria-hidden="true">
                <span style={{ width: '100%' }} />
              </span>
            </div>
          )}
        </div>
      )}

      <div className="tf-grid">
        <div className="tf-col-main">
          <div className="tf-funnel">
            <div className="tf-funnel-head">
              <span>Active PR funnel</span>
              <small>
                {funnel.total === 0
                  ? 'No open PRs'
                  : `${activeCount > 0 ? `${activeCount} active · ` : ''}${funnel.total} open`}
              </small>
            </div>
            {funnel.total > 0 && (
              <>
                <div className="tf-tabs" role="tablist" aria-label="Filter pull requests by status">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeFilter === 'all'}
                    className="tf-tab"
                    data-active={activeFilter === 'all' ? 'true' : undefined}
                    onClick={() => {
                      setFilter('all')
                      setShowAll(false)
                    }}
                  >
                    <span>All</span>
                    <small>{funnel.total}</small>
                  </button>
                  {activeCount > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeFilter === 'active'}
                      className="tf-tab"
                      data-tone="ready"
                      data-active={activeFilter === 'active' ? 'true' : undefined}
                      onClick={() => {
                        setFilter(activeFilter === 'active' ? 'all' : 'active')
                        setShowAll(false)
                      }}
                    >
                      <i aria-hidden="true" />
                      <span>Active</span>
                      <small>{activeCount}</small>
                    </button>
                  )}
                  {BUCKET_META.filter(({ key }) => (buckets?.[key] ?? 0) > 0).map(({ key, label, tone }) => {
                    const selected = activeFilter === key
                    return (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        className="tf-tab"
                        data-tone={tone}
                        data-active={selected ? 'true' : undefined}
                        onClick={() => {
                          setFilter(selected ? 'all' : key)
                          setShowAll(false)
                        }}
                      >
                        <i aria-hidden="true" />
                        <span>{label}</span>
                        <small>{buckets[key]}</small>
                      </button>
                    )
                  })}
                </div>
                <ul className="tf-lane-list">
                  {visibleLanes.map((lane) => (
                    <li key={lane.id} data-state={lane.state}>
                      <button type="button" className="tf-lane-row" onClick={() => openExternal(lane.url)}>
                        <span className="tf-lane-top">
                          <span className="tf-lane-main">
                            <i aria-hidden="true" />
                            <strong>#{lane.number}</strong>
                            <span className="tf-lane-title">{lane.title}</span>
                            {lane.base && <span className="tf-lane-base">{lane.base}</span>}
                          </span>
                          <span className="tf-lane-meta">
                            <span className="tf-lane-owner">{lane.owner}</span>
                            <span className="tf-lane-detail" data-state={lane.state}>
                              {lane.detail}
                            </span>
                            <ArrowUpRight size={13} aria-hidden="true" />
                          </span>
                        </span>
                        {lane.lastActivity && (
                          <span
                            className="tf-lane-activity"
                            data-active={lane.lastActivity.active ? 'true' : undefined}
                          >
                            <i aria-hidden="true" />
                            <strong>{lane.lastActivity.wolf}</strong>
                            <span>{formatAgo(lane.lastActivity.at)}</span>
                            <span className="tf-lane-activity-text">{lane.lastActivity.text}</span>
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
                {(hiddenCount > 0 || (showAll && filteredLanes.length > DEFAULT_VISIBLE_LANES)) && (
                  <button
                    type="button"
                    className="tf-btn tf-btn-quiet tf-show-more"
                    onClick={() => setShowAll(!showAll)}
                  >
                    {showAll ? 'Show fewer' : `Show all ${filteredLanes.length}`}
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        <aside className="tf-col-side">
          {squad.length > 0 && (
            <div className="tf-squad tf-side-section" aria-label="Active squad">
              <div className="tf-squad-head">
                <span>Active squad</span>
                <small>{squad.filter((m) => m.state === 'working').length} working</small>
              </div>
              <ul className="tf-squad-list">
                {squad.map((member) => (
                  <li key={member.id} data-state={member.state}>
                    <span className="tf-wolf">
                      <i aria-hidden="true" />
                      <strong>{member.name}</strong>
                    </span>
                    <small className="tf-wolf-counts">
                      {member.openPrs > 0 ? `${member.openPrs} PR${member.openPrs === 1 ? '' : 's'}` : ''}
                      {member.openPrs > 0 && (member.running > 0 || member.queued > 0) ? ' · ' : ''}
                      {member.running > 0
                        ? `${member.running} running`
                        : member.queued > 0
                          ? `${member.queued} queued`
                          : member.openPrs === 0
                            ? 'Idle'
                            : ''}
                    </small>
                    {member.thread && (
                      <button
                        type="button"
                        className="tf-btn tf-btn-quiet"
                        aria-label={`Open chat with ${member.name}`}
                        onClick={() => chat(member.thread!)}
                      >
                        <ArrowUpRight size={13} aria-hidden="true" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="tf-queue tf-side-section">
            <div className="tf-queue-head">
              <span>Your queue</span>
              {queue.length > 0 && <small>{queue.length} waiting</small>}
            </div>
            {queue.length === 0 ? (
              <p className="dash-empty">Nothing waiting on you.</p>
            ) : (
              <ul className="tf-queue-list">
                {queue.map((item) => (
                  <li key={item.id}>
                    <div>
                      <strong>{item.label}</strong>
                      <small>{item.detail}</small>
                    </div>
                    <button
                      type="button"
                      className="tf-btn tf-btn-quiet"
                      aria-label={`${item.actionLabel}: ${item.label}`}
                      onClick={() => {
                        if (item.url) openExternal(item.url)
                        else if (item.thread) chat(item.thread)
                      }}
                    >
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {laps.length > 0 && (
            <details className="tf-laps tf-side-section">
              <summary>
                <span>Lap timeline</span>
                <small>
                  {laps.length} recent <ChevronDown size={13} aria-hidden="true" />
                </small>
              </summary>
              <ul className="tf-lap-list">
                {laps.map((lap) => (
                  <li key={lap.taskId} data-state={lap.state}>
                    <strong>L{lap.slot}</strong>
                    <span className="tf-lap-title">{lap.title}</span>
                    <small>{lap.state}</small>
                    <button
                      type="button"
                      className="tf-btn tf-btn-quiet"
                      aria-label={`Open lap ${lap.slot}`}
                      onClick={() => chat(lap.thread)}
                    >
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </aside>
      </div>
    </section>
  )
}
