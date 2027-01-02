import { useState } from 'react'
import { ArrowUpRight, ChevronDown, Pause, Play, RefreshCw } from 'lucide-react'
import { api } from './cards'
import type { TaskForceSnapshot } from '../runtime/task-force'
import './task-force-card.css'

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
  const { routine, funnel, queue, scorecard, squad = [], laps = [] } = data

  if (!routine && funnel.total === 0 && queue.length === 0) return null

  const total = Math.max(1, funnel.total)
  const readyPct = (funnel.ready / total) * 100
  const movingPct = (funnel.moving / total) * 100
  const blockedPct = (funnel.blocked / total) * 100
  const countdown = routine && !routine.paused ? formatCountdown(routine.nextAt) : null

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

      <div className="tf-funnel">
        <div className="tf-funnel-head">
          <span>Active PR funnel</span>
          <small>
            {funnel.total === 0
              ? 'No open PRs'
              : `${funnel.ready} ready · ${funnel.moving} in CI · ${funnel.blocked} blocked`}
          </small>
        </div>
        {funnel.total > 0 && (
          <>
            <div
              className="tf-bar"
              role="img"
              aria-label={`${funnel.ready} ready, ${funnel.moving} in CI, ${funnel.blocked} blocked`}
            >
              {funnel.ready > 0 && <span className="tf-seg ready" style={{ width: `${readyPct}%` }} />}
              {funnel.moving > 0 && <span className="tf-seg moving" style={{ width: `${movingPct}%` }} />}
              {funnel.blocked > 0 && <span className="tf-seg blocked" style={{ width: `${blockedPct}%` }} />}
            </div>
            <div className="tf-lanes">
              {funnel.lanes.map((lane) => (
                <button
                  key={lane.id}
                  type="button"
                  className="tf-chip"
                  data-state={lane.state}
                  title={`${lane.owner} · #${lane.number} (${lane.detail}) — ${lane.title}`}
                  onClick={() => openExternal(lane.url)}
                >
                  <i aria-hidden="true" />
                  <strong>#{lane.number}</strong>
                  <span>{lane.owner}</span>
                  <small>{lane.detail}</small>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="tf-queue">
        <div className="tf-queue-head">
          <span>Your queue</span>
          {queue.length > 0 && <small>{queue.length} waiting on you</small>}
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
                  className="tf-btn"
                  onClick={() => {
                    if (item.url) openExternal(item.url)
                    else if (item.thread) chat(item.thread)
                  }}
                >
                  {item.actionLabel}
                  <ArrowUpRight size={13} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {scorecard && (
        <div className="tf-scorecard" aria-label="Autonomy scorecard">
          <div className="tf-metric">
            <small>Merged PRs · 7d</small>
            <strong>{scorecard.merged7d.toLocaleString()}</strong>
          </div>
          <div className="tf-metric">
            <small>Active wolves</small>
            <strong>{scorecard.activeWolves.toLocaleString()}</strong>
          </div>
          <div className="tf-metric">
            <small>Shared playbooks</small>
            <strong>{scorecard.playbooks.toLocaleString()}</strong>
            {scorecard.latestPlaybook && <span className="tf-metric-sub">{scorecard.latestPlaybook}</span>}
          </div>
        </div>
      )}

      {squad.length > 0 && (
        <div className="tf-squad" aria-label="Active squad">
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

      {laps.length > 0 && (
        <details className="tf-laps">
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
    </section>
  )
}
