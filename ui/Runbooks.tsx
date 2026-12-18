import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { stringify } from 'yaml'
import {
  AlertTriangle,
  Archive,
  ArrowUpRight,
  Check,
  CircleDashed,
  FileCode2,
  ListChecks,
  Play,
  Plus,
  ScrollText,
  Sparkles,
  Trash2,
} from 'lucide-react'
import type { RunbookCard, RunbookInput, Skipped } from '../runtime/runbooks'
import { inputTypes } from '../runtime/runbook-schema'
import type { runbookPlan } from '../runtime/library-runs'
import { api } from './cards'
import './runbooks.css'

type Catalog = { home: string; runbooks: RunbookCard[]; skipped: Skipped[]; runs: Record<string, string> }
type Plan = Awaited<ReturnType<typeof runbookPlan>>
type Runs = Plan['runs']
type Tab = 'runbooks' | 'candidates' | 'attention' | 'skipped'
const health = {
  ready: { label: 'Ready', icon: Check },
  'needs-inputs': { label: 'Needs inputs', icon: CircleDashed },
  stale: { label: 'Broken', icon: AlertTriangle },
  retired: { label: 'Retired', icon: Archive },
} as const
const explain = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^.*?Error: (?:Error: )?/, '')
const finished = ['completed', 'cancelled', 'failed', 'blocked', 'interrupted']
const activeRun = (state?: string) => !!state && !finished.includes(state)

// The shelf owns the read, so closing the checklist does not strand a known active run.
function RunbookRunWatch({ pack, path, observe }: { pack: string; path: string; observe: (path: string, runs: Runs) => void }) {
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const runs: Runs = await api.command('libraryRuns', { pack, path })
        if (!live) return
        observe(path, runs)
        if (!activeRun(runs[0]?.state)) return
      } catch {
        // Retry transient read failures without discarding the last observed run.
      }
      if (live) timer = setTimeout(refresh, 2000)
    }
    timer = setTimeout(refresh, 2000)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [pack, path, observe])
  return null
}

export function Runbooks({
  pack,
  homebase,
  chat,
  garden,
  edit,
  initial = '',
}: {
  pack: string
  homebase: string
  initial?: string
  chat: (thread: string) => void
  garden: (review: string) => void
  edit: () => void
}) {
  const [catalog, setCatalog] = useState<Catalog>()
  const [observed, setObserved] = useState(() => new Map<string, Runs>())
  const observe = useCallback((path: string, runs: Runs) => {
    setObserved((previous) => new Map(previous).set(path, runs))
  }, [])
  const runState = (path: string) => observed.has(path) ? observed.get(path)?.[0]?.state : catalog?.runs[path]
  const runPaths = new Set([...Object.keys(catalog?.runs ?? {}), ...observed.keys()])
  const activePaths = [...runPaths].filter((path) => activeRun(runState(path)))
  const [error, setError] = useState('')
  const [tab, setTab] = useState<Tab>('runbooks')
  const [path, setPath] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [attempt, reload] = useState(0)
  const opened = useRef(false)
  useEffect(() => {
    let live = true
    api
      .command('runbookCatalog', { pack })
      .then((c: Catalog) => {
        if (!live) return
        setCatalog(c)
        setError('')
        if (!opened.current && initial) {
          opened.current = true
          const card = c.runbooks.find((r) => r.path === initial)
          const shelved = card && (card.declared || /(?:^|\/)runbooks\//.test(card.path))
          if (card) setTab(card.health.state === 'retired' || card.health.state === 'stale' ? 'attention' : shelved ? 'runbooks' : 'candidates')
        }
      })
      .catch((e: unknown) => live && setError(explain(e)))
    return () => {
      live = false
    }
  }, [pack, attempt])
  const groups = useMemo(() => {
    const all = catalog?.runbooks ?? []
    const shelved = (r: RunbookCard) => r.declared || /(?:^|\/)runbooks\//.test(r.path)
    return {
      runbooks: all.filter((r) => shelved(r) && r.health.state !== 'retired' && r.health.state !== 'stale'),
      candidates: all.filter((r) => !shelved(r) && r.health.state !== 'retired' && r.health.state !== 'stale'),
      attention: all.filter((r) => r.health.state === 'retired' || r.health.state === 'stale'),
    }
  }, [catalog])
  const counts = useMemo(() => {
    const all = catalog?.runbooks ?? []
    return Object.fromEntries(Object.keys(health).map((k) => [k, all.filter((r) => r.health.state === k).length])) as Record<keyof typeof health, number>
  }, [catalog])
  async function cleanup() {
    setBusy(true)
    try {
      const round: { id: string } = await api.command('runbookCleanupRound', { pack })
      garden(round.id)
    } catch (e) {
      setError(explain(e))
    } finally {
      setBusy(false)
    }
  }
  const list = tab === 'skipped' ? [] : groups[tab]
  return (
    <section className="runbooks">
      {activePaths.map((activePath) => (
        <RunbookRunWatch key={activePath} pack={pack} path={activePath} observe={observe} />
      ))}
      <header className="runbooks-head">
        <div className="runbooks-mark">
          <ScrollText size={30} />
        </div>
        <div>
          <h1>Runbooks</h1>
          <p>Procedures your Pack can run. Each one says what it needs before it starts, and who last ran it.</p>
        </div>
        <button className="runbooks-cleanup" disabled={busy || !groups.attention.length} onClick={cleanup}>
          <Trash2 size={14} /> Clean up the shelf{groups.attention.length ? ` (${groups.attention.length})` : ''}
        </button>
      </header>
      {error && (
        <div className="runbooks-error" role="alert">
          {error === 'Unavailable operation'
            ? 'Quit and reopen Wolfpack to load the latest desktop commands.'
            : error}{' '}
          <button onClick={() => reload((n) => n + 1)}>Retry</button>
        </div>
      )}
      {!homebase ? (
        <div className="runbooks-empty">
          <p>Choose a homebase to find its runbooks.</p>
          <button onClick={edit}>Edit Pack</button>
        </div>
      ) : !catalog ? (
        !error && <p className="runbooks-quiet" role="status">Pulling runbooks off the shelf…</p>
      ) : (
        <>
          <div className="runbooks-stats">
            {(Object.keys(health) as (keyof typeof health)[]).map((k) => {
              const H = health[k]
              return (
                <div key={k} className={'runbooks-stat stat-' + k}>
                  <H.icon size={15} />
                  <strong>{counts[k]}</strong>
                  <span>{H.label}</span>
                </div>
              )
            })}
          </div>
          <div className="runbooks-tabs" role="tablist" aria-label="Runbook shelves">
            {(
              [
                ['runbooks', 'Runbooks', groups.runbooks.length],
                ['candidates', 'Candidates', groups.candidates.length],
                ['attention', 'Retired and broken', groups.attention.length],
                ['skipped', 'Not runbooks', catalog.skipped.length],
              ] as const
            ).map(([id, label, n]) => (
              <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => {
                  setTab(id)
                  setPath('')
                }}>
                {label} <small>{n}</small>
              </button>
            ))}
          </div>
          <div className="runbooks-layout">
            <div className="runbooks-shelf">
              {tab === 'candidates' && !!list.length && (
                <p className="runbooks-quiet">Documents with steps but no schema. Open one, check the inferred inputs and save the schema to shelve it as a runbook.</p>
              )}
              {tab === 'skipped' ? (
                <ul className="runbooks-skipped">
                  {catalog.skipped.map((s) => (
                    <li key={s.path}>
                      <code>{s.path}</code>
                      <span>{s.reason}</span>
                    </li>
                  ))}
                </ul>
              ) : !list.length ? (
                <div className="runbooks-empty">
                  <p>
                    {tab === 'runbooks'
                      ? 'No runbooks yet. Add Markdown files under runbooks/ with a front matter schema, or promote a candidate.'
                      : tab === 'candidates'
                        ? 'No candidates. Every procedure in the homebase is already a runbook.'
                        : 'Nothing retired or broken. The shelf is clean.'}
                  </p>
                </div>
              ) : (
                <div className="runbooks-grid">
                  {list.map((r) => {
                    const H = health[r.health.state]
                    const run = runState(r.path)
                    return (
                      <button key={r.path} className={'runbook-tile tile-' + r.health.state + (path === r.path ? ' selected' : '')} onClick={() => setPath(r.path)}>
                        <span className="runbook-badge">
                          <H.icon size={12} /> {H.label}
                        </span>
                        <strong>{r.title}</strong>
                        {r.summary && <span className="runbook-summary">{r.summary}</span>}
                        <span className="runbook-meta">
                          <span>
                            <ListChecks size={12} /> {r.steps.length} {r.steps.length === 1 ? 'step' : 'steps'}
                          </span>
                          <span>
                            <FileCode2 size={12} /> {r.inputs.length} {r.inputs.length === 1 ? 'input' : 'inputs'}
                          </span>
                          {run && <span>Last run {run.replaceAll('_', ' ')}</span>}
                        </span>
                        <code>{r.path}</code>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
            {path && tab !== 'skipped' && (
              <RunbookPanel key={path} pack={pack} path={path} runs={observed.get(path) ?? []} observe={observe} chat={chat} changed={() => reload((n) => n + 1)} close={() => setPath('')} />
            )}
          </div>
        </>
      )}
    </section>
  )
}

function InputField({ input, value, set }: { input: RunbookInput; value: string; set: (v: string) => void }) {
  const label = (
    <span>
      {input.name}
      {input.required && input.default === undefined ? <em> required</em> : null}
      {input.description && <small>{input.description}</small>}
    </span>
  )
  if (input.type === 'boolean')
    return (
      <label className="runbook-field">
        {label}
        <select value={value} onChange={(e) => set(e.target.value)}>
          <option value="">Choose</option>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      </label>
    )
  if (input.type === 'choice')
    return (
      <label className="runbook-field">
        {label}
        <select value={value} onChange={(e) => set(e.target.value)}>
          <option value="">Choose</option>
          {input.options?.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </label>
    )
  return (
    <label className="runbook-field">
      {label}
      <input
        type={input.type === 'number' ? 'number' : input.type === 'url' ? 'url' : 'text'}
        value={value}
        placeholder={input.example ?? (input.default !== undefined ? String(input.default) : input.type)}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  )
}

function RunbookPanel({ pack, path, runs, observe, chat, changed, close }: { pack: string; path: string; runs: Runs; observe: (path: string, runs: Runs) => void; chat: (thread: string) => void; changed: () => void; close: () => void }) {
  const [plan, setPlan] = useState<Plan>()
  const [values, setValues] = useState<Record<string, string>>({})
  const [member, setMember] = useState('')
  const [schema, setSchema] = useState<RunbookInput[]>([])
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const request = useRef(crypto.randomUUID())
  function load(next: Plan) {
    observe(path, next.runs)
    setPlan(next)
    setSchema(next.inputs)
    setMember((m) => m || next.agents[0]?.id || '')
    setValues((v) => Object.fromEntries(next.inputs.map((i) => [i.name, v[i.name] ?? (i.default !== undefined ? String(i.default) : '')])))
  }
  useEffect(() => {
    let live = true
    api.command('runbookPlan', { pack, path })
      .then((next: Plan) => { if (live) load(next) })
      .catch((e: unknown) => { if (live) setError(explain(e)) })
    return () => { live = false }
  }, [pack, path])
  const running = activeRun(runs[0]?.state)
  async function act(fn: () => Promise<unknown>, done: string, updateShelf = false) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await fn()
      load(await api.command('runbookPlan', { pack, path }))
      if (updateShelf) changed()
      setNotice(done)
    } catch (e) {
      setError(explain(e))
    } finally {
      setBusy(false)
    }
  }
  if (!plan) return <aside className="runbook-panel">{error ? <p role="alert">{error}</p> : <p className="runbooks-quiet">Opening…</p>}</aside>
  const H = health[plan.health.state]
  const missing = plan.inputs.filter((i) => i.required && !values[i.name] && i.default === undefined)
  const save = (meta: Record<string, unknown>, done: string) =>
    act(() => api.command('saveRunbookSchema', { pack, path, revision: plan.revision, meta: { title: plan.title, summary: plan.summary || undefined, inputs: schema, ...meta } }), done, true)
  const yaml = stringify({ runbook: true, title: plan.title, ...(plan.summary ? { summary: plan.summary } : {}), inputs: schema }, { lineWidth: 0 })
  return (
    <aside className="runbook-panel" aria-label={plan.title}>
      <div className="runbook-panel-head">
        <span className={'runbook-badge tile-' + plan.health.state}>
          <H.icon size={12} /> {H.label}
        </span>
        <button className="runbooks-text" onClick={close} aria-label="Close runbook">
          Close
        </button>
      </div>
      <h2>{plan.title}</h2>
      {plan.summary && <p className="runbook-lede">{plan.summary}</p>}
      <code className="runbook-path">{path}</code>
      {plan.health.proofs.length > 0 && (
        <div className="runbook-proofs">
          {plan.health.proofs.map((proof) => (
            <p key={proof}>
              <AlertTriangle size={13} /> {proof}
            </p>
          ))}
        </div>
      )}
      <h3>Steps</h3>
      <ol className="runbook-steps">
        {plan.steps.map((s, i) => {
          const result = runs[0]?.steps[i]
          return (
            <li key={i} className={result ? 'step-' + result.status : ''}>
              <span>{s}</span>
              {result && result.status !== 'pending' && <small>{result.status + (result.detail ? ' · ' + result.detail : '')}</small>}
            </li>
          )
        })}
      </ol>
      {plan.health.state !== 'retired' && (
        <>
          <h3>Run it</h3>
          <div className="runbook-form">
            {plan.inputs.map((input) => (
              <InputField key={input.name} input={input} value={values[input.name] ?? ''} set={(v) => setValues((all) => ({ ...all, [input.name]: v }))} />
            ))}
            <label className="runbook-field">
              <span>Agent</span>
              <select value={member} onChange={(e) => setMember(e.target.value)}>
                {plan.agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.score ? ' · fits this runbook' : ''}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="runbooks-primary"
              disabled={busy || running || !member || !plan.steps.length || missing.length > 0}
              onClick={() =>
                act(async () => {
                  await api.command('startRunbook', { pack, path, revision: plan.revision, member, request: request.current, inputs: values })
                  request.current = crypto.randomUUID()
                }, 'Started. Follow it in the agent’s chat.')
              }
            >
              <Play size={14} /> {running ? 'Running…' : 'Run with ' + (plan.agents.find((a) => a.id === member)?.name ?? 'an agent')}
            </button>
            {missing.length > 0 && <small className="runbooks-quiet">Fill in {missing.map((i) => i.name).join(', ')} to start.</small>}
          </div>
        </>
      )}
      {notice && <p role="status" className="runbook-notice">{notice}</p>}
      {error && <p role="alert" className="runbook-error">{error}</p>}
      {runs.length > 0 && (
        <>
          <h3>Recent runs</h3>
          <ul className="runbook-runs">
            {runs.slice(0, 4).map((r) => (
              <li key={r.task}>
                <button className="runbooks-text" onClick={() => chat(r.thread)}>
                  {r.agent} · {r.state.replaceAll('_', ' ')} <ArrowUpRight size={12} />
                </button>
                <small>
                  {new Date(r.started).toLocaleString()} · {r.steps.filter((s) => s.status === 'done').length}/{r.steps.length} done
                </small>
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>
        Input schema <small>{plan.declared ? 'saved in the file' : 'inferred from the document'}</small>
      </h3>
      {!editing ? (
        <div className="runbook-schema">
          {schema.length ? (
            <table>
              <tbody>
                {schema.map((i) => (
                  <tr key={i.name}>
                    <td>
                      <code>{i.name}</code>
                    </td>
                    <td>{i.type}</td>
                    <td>{i.required ? 'required' : 'optional'}</td>
                    <td>{i.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="runbooks-quiet">This runbook takes no inputs.</p>
          )}
          <div className="runbook-actions">
            <button onClick={() => setEditing(true)}>
              <Sparkles size={13} /> {plan.declared ? 'Edit schema' : 'Review and save schema'}
            </button>
            {plan.declared && plan.health.state !== 'retired' && (
              <button disabled={busy} onClick={() => save({ status: 'retired' }, 'Retired. It moves to Retired and broken.')}>
                <Archive size={13} /> Retire
              </button>
            )}
            {plan.health.state === 'retired' && plan.declared && (
              <button disabled={busy} onClick={() => save({ status: 'active' }, 'Restored to the shelf.')}>
                <Check size={13} /> Restore
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="runbook-schema-edit">
          {schema.map((i, n) => (
            <div key={n} className="runbook-schema-row">
              <input aria-label="Input name" value={i.name} onChange={(e) => setSchema((s) => s.map((x, k) => (k === n ? { ...x, name: e.target.value } : x)))} />
              <select aria-label="Input type" value={i.type} onChange={(e) => setSchema((s) => s.map((x, k) => (k === n ? { ...x, type: e.target.value as RunbookInput['type'] } : x)))}>
                {inputTypes.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              <label>
                <input type="checkbox" checked={i.required} onChange={(e) => setSchema((s) => s.map((x, k) => (k === n ? { ...x, required: e.target.checked } : x)))} /> required
              </label>
              <input aria-label="Input description" value={i.description} placeholder="What it is for" onChange={(e) => setSchema((s) => s.map((x, k) => (k === n ? { ...x, description: e.target.value } : x)))} />
              {i.type === 'choice' && (
                <input aria-label="Choices" value={(i.options ?? []).join(', ')} placeholder="a, b, c" onChange={(e) => setSchema((s) => s.map((x, k) => (k === n ? { ...x, options: e.target.value.split(',').map((o) => o.trim()).filter(Boolean) } : x)))} />
              )}
              <button aria-label={'Remove ' + i.name} onClick={() => setSchema((s) => s.filter((_, k) => k !== n))}>
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          <button className="runbooks-text" onClick={() => setSchema((s) => [...s, { name: 'input_' + (s.length + 1), type: 'text', description: '', required: true }])}>
            <Plus size={13} /> Add input
          </button>
          <pre aria-label="Front matter preview">{'---\n' + yaml + '---'}</pre>
          <div className="runbook-actions">
            <button className="runbooks-primary" disabled={busy} onClick={() => save({}, 'Schema saved to ' + path + '.').then(() => setEditing(false))}>
              Save schema to the file
            </button>
            <button
              onClick={() => {
                setSchema(plan.inputs)
                setEditing(false)
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </aside>
  )
}
