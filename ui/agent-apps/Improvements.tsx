import { startVisibleInterval } from '../visible-interval'
import { SkillUsage } from './SkillUsage'
import { SkillPitch } from './SkillPitch'
import { ImprovementNews } from './ImprovementNews'
import { CrewFeed } from './CrewFeed'
import { useCallback, useEffect, useRef, useState } from 'react'
import './activity.css'
import { Activity, BookOpen, GitPullRequest, Inbox, Newspaper, Radio, X } from 'lucide-react'
import { api, type Row } from '../cards'
import { Button } from '../Button'
import { RightSidebar } from '../RightSidebar'
import { message } from './useAgentApps'

function SkillStats({ uses, label }: { uses: Row[]; label: string }) {
  const outcomes = [['Applied', 'applied'], ['Failed', 'failed'], ['Skipped', 'skipped'], ['No report', null]] as const
  return <section className="skill-stats" aria-label={label}><strong>{label}</strong>
    {uses.length ? <><small>{uses.length} {uses.length === 1 ? 'load' : 'loads'} · agent-reported outcomes</small>
      <dl>{outcomes.map(([title, value]) => <div key={title}><dt>{title}</dt><dd>{uses.filter(u => (u.outcome ?? null) === value).length}</dd></div>)}</dl></> : <small>No loads yet.</small>}
  </section>
}

const activityLabel: Record<string, string> = {
  'autonomy-enabled': 'Assignment reviews enabled',
  'autonomy-paused': 'Assignment reviews paused',
  'babysitting-monitor-enabled': 'Babysitting monitor started',
  'babysitting-monitor-paused': 'Babysitting monitor paused',
  'babysitting-incident': 'Watch problem detected',
  'engineering-requested': 'Native repair requested',
  'engineering-assigned': 'Engineering assignment delivered',
  'engineering-verifying': 'Source verification requested',
  'engineering-verified': 'Source test passed',
  'engineering-expired': 'Source verification expired',
  'review-expired': 'Stalled review expired',
  'janitor-sweep': 'Stale queue entries closed',
  'babysitting-recovered': 'Watch recovered',
  'no-change': 'Review completed',
  'app-published': 'Miniapp updated',
  active: 'Skill activated',
  disabled: 'Skill disabled',
}
function Contents({ pkg }: { pkg: Row }) {
  return (
    <div className="skill-contents">
      <strong>SKILL.md</strong>
      <pre>{pkg.markdown}</pre>
      {pkg.files?.map((f: Row) => (
        <details key={f.path}>
          <summary>{f.path}</summary>
          <pre>{f.content}</pre>
        </details>
      ))}
    </div>
  )
}
function findingRow(r: Row) {
  const incident = r.snapshot.incident
  return <details className="watch-finding" key={r.id}>
    <summary><GitPullRequest size={16} aria-hidden="true" /><span><strong>PR #{incident.watchNumber}</strong> · {r.snapshot.packName}<small>{incident.kind}</small></span><span className="finding-state">{r.engineeringState
                      ? r.incidentResolved ? 'Watch incident closed'
                        : r.engineeringState === 'assigned' ? r.engineer + ' · ' + r.engineeringTaskState
                        : r.engineeringState === 'verified' ? 'Previously blocked suite passed'
                        : r.engineeringState === 'expired' ? 'Expired: the watch ended before its replay'
                        : r.engineeringState === 'paused' ? 'Engineering paused with this monitor'
                        : r.engineeringState === 'blocked' ? 'Source verification still blocked'
                        : 'Awaiting verification in the source Pack'
                      : r.status === 'submitted'
                      ? r.taskState === 'running'
                        ? 'Dexter is investigating'
                        : r.taskState === 'queued'
                          ? 'Queued for Dexter'
                          : r.taskState
                      : r.status === 'no-change'
                        ? 'Reviewed'
                        : r.status === 'published'
                          ? 'Fix published'
                          : r.status === 'expired'
                            ? 'Expired after its retries stalled'
                          : r.status}</span></summary>
    <div><time>{new Date(r.created).toLocaleString()}</time><p>{incident.repairAttempts} repair {incident.repairAttempts === 1 ? 'attempt' : 'attempts'} · {incident.consecutivePollFailures} consecutive poll {incident.consecutivePollFailures === 1 ? 'failure' : 'failures'}</p>{r.diagnosis && <p>{r.diagnosis}</p>}{r.replayBlocker && <p><strong>Source verification blocked:</strong> {r.replayBlocker}</p>}</div>
  </details>
}
export function Improvements({
  pack,
  thread,
  close,
  openAudit,
}: {
  pack: string
  thread: string
  close: () => void
  openAudit?: () => void
}) {
  const [tab, setTab] = useState('Inbox'),
    [data, setData] = useState<Row | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [canaries, setCanaries] = useState<Record<string,string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [pendingMonitor, setPendingMonitor] = useState<{
    id: string
    enabled: boolean
  } | null>(null)
  const [pendingSource, setPendingSource] = useState<{
    id: string
    enabled: boolean
  } | null>(null)
  const [pendingImpact, setPendingImpact] = useState<{ id:string; enabled:boolean } | null>(null)
  const [revision, setRevision] = useState<Row | null>(null)
  const seq = useRef(0)
  const call = useCallback(
    (cmd: string, args: Row = {}) =>
      api.command(cmd, { pack, thread, ...args }),
    [pack, thread],
  )
  const refresh = useCallback(async () => {
    const n = ++seq.current
    const state = await call('workshopState')
    if (n === seq.current) setData(state)
  }, [call])
  useEffect(() => {
    const poll = () => refresh().catch((e) => setError(message(e)))
    void poll()
    const stopPolling = startVisibleInterval(poll, 10_000, { allPacks: true })
    return () => {
      stopPolling()
      ++seq.current
    }
  }, [refresh])
  async function act(fn: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try {
      await fn()
      await refresh()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const requests =
    data?.proposals.filter((p: Row) => p.status === 'pending') ?? []
  const queued =
    data?.reviews.filter(
      (r: Row) =>
        !r.automatic && ['submitted', 'changes-requested'].includes(r.status),
    ) ?? []
  const seed = data?.skills.find(
    (k: Row) => k.name === 'review-execution' && k.scope === 'global',
  )
  function note(id: string, value: string) {
    setNotes((prev) => ({ ...prev, [id]: value }))
  }
  const monitors =
    data?.sources.filter((s: Row) => s.babysitting?.enabled || s.monitor) ?? []
  const findings: Row[] = data?.reviews.filter((r: Row) => r.snapshot.incident) ?? []
  const monitorPanel = (
    <section className="dexter-monitor" aria-label="Babysitting monitor">
      <h3><Radio size={18} aria-hidden="true" /> Babysitting monitor</h3>
      <p>
        Dexter checks for missed polls and repeated repairs while Wolfpack is
        open. Verified fixes and recoveries appear in chat and Inbox.
      </p>
      {!monitors.length && (
        <small>Monitoring starts when a Pack installs Babysitting.</small>
      )}
      {monitors.map((s: Row) => (
        <label key={s.id}>
          <input
            type="checkbox"
            aria-label={'Monitor Babysitting in ' + s.name}
            checked={
              pendingMonitor && pendingMonitor.id === s.id
                ? pendingMonitor.enabled
                : !!s.monitor
            }
            disabled={busy || (!s.babysitting?.enabled && !s.monitor)}
            onChange={(e) => {
              const enabled = e.target.checked
              setPendingMonitor({ id: s.id, enabled })
              void act(() =>
                call('workshopBabysitting', { source: s.id, enabled }),
              ).finally(() => setPendingMonitor(null))
            }}
          />
          <span>
            <strong>{s.name}</strong>
            <small>
              {!s.monitor
                ? 'Monitoring off'
                : !s.babysitting?.enabled
                  ? 'Miniapp disabled'
                  : data?.monitorPaused
                    ? 'Workshop paused'
                    : s.paused
                      ? 'Pack paused'
                      : seed?.status === 'disabled'
                        ? 'Reviews paused · review-execution disabled'
                        : s.monitor.checked
                          ? 'Last checked ' +
                            new Date(s.monitor.checked).toLocaleTimeString()
                          : 'Waiting for first check'}
            </small>
          </span>
        </label>
      ))}
    </section>
  )
  return (
    <RightSidebar
      label="Improvements"
      className="improvements"
      defaultWidth={480}
      close={close}
    >
      <header>
        <h2>Improvements</h2>
        <button aria-label="Close Improvements" onClick={close}>
          <X size={18} />
        </button>
      </header>
      <nav aria-label="Improvement views">
        {['Inbox', 'Crew feed', 'Skills', 'Activity'].map((t) => (
          <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
            {t === 'Activity' ? <Activity /> : t === 'Skills' ? <BookOpen /> : t === 'Crew feed' ? <Newspaper /> : <Inbox />}{t}
          </button>
        ))}
      </nav>
      <section className="improvement-scroll" data-view={tab}>
        {error && <p role="alert">{error}</p>}
        {!data && tab !== 'Crew feed' && <p>Loading…</p>}
        {tab === 'Crew feed' && <CrewFeed call={call} />}
        {data && tab === 'Activity' && monitorPanel}
        {data && tab === 'Inbox' && (
          <>
            {data.blockedMemory?.length > 0 && <details><summary>Memory reviews awaiting attention ({data.blockedMemory.length})</summary>
              <p>These reviews need attention before they can continue.</p>
              {data.blockedMemory.map((job:Row) => <p key={job.task}><code>{job.task}</code> · {job.state} · {job.reason === 'reconciliation' ? 'reconcile the unconfirmed operation' : `retry limit reached (${job.retries})`}</p>)}
            </details>}
            <ImprovementNews key={pack} news={data.news} busy={busy} openAudit={openAudit}
              showExample={event=>void act(()=>call('workshopScoutExample',{event}))}
              memoryFeedback={(event,version,verdict)=>void act(()=>call('workshopMemoryFeedback',{event,version,verdict}))}
              undoMemory={event=>void act(()=>call('workshopUndoMemory',{event}))} review={(ids, reviewed) => void act(async () => {
              for (let i = 0; i < ids.length; i += 25)
                await call('inboxReview', {events: ids.slice(i, i + 25), reviewed})
            })} />
            <details><summary>Babysitting monitor settings</summary>{monitorPanel}</details>
            {data.scout && <details className="autonomy-sources">
              <summary>Skill scout</summary>
              <label><input type="checkbox" checked={data.scout.enabled} disabled={busy}
                onChange={e=>{const enabled=e.target.checked;void act(()=>call('workshopSkillScout',{enabled}))}} />
                Scout daily while Wolfpack is open
              </label>
              {data.scout.bird?.detail && <p>{data.scout.bird.detail}</p>}
              <Button disabled={busy || ['queued','running'].includes(data.scout.last?.state)}
                onClick={()=>void act(()=>call('workshopSkillScout',{run:true}))}>Scout now</Button>
            </details>}
            <details className="autonomy-sources">
              <summary>
                Autonomous reviews ·{' '}
                {data.sources.filter((s: Row) => s.enabled).length} enabled
              </summary>
              <p>
                Dexter reviews completed assignments and watches handoffs and
                miniapp activity in the Packs you select. Sage reviews recent completed conversations for lasting guidance. Open Activity for
                investigations. Confirmed recoveries and releases appear here.
              </p>
              {data.sources.map((source: Row) => (
                <label key={source.id}>
                  <input
                    type="checkbox"
                    checked={
                      pendingSource && pendingSource.id === source.id
                        ? pendingSource.enabled
                        : source.enabled
                    }
                    disabled={busy}
                    onChange={(e) => {
                      const enabled = e.target.checked
                      setPendingSource({ id: source.id, enabled })
                      void act(() =>
                        call('workshopAutonomy', {
                          source: source.id,
                          enabled,
                        }),
                      ).finally(() => setPendingSource(null))
                    }}
                  />
                  <span>{source.name}</span> <small>· <code>{source.id}</code></small>
                </label>
              ))}
              {data.unavailableReviewSources?.map((s: Row) => <p key={s.pack}>Unavailable enrolled Pack: <code>{s.pack}</code>. Its receipts are retained; a replacement requires separate opt-in.</p>)}
              {data.overdueReviews?.map((r: Row) => <p key={r.id}>Overdue review <code>{r.id}</code> · Pack <code>{r.pack}</code> · {r.state} · {r.retries} of 2 retries used. Inspect the original task before retrying.</p>)}
            </details>
            <details className="autonomy-sources">
              <summary>Weekly impact reports · {(data.impactReports ?? []).filter((row: Row) => row.enabled).length} enabled</summary>
              <p>Send a scoped weekly comparison of verified goals, reviews, observable friction and skill use to each subscribed Pack’s Alpha and Chief.</p>
              {data.sources.filter((source: Row) => source.enabled).map((source: Row) => {
                const route=data.impactReports?.find((row: Row) => row.pack===source.id)
                return <label key={source.id}>
                  <input type="checkbox" checked={pendingImpact && pendingImpact.id===source.id ? pendingImpact.enabled : !!route?.enabled} disabled={busy}
                    onChange={event => {
                      const enabled=event.target.checked
                      setPendingImpact({id:source.id,enabled})
                      void act(() => call('workshopImpactReports',{source:source.id,enabled})).finally(()=>setPendingImpact(null))
                    }} />
                  {source.name}
                  {route?.lastPeriod && <small>{new Date(route.lastPeriod).toISOString().slice(0,10)} · {route.alphaDelivered ? 'Alpha received' : 'Alpha pending'} · {route.chiefDelivered ? 'Chief received' : 'Chief pending'}</small>}
                </label>
              })}
            </details>
            {seed?.status === 'disabled' &&
              data.sources.some((s: Row) => s.enabled) && (
                <p>
                  Automatic reviews are paused while review-execution is
                  disabled.
                </p>
              )}
            {seed?.status === 'draft' && (
              <article>
                <h3>Set up execution reviews</h3>
                <p>
                  Inspect and activate Dexter’s review procedure to start
                  submitting assignments.
                </p>
                <Button onClick={() => setTab('Skills')}>
                  Review seed skill
                </Button>
              </article>
            )}
            {requests.map((p: Row) => {
              const source = data.reviews.find(
                (r: Row) => r.id === p.review,
              )?.snapshot
              const records = [
                ...(source?.messages ?? []),
                ...(source?.calls ?? []),
              ]
              const decide = (decision: string) =>
                act(() =>
                  call('workshopDecide', {
                    id: p.id,
                    decision,
                    note: notes[p.id] ?? '',
                    ...(p.canary && decision === 'approve' && {canary:JSON.parse(canaries[p.id] || 'null')}),
                  }),
                )
              return (
                <article key={p.id}>
                  <small>
                    {p.scope} skill · {p.packName} / {p.agent}
                  </small>
                  <h3>{p.name}</h3>
                  <p>{p.problem}</p>
                  {p.canary && <details><summary>Independent canary required</summary><p>{p.canaryReceipt ? 'Gauge’s result reached Dexter.' : p.canaryState ? `Gauge evaluation: ${p.canaryState.replaceAll('_',' ')}.` : 'Waiting for Gauge evaluation.'} Verify the paired fixture readbacks and rollback before attaching the reviewed receipt.</p><pre>{JSON.stringify({proposal:p.id,...p.canary},null,2)}</pre><label>Reviewed canary receipt JSON<textarea maxLength={8192} value={canaries[p.id] ?? ''} onChange={e=>setCanaries({...canaries,[p.id]:e.target.value})}/></label></details>}
                  <h4>Expected benefit</h4>
                  <p>{p.benefit}</p>
                  <h4>Verification</h4>
                  <p>{p.verification}</p>
                  <details>
                    <summary>Source evidence</summary>
                    <small>Assignment {p.source}</small>
                    {source?.nomination && <blockquote>{source.nomination.lesson}</blockquote>}
                    {p.evidence.map((id: string) => {
                      const r = records.find((r) => r.id === id)
                      return (
                        <blockquote key={id}>
                          {r?.text || [r?.tool, r?.outcome].join(' · ')}
                        </blockquote>
                      )
                    })}
                  </details>
                  <details>
                    <summary>Proposed skill contents</summary>
                    <Contents pkg={p.package} />
                  </details>
                  <label>
                    Revision notes
                    <textarea
                      value={notes[p.id] ?? ''}
                      onChange={(e) => note(p.id, e.target.value)}
                    />
                  </label>
                  <div className="actions">
                    <Button
                      variant="default"
                      disabled={busy}
                      onClick={() => decide('approve')}
                    >
                      Approve skill
                    </Button>
                    <Button
                      disabled={busy || !notes[p.id]?.trim()}
                      onClick={() => decide('changes')}
                    >
                      Request changes
                    </Button>
                    <Button disabled={busy} onClick={() => decide('reject')}>
                      Reject
                    </Button>
                  </div>
                </article>
              )
            })}
            {queued.map((r: Row) => (
              <article key={r.id}>
                <small>
                  {r.snapshot.packName} / {r.snapshot.agentName}
                </small>
                <h3>Execution review</h3>
                <p>Dexter’s assignment · {r.taskState}</p>
                {['blocked', 'interrupted'].includes(r.taskState) && (
                  <Button
                    disabled={busy}
                    onClick={() => act(() => call('retry', { id: r.task }))}
                  >
                    Retry review
                  </Button>
                )}
              </article>
            ))}
            {!requests.length &&
              !queued.length &&
              !data.news.some((n: Row) => !n.reviewed) &&
              seed?.status !== 'draft' && (
                <p>
                  {data.sources.some((s: Row) => s.enabled)
                    ? 'You’re caught up.'
                    : 'No proposals awaiting review.'}
                </p>
              )}
          </>
        )}
        {data && tab === 'Skills' && <header className="skill-catalog-intro"><div><h3>Skill library</h3><small>{data.skills.length} skills</small><SkillStats uses={data.usage} label="Across all versions" /></div></header>}
        {data &&
          tab === 'Skills' &&
          data.skills.map((k: Row) => {
            const selected =
              revision &&
              revision.scope === k.scope &&
              revision.owner === k.owner &&
              revision.name === k.name
                ? revision
                : null
            const inspect = (v: number) =>
              act(async () =>
                setRevision(
                  await call('workshopInspect', { key: { ...k, version: v } }),
                ),
              )
            const release = (v: number, status: string) =>
              act(() =>
                call('workshopRelease', {
                  key: { ...k, version: v },
                  status,
                  generation: k.generation,
                }),
              )
            const opportunity = data.guidance?.find((g: Row) => g.name === k.name && g.version === k.version && g.scope === k.scope && g.owner === k.owner)
            const loads = data.usage.filter(
              (u: Row) =>
                u.scope === k.scope &&
                u.owner === k.owner &&
                u.name === k.name &&
                u.version === k.version,
            )
            return (
              <article key={[k.scope, k.owner, k.name].join('/')}>
                <details className="skill-entry">
                  <SkillPitch name={k.name} description={k.description} status={k.status} version={k.version} loads={loads.length} applied={loads.filter((u: Row) => u.outcome === 'applied').length} />
                  <div className="skill-controls"><small>{k.name} · {k.scope}</small><p>{k.description}</p><SkillStats uses={loads} label={`Version ${k.version} stats`} /><small>{opportunity ? `${opportunity.loaded} of ${opportunity.opportunities} recommended reviewed tasks loaded this version.` : "No measured recommendations on reviewed tasks."}</small>
                <div className="actions">
                  {k.versions.map((v: Row) => (
                    <Button
                      key={v.version}
                      disabled={busy}
                      onClick={() => inspect(v.version)}
                    >
                      Inspect v{v.version}
                    </Button>
                  ))}
                </div>
                {selected && (
                  <>
                    <Contents pkg={selected.package} />
                    <div className="actions">
                      <Button
                        disabled={busy}
                        onClick={() =>
                          act(() => call('workshopReveal', { key: selected }))
                        }
                      >
                        Show package files
                      </Button>
                      {(selected.version !== k.version ||
                        k.status !== 'active') && (
                        <Button
                          variant="default"
                          disabled={busy}
                          onClick={() => release(selected.version, 'active')}
                        >
                          {selected.version === k.version
                            ? 'Activate skill'
                            : 'Restore v' + selected.version}
                        </Button>
                      )}
                    </div>
                  </>
                )}
                {k.status === 'active' && (
                  <Button
                    disabled={busy}
                    onClick={() => release(k.version, 'disabled')}
                  >
                    Disable skill
                  </Button>
                )}
                  </div>
                </details>
              </article>
            )
          })}
        {data && tab === 'Activity' && (
          <>
            {!!data.operations?.sources.length && (
              <details>
                <summary>Live Pack activity</summary>
                {data.operations.sources.map((s: Row) => (
                  <p key={s.pack}>
                    {s.name} · through event {s.cursor}
                    {s.snapshot.tasks.length
                      ? ' · ' +
                        s.snapshot.tasks
                          .map(
                            (t: Row) =>
                              t.count + ' ' + t.state.replaceAll('_', ' '),
                          )
                          .join(', ')
                      : ''}
                    {s.gaps ? ' · refreshed after a gap' : ''}
                  </p>
                ))}
                {data.operations.investigations.map((i: Row) => (
                  <article key={i.pack + '/' + i.seq}>
                    <h4>Investigation · event #{i.seq}</h4>
                    {i.handoffReason && (
                      <small>
                        {i.name} · {i.handoffReason === 'runtime-fault'
                          ? 'Engineering investigation · ' + i.state.replaceAll('_', ' ')
                          : i.handoffReason.endsWith('-receipt')
                            ? 'Unverified'
                            : 'Diagnosed · no retry made'}
                      </small>
                    )}
                    <p>{i.diagnosis || i.state}</p>
                  </article>
                ))}
                {data.operations.events.map((e: Row) => (
                  <p key={e.pack + '/' + e.seq}>
                    <small>
                      {e.name} · #{e.seq} ·{' '}
                      {new Date(e.at).toLocaleTimeString()}
                    </small>
                    <br />
                    {e.operation ?? e.kind} · {e.state}
                  </p>
                ))}
              </details>
            )}
            <section className="watch-findings" aria-label="Babysitting findings">
              <h3>Babysitting findings <small>{findings.length}</small></h3>
              {!findings.length && <p>No watch findings yet.</p>}
              {findings.slice(0, 4).map(findingRow)}
              {findings.length > 4 && <details className="older-findings"><summary>Earlier findings ({findings.length - 4})</summary>{findings.slice(4).map(findingRow)}</details>}
            </section>
            <SkillUsage uses={data.usage} feedback={(u) => (
                <details>
                  <summary>Give feedback</summary>
                  <label>
                    Observation
                    <input
                      maxLength={800}
                      value={notes[u.id] ?? ''}
                      onChange={(e) => note(u.id, e.target.value)}
                    />
                  </label>
                  <Button
                    disabled={busy || !notes[u.id]?.trim()}
                    onClick={() =>
                      act(async () => {
                        await call('workshopFeedback', {
                          invocation: u.id,
                          detail: notes[u.id],
                        })
                        note(u.id, '')
                      })
                    }
                  >
                    Save feedback
                  </Button>
                </details>
            )} />
            {data.reviews.some((r: Row) => !r.snapshot.incident) && (
              <h3>Reviewed assignments</h3>
            )}
            {data.reviews
              .filter(
                (r: Row) =>
                  !r.snapshot.incident &&
                  (r.automatic || r.taskState === 'completed'),
              )
              .map((r: Row) => (
                <details key={r.id}>
                  <summary>
                    {r.snapshot.packName} / {r.snapshot.agentName} ·{' '}
                    {r.status === 'submitted' ? r.taskState : r.status}
                  </summary>
                  <p>Assignment {r.source}</p>
                  <p>
                    {r.snapshot.metrics.calls} tool calls ·{' '}
                    {r.snapshot.metrics.failures} failed ·{' '}
                    {Math.round(r.snapshot.metrics.elapsedMs / 1000)} seconds
                  </p>
                </details>
              ))}
            <h3>Review history</h3>
            {data.activity.map((r: Row) => (
              <article key={r.id}>
                <small>{new Date(r.at).toLocaleString()}</small>
                <h4>{activityLabel[r.kind] ?? r.kind.replaceAll('-', ' ')}</h4>
                <p>{r.detail}</p>
              </article>
            ))}
          </>
        )}
      </section>
    </RightSidebar>
  )
}
