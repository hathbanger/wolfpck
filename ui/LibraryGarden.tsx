import { startVisibleInterval } from './visible-interval'
import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  FileText,
  Flower2,
  Leaf,
  RefreshCw,
  Scissors,
  Shovel,
  Sprout,
  Undo2,
  type LucideIcon,
  BookOpenCheck,
} from 'lucide-react'
import type { libraryGarden, gardenStatus } from '../runtime/library-garden'
import type { CodeGarden } from '../runtime/code-garden'
import { isProjectDocument } from '../runtime/project-doc-link'
import { api, type Row } from './cards'
import './library-garden.css'

type Garden = ReturnType<typeof libraryGarden>
type Status = ReturnType<typeof gardenStatus>
const explain = (e: unknown) =>
  String(e instanceof Error ? e.message : e)
const markup = {
  a: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  img: () => null,
}
const note = (text: string) => (
  <Markdown skipHtml remarkPlugins={[remarkGfm]} components={markup}>
    {text}
  </Markdown>
)

type Kind = 'weed' | 'till' | 'seed' | 'prune' | 'doc'
const kinds: Record<Kind, { label: string; plate: string; blurb: string; icon: LucideIcon }> = {
  weed: { label: 'Weeds', plate: 'Pull', blurb: 'Code nothing imports or names', icon: Shovel },
  till: { label: 'Tilling', plate: 'Till', blurb: 'Docs that promise what the code no longer keeps', icon: Leaf },
  seed: { label: 'Seeds', plate: 'Plant', blurb: 'The same logic solved twice', icon: Sprout },
  prune: { label: 'Prunings', plate: 'Prune', blurb: 'Exports with no audience', icon: Scissors },
  doc: { label: 'Docs', plate: 'Tidy', blurb: 'Overlaps, mirrors and stale pages', icon: FileText },
}
const kindOf = (title: string): Kind =>
  /^Pull\b/.test(title) ? 'weed' : /^Till\b/.test(title) ? 'till' : /^Plant\b/.test(title) ? 'seed' : /^Prune\b/.test(title) ? 'prune' : 'doc'
const plates = (g: CodeGarden) => [
  { kind: 'weed' as const, count: g.weeds.length, items: g.weeds.map((w) => ({ name: w.path, proof: w.proof })) },
  { kind: 'till' as const, count: g.tilling.length, items: g.tilling.map((t) => ({ name: t.doc + ' · ' + t.target, proof: t.proof })) },
  { kind: 'seed' as const, count: g.twins.length, items: g.twins.map((t) => ({ name: t.places.map((p) => p.path).join(' ↔ '), proof: t.proof })) },
  { kind: 'prune' as const, count: g.deadExports.length, items: g.deadExports.map((d) => ({ name: d.name + ' · ' + d.path, proof: d.proof })) },
]

export function LibraryGarden({
  pack,
  name,
  home,
  agents,
  reviewId,
  folders,
  initialFolder,
  choose,
  chat,
  read,
  back,
  newReview,
}: {
  pack: string
  name: string
  home: string
  agents: Row[]
  reviewId: string
  choose: (id: string) => void
  chat: (thread: string, event?: string) => void
  read: (path: string) => void
  back: () => void
  folders: string[]
  initialFolder: string
  newReview: (folder: string) => void
}) {
  const [folder, setFolder] = useState(initialFolder)
  const [data, setData] = useState<Garden>()
  const [selected, setSelected] = useState<number[]>([])
  const [member, setMember] = useState(String(agents[0]?.id ?? ''))
  const [instruction, setInstruction] = useState('')
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [attempt, retry] = useState(0)
  const seq = useRef(0),
    lock = useRef(false),
    mounted = useRef(false)
  const request = useRef({ key: '', id: '' })
  const [advanced, setAdvanced] = useState(false)
  const [buffet, setBuffet] = useState<CodeGarden>()
  const [buffetError, setBuffetError] = useState('')
  const [filter, setFilter] = useState<Kind | 'all'>('all')
  useEffect(() => {
    if (!advanced) return
    let alive = true
    setBuffet(undefined)
    setBuffetError('')
    api
      .command('codeGardenPreview', { pack })
      .then((g: CodeGarden) => alive && setBuffet(g))
      .catch((e: unknown) => alive && setBuffetError(explain(e)))
    return () => {
      alive = false
    }
  }, [pack, attempt, advanced])
  function serveRound() {
    void act(async () => {
      const round: { id: string; garden: CodeGarden } = await api.command('codeGardenRound', { pack })
      if (mounted.current) {
        setBuffet(round.garden)
        setFilter('all')
        choose(round.id)
      }
    })
  }
  function sweepShelves() {
    void act(async () => {
      const round: { id: string } = await api.command('librarySweep', { pack })
      if (mounted.current) {
        setFilter('all')
        choose(round.id)
      }
    })
  }
  useEffect(() => {
    let alive = true
    mounted.current = true
    api
      .command('libraryGarden', { pack, review: reviewId })
      .then((result: Garden) => {
        if (alive) {
          setData(result)
          setError('')
        }
      })
      .catch((e: unknown) => {
        if (alive) setError(explain(e))
      })
    return () => {
      alive = false
      mounted.current = false
    }
  }, [pack, reviewId, attempt])
  const id = data?.review?.id ?? ''
  async function refresh() {
    const token = ++seq.current
    const result: Status = await api.command('libraryGardenStatus', {
      pack,
      review: id,
    })
    if (mounted.current && token === seq.current) {
      setData((d) => d && { ...d, ...result })
      setSelected((items) =>
        items.filter((n) => !result.items.some((i) => i.id === n)),
      )
    }
  }
  useEffect(() => {
    if (!data) return
    let polling = false
    const poll = async () => {
      if (polling || lock.current) return
      polling = true
      try {
        await refresh()
      } catch (e) {
        if (mounted.current) setError(explain(e))
      } finally {
        polling = false
      }
    }
    const stopPolling = startVisibleInterval(poll, 2500, { refreshOnWake: true, pack })
    return () => {
      stopPolling()
      seq.current++
    }
  }, [pack, id, !!data])
  async function act(fn: () => Promise<unknown>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    seq.current++
    try {
      await fn()
      if (mounted.current) await refresh()
    } catch (e) {
      if (mounted.current) setError(explain(e))
    } finally {
      lock.current = false
      if (mounted.current) setBusy(false)
    }
  }
  function decide(action: 'assign' | 'restore' | 'keep', items = selected) {
    const key = JSON.stringify([id, action, member, items, instruction])
    if (request.current.key !== key)
      request.current = { key, id: crypto.randomUUID() }
    void act(async () => {
      await api.command('tendLibrary', {
        pack,
        review: id,
        home,
        member: action === 'assign' ? member : undefined,
        items,
        action,
        instruction,
        request: request.current.id,
      })
      if (mounted.current) {
        setSelected([])
        setInstruction('')
        setPreview(false)
      }
    })
  }
  const review = data?.review,
    index = data?.index
  const indexing = index?.state === 'indexing' || index?.state === 'queued'
  const pending = review
    ? review.findings.length - (data?.items.length ?? 0)
    : 0
  const paths = [...new Set(review?.sources.flatMap((s) => s.paths) ?? [])]
  const findings = (review?.findings ?? []).map((f) => ({ ...f, kind: kindOf(f.title) }))
  const present = [...new Set(findings.map((f) => f.kind))]
  const shown = findings.filter((f) => filter === 'all' || f.kind === filter)
  const helper = agents.find((a) => a.id === member)
  const wins = review?.wins
  const [picked, setPicked] = useState<number[]>()
  const [preview, setPreview] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState('')
  const [checked, setChecked] = useState<NonNullable<typeof wins>['proofs']>()
  const winItems = wins?.items ?? []
  const decisions = new Map(data?.items.map((item) => [item.id, item.task]))
  const picks = (picked ?? winItems.map((_, n) => n)).filter((n) => !decisions.has(n))
  const proofs = checked ?? wins?.proofs ?? []
  async function findWins() {
    setScanning(true)
    setScanError('')
    setPreview(false)
    try {
      const round: { id: string } = await api.command('librarySweep', { pack, home, mode: 'findWins', folder: folder.trim().replace(/\/+$/, '') })
      if (mounted.current) choose(round.id)
    } catch (e) {
      if (mounted.current) setScanError(explain(e))
    } finally {
      if (mounted.current) setScanning(false)
    }
  }
  return (
    <section className="library-garden">
      <button className="library-back" onClick={back}>
        <ArrowLeft size={15} /> Library
      </button>
      <header className="runbook-library-heading garden-heading">
        <div className="library-mark">
          <Sprout size={31} />
        </div>
        <div>
          <div className="library-pack">{name}</div>
          <h1>Library garden</h1>
          <p className="garden-motto">Pull, till, plant. Every finding brings its proof.</p>
        </div>
      </header>
      <section aria-label="Find cleanup wins" className="garden-review">
        <button className="garden-serve" disabled={scanning || busy} onClick={() => void findWins()}>
          <Sprout size={16} /> {scanError ? 'Retry cleanup scan' : 'Find cleanup wins'}
        </button>
        <p>Scan {folder.trim() || 'the entire homebase'} for broken local Markdown links. No project files are changed.</p>
        {scanning && <p role="status">Scanning project documents…</p>}
        {scanError && <p role="alert">{scanError}</p>}
        {!scanning && wins && (
          <section aria-label="Cleanup recommendations">
            <h2>Recommendations</h2>
            {!winItems.length && <p role="status">No broken local Markdown links found in this scope.</p>}
            {winItems.map((win, n) => (
              <article className="garden-finding" key={win.path}>
                <h3>Make the links in {win.path} work</h3>
                <p>Update broken links to working destinations. Estimated: {win.missing.length} broken {win.missing.length === 1 ? 'destination' : 'destinations'} → 0.</p>
                <label>
                  <input type="checkbox" aria-label={'Select ' + win.path} checked={picks.includes(n)} disabled={busy || preview || decisions.has(n)} onChange={(e) => setPicked(e.target.checked ? [...picks, n] : picks.filter((i) => i !== n))} />
                  {decisions.has(n) ? 'Already reviewed' : 'Include in batch'}
                </label>
                <details>
                  <summary>Why this?</summary>
                  <p>In <code>{win.path}</code>, these relative Markdown destinations are missing:</p>
                  <ul>{win.missing.map((target) => <li key={target}><code>{target}</code></li>)}</ul>
                </details>
              </article>
            ))}
            {!preview && !!picks.length && <button className="garden-serve" disabled={busy} onClick={() => setPreview(true)}>Queue selected fixes</button>}
            {preview && (
              <section className="garden-tray" aria-label="Batch preview">
                <h3>Batch preview</h3>
                <p>Project: {name} · {wins.folder || 'Entire homebase'}</p>
                <p>Helper: {helper?.name ?? 'Choose a helper under More options'}. Only update links in these files:</p>
                <ul>{picks.map((n) => <li key={n}><code>{winItems[n].path}</code></li>)}</ul>
                <p>No file deletions, pushes, or merges are part of this batch.</p>
                <button className="garden-serve" disabled={busy || !helper || !picks.length} onClick={() => decide('assign', picks)}>Confirm and queue fixes</button>
                <button disabled={busy} onClick={() => setPreview(false)}>Cancel preview</button>
              </section>
            )}
          </section>
        )}
      </section>
      <section className="garden-review" aria-label="What improved">
        <h2>What improved</h2>
        {!proofs.length && <p>No verified gains yet.</p>}
        {winItems.map((win, n) => {
          const proof = proofs.find((p) => p.item === n)
          const task = decisions.get(n)
          const run = task && data?.runs.find((r) => r.task === task)
          return proof ? (
            <article key={win.path}>
              <p><strong>Verified:</strong> {win.path} · {win.missing.length} broken {win.missing.length === 1 ? 'destination' : 'destinations'} → 0.</p>
              <p>Readers can follow the checked relative links without hitting a missing path.</p>
              <details>
                <summary>View verification evidence for {win.path}</summary>
                <p>Local Markdown link path check: {proof.checked} distinct destinations resolved on {new Date(proof.at).toLocaleString()}.</p>
                <button onClick={() => read(win.path)}>Open checked document <ArrowUpRight size={12} /></button>
                {run && run.accessible && <button onClick={() => chat(run.thread, run.event)}>Open assignment <ArrowUpRight size={12} /></button>}
              </details>
            </article>
          ) : run ? <p key={win.path}><strong>{run.state === 'queued' || run.state === 'running' ? 'In progress' : 'Not verified'}:</strong> {win.path} · {win.missing.length} → 0 expected ({run.state.replaceAll('_', ' ')}).</p> : null
        })}
        {wins && data?.runs.some((r) => r.state === 'completed') && <button className="garden-serve" disabled={busy || scanning} onClick={() => void act(async () => {
          const result = await api.command('librarySweep', { pack, home, mode: 'verifyWins', review: id })
          if (mounted.current) setChecked(result)
        })}>Check completed fixes</button>}
      </section>
      <details className="garden-options" onToggle={(e) => setAdvanced(e.currentTarget.open)}>
        <summary>More options</summary>
        <label className="garden-scope">Scan folder <input list="garden-scan-folders" maxLength={4096} value={folder} disabled={scanning || busy} placeholder="Entire homebase" onChange={(e) => { setFolder(e.target.value); setPreview(false) }} /></label>
        <datalist id="garden-scan-folders">{folders.filter(Boolean).map((f) => <option key={f} value={f} />)}</datalist>
      <section className="garden-buffet" aria-label="On the buffet">
        <div className="garden-title">
          <h2>On the buffet</h2>
          <button className="garden-serve" disabled={busy || !buffet} onClick={serveRound}>
            <Flower2 size={15} /> Serve this round
          </button>
          <button className="garden-serve" disabled={busy} onClick={sweepShelves} title="Find documents the code has moved past, dead references and unlinked documents">
            <BookOpenCheck size={15} /> Sweep the shelves
          </button>
        </div>
        {buffetError ? (
          <p className="garden-quiet">{buffetError}</p>
        ) : !buffet ? (
          <p className="garden-quiet garden-walking" role="status">The Librarian is walking the beds…</p>
        ) : (
          <div className="garden-plates">
            {plates(buffet).map((plate) => {
              const k = kinds[plate.kind]
              return (
                <details key={plate.kind} className={'garden-plate plate-' + plate.kind}>
                  <summary>
                    <span className="garden-plate-icon"><k.icon size={17} /></span>
                    <strong>{plate.count}</strong>
                    <span className="garden-plate-label">{k.label}</span>
                    <small>{k.blurb}</small>
                  </summary>
                  {plate.items.length ? (
                    <ul>
                      {plate.items.slice(0, 6).map((item) => (
                        <li key={item.name}>
                          <code>{item.name}</code>
                          <span>{item.proof}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="garden-quiet">Clean bed.</p>
                  )}
                </details>
              )
            })}
            {data?.cleanup !== 'unavailable' && (
              <button className="garden-plate plate-doc garden-plate-action" onClick={() => newReview(folder.trim().replace(/\/+$/, ''))}>
                <span className="garden-plate-icon"><FileText size={17} /></span>
                <strong>Docs</strong>
                <span className="garden-plate-label">{data?.cleanup === 'enable' ? 'Enable and review' : 'Ask for a doc review'}</span>
                <small>{folder ? 'In ' + folder : 'Overlaps, mirrors and stale pages across the homebase'}</small>
              </button>
            )}
          </div>
        )}
        {buffet && <small className="garden-quiet">{buffet.modules} modules walked. Run <code>npm run garden</code> in the homebase for the same report.</small>}
      </section>

      {!data ? (
        <p role="status">Opening garden…</p>
      ) : (
        <div className="garden-layout">
          <section className="garden-review">
            <div className="garden-title">
              <h2>On your plate</h2>
              {agents.length > 0 && (
                <label className="garden-helper">
                  Helper
                  <select aria-label="Helper" value={member} onChange={(e) => setMember(e.target.value)}>
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {data.reviews.length > 0 && (
              <select
                className="garden-chooser"
                aria-label="Saved reviews"
                value={id}
                onChange={(e) => choose(e.target.value)}
              >
                {data.reviews.map((r, i) => (
                  <option key={r.id} value={r.id}>
                    {'Review ' + (data.reviews.length - i) + ' · ' + r.question}
                  </option>
                ))}
              </select>
            )}
            {wins ? <p>Use the recommendations above for this scan. Broader changes require a separate review.</p> : !review ? (
              <p>
                Start a cleanup review or open a saved Librarian answer and
                choose <strong>Send to Pack</strong>.
              </p>
            ) : (
              <>
                <details className="garden-original">
                  <summary>
                    <BookOpen size={15} /> Read the saved answer{' '}
                    <ChevronDown size={14} />
                  </summary>
                  <div className="desk-answer">
                    <strong>{review.question}</strong>
                    {note(review.answer)}
                  </div>
                  <div className="desk-sources">
                    {paths.map((path) =>
                      isProjectDocument(path) ? (
                        <button key={path} onClick={() => read(path)}>
                          {path} <ArrowUpRight size={12} />
                        </button>
                      ) : (
                        <code key={path}>{path}</code>
                      ),
                    )}
                  </div>
                </details>
                <p className="garden-count">
                  {pending
                    ? pending + ' to review'
                    : 'All recommendations reviewed'}
                </p>
                {present.length > 1 && (
                  <div className="garden-filters" role="tablist">
                    {(['all', ...present] as const).map((k) => (
                      <button key={k} role="tab" aria-selected={filter === k} className={filter === k ? 'active' : ''} onClick={() => setFilter(k)}>
                        {k === 'all' ? 'All ' + findings.length : kinds[k].label + ' ' + findings.filter((f) => f.kind === k).length}
                      </button>
                    ))}
                  </div>
                )}
                <div className="garden-findings">
                  {shown.map((f) => {
                    const decision = data.items.find((i) => i.id === f.id)
                    const run =
                      decision?.task &&
                      data.runs.find((r) => r.task === decision.task)
                    return (
                      <article
                        key={f.id}
                        className={
                          'garden-finding finding-' + f.kind +
                          (decision ? ' settled' : '') +
                          (selected.includes(f.id) ? ' selected' : '')
                        }
                      >
                        <div className="garden-finding-title">
                          {decision ? (
                            <Check size={16} />
                          ) : (
                            <input
                              type="checkbox"
                              aria-label={f.title}
                              checked={selected.includes(f.id)}
                              disabled={busy}
                              onChange={(e) =>
                                setSelected((ids) =>
                                  e.target.checked
                                    ? [...ids, f.id]
                                    : ids.filter((i) => i !== f.id),
                                )
                              }
                            />
                          )}
                          <div className="garden-finding-body">
                            <span className="garden-kind">{(() => { const K = kinds[f.kind].icon; return <K size={12} /> })()} {kinds[f.kind].plate}</span>
                            <div className="desk-answer">{note(f.body)}</div>
                          </div>
                        </div>
                        {!decision && (
                          <div className="garden-quick">
                            <button className="garden-primary" disabled={busy || !helper} onClick={() => decide('assign', [f.id])}>
                              Hand to {helper?.name ?? 'an agent'} <ArrowUpRight size={12} />
                            </button>
                            <button disabled={busy} onClick={() => decide('keep', [f.id])}>
                              <Leaf size={12} /> Leave it
                            </button>
                          </div>
                        )}
                        {decision && (
                          <div className="garden-disposition">
                            {run ? (
                              <button
                                disabled={!run.accessible}
                                onClick={() => chat(run.thread, run.event)}
                              >
                                {run.agent} · {run.state.replaceAll('_', ' ')}{' '}
                                <ArrowUpRight size={12} />
                              </button>
                            ) : (
                              <>
                                <span>Kept as is</span>
                                <button
                                  disabled={busy}
                                  onClick={() => decide('restore', [f.id])}
                                >
                                  <Undo2 size={12} /> Reopen
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </article>
                    )
                  })}
                </div>
                {selected.length > 0 && (
                  <div className="garden-actions garden-tray">
                    <label>
                      Hand selected to
                      <select
                        aria-label="Assign to"
                        value={member}
                        onChange={(e) => setMember(e.target.value)}
                      >
                        {agents.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Instructions <small>(optional)</small>
                      <textarea
                        rows={2}
                        maxLength={2000}
                        value={instruction}
                        placeholder="What should the agent change or preserve?"
                        onChange={(e) => setInstruction(e.target.value)}
                      />
                    </label>
                    <div>
                      <button
                        className="garden-primary"
                        disabled={busy || !agents.some((a) => a.id === member)}
                        onClick={() => decide('assign')}
                      >
                        Assign selected ({selected.length})
                      </button>
                      <button disabled={busy} onClick={() => decide('keep')}>
                        <Leaf size={14} /> Keep as is
                      </button>
                    </div>
                    {!agents.length && (
                      <small>Add an agent to this Pack to assign work.</small>
                    )}
                  </div>
                )}
              </>
            )}
          </section>
          <aside className="garden-aside">
            {data.cleanup !== 'unavailable' && (
              <section>
                <h2>Next review</h2>
                <label className="garden-scope">
                  Folder
                  <input
                    list="garden-folders"
                    value={folder}
                    maxLength={4096}
                    placeholder="Entire homebase"
                    onChange={(e) => setFolder(e.target.value)}
                  />
                </label>
                <datalist id="garden-folders">
                  {folders.filter(Boolean).map((f) => (
                    <option key={f} value={f} />
                  ))}
                </datalist>
                <button
                  onClick={() => newReview(folder.trim().replace(/\/+$/, ''))}
                >
                  {data.cleanup === 'enable'
                    ? 'Enable cleanup skill and review'
                    : 'New cleanup review'}{' '}
                  <ArrowUpRight size={14} />
                </button>
              </section>
            )}
            <section>
              <h2>Homebase index</h2>
              <p role="status">
                {indexing
                  ? index?.state === 'queued'
                    ? 'Reindex queued'
                    : 'Indexing files…'
                  : index?.state === 'failed'
                    ? 'Indexing failed'
                    : index?.state === 'degraded'
                      ? 'Partially indexed'
                      : index?.state === 'stale'
                        ? 'Index needs refreshing'
                        : index?.updated
                          ? 'Last indexed ' +
                            new Date(index.updated).toLocaleString()
                          : 'Awaiting first index'}
              </p>
              {index?.issue && <p>{index.issue}</p>}
              <button
                disabled={busy || indexing}
                onClick={() =>
                  void act(() => api.command('reindexGarden', { pack, home }))
                }
              >
                <RefreshCw size={14} /> Reindex now
              </button>
              <small>
                Completed garden assignments automatically refresh the connected
                homebase index.
              </small>
            </section>
            {!!data.runs.length && (
              <section>
                <h2>Assignments</h2>
                {data.runs.map((r) => (
                  <div className="garden-run" key={r.task}>
                    <button
                      disabled={!r.accessible}
                      onClick={() => chat(r.thread, r.event)}
                    >
                      {r.agent} <ArrowUpRight size={13} />
                    </button>
                    <small>
                      {r.state.replaceAll('_', ' ')}
                      {r.indexState
                        ? ' · Reindex ' + r.indexState
                        : r.state === 'completed'
                          ? ' · Awaiting reindex'
                          : ''}
                    </small>
                  </div>
                ))}
              </section>
            )}
          </aside>
        </div>
      )}
      </details>
      {error && <div className="library-error" role="alert">{error} <button onClick={() => retry((n) => n + 1)}>Refresh</button></div>}
    </section>
  )
}
