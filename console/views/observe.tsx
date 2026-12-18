import { Pause, Play } from 'lucide-react'
import { useMemo, useState } from 'react'
import { fmt } from '../api.ts'
import { Button, Panel, StatusIcon } from '../charts.tsx'
import { useLive, usePoll } from '../live.ts'
import { Header } from './overview.tsx'

type Span = { traceId: string; spanId: string; parentId?: string; name: string; start: number; durationMs: number; status: 'ok' | 'error' | 'unset'; error?: string; attributes: Record<string, unknown> }

export function Traces() {
  const [filter, setFilter] = useState('')
  const [slowOnly, setSlowOnly] = useState(false)
  const [hideConsole, setHideConsole] = useState(true)
  const { data } = usePoll<Span[]>('/v1/console/traces?limit=1000', 3000)
  const [open, setOpen] = useState<string>()
  const traces = useMemo(() => {
    const by = new Map<string, Span[]>()
    for (const s of data ?? []) by.set(s.traceId, [...(by.get(s.traceId) ?? []), s])
    return [...by.values()]
      .map((spans) => {
        const ids = new Set(spans.map((s) => s.spanId))
        const root = spans.find((s) => !s.parentId || !ids.has(s.parentId)) ?? spans[0]
        return { root, spans: spans.sort((a, b) => a.start - b.start), error: spans.some((s) => s.status === 'error') }
      })
      .filter((t) => !(hideConsole && /^GET \/(console|v1\/console|favicon)|^(GET|POST) \/v1\/console\//.test(t.root.name)))
      .filter((t) => (!filter || t.spans.some((s) => s.name.toLowerCase().includes(filter.toLowerCase()))) && (!slowOnly || t.root.durationMs > 100))
      .sort((a, b) => b.root.start - a.root.start)
  }, [data, filter, slowOnly, hideConsole])
  const depth = (s: Span, spans: Span[]): number => {
    const parent = spans.find((p) => p.spanId === s.parentId)
    return parent ? 1 + depth(parent, spans) : 0
  }
  return (
    <div>
      <Header title="Traces">
        <label className="flex items-center gap-1.5 text-[var(--muted)]">
          <input type="checkbox" checked={hideConsole} onChange={(e) => setHideConsole(e.target.checked)} /> Hide console traffic
        </label>
        <label className="flex items-center gap-1.5 text-[var(--muted)]">
          <input type="checkbox" checked={slowOnly} onChange={(e) => setSlowOnly(e.target.checked)} /> Over 100 ms
        </label>
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter span names" className="rounded-md border border-[var(--line)] bg-[var(--sunken)] px-2 py-1 outline-none" />
      </Header>
      <div className="grid gap-2 p-5">
        <div className="text-[12px] text-[var(--muted)]">{traces.length} traces from the last 1,000 spans. Click one for its waterfall.</div>
        {traces.slice(0, 300).map((t) => (
          <div key={t.root.traceId} className="rounded-lg border border-[var(--line)] bg-[var(--panel)]">
            <button type="button" onClick={() => setOpen(open === t.root.traceId ? undefined : t.root.traceId)} className="grid w-full grid-cols-[16px_minmax(0,1fr)_auto_auto] items-center gap-3 px-3 py-1.5 text-left">
              <StatusIcon tone={t.error ? 'critical' : 'good'} />
              <span className="mono truncate">{t.root.name}</span>
              <span className="text-[12px] text-[var(--muted)]">
                {t.spans.length} span{t.spans.length > 1 ? 's' : ''} · {fmt.time(t.root.start)}
              </span>
              <span className="num w-20 text-right font-medium">{fmt.ms(t.root.durationMs)}</span>
            </button>
            {open === t.root.traceId ? (
              <div className="border-t border-[var(--line)] px-3 py-2">
                {t.spans.map((s) => {
                  const offset = ((s.start - t.root.start) / (t.root.durationMs || 1)) * 100
                  const width = Math.max(0.5, (s.durationMs / (t.root.durationMs || 1)) * 100)
                  return (
                    <div key={s.spanId} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_70px] items-center gap-3 py-0.5" title={JSON.stringify(s.attributes)}>
                      <span className="mono truncate" style={{ paddingLeft: depth(s, t.spans) * 14 }}>
                        {s.name}
                        {s.error ? <span className="text-[var(--critical)]"> · {s.error}</span> : null}
                      </span>
                      <div className="relative h-2.5 rounded bg-[var(--sunken)]">
                        <div className="absolute top-0 h-2.5 rounded" style={{ left: `${Math.min(offset, 99.5)}%`, width: `${Math.min(width, 100 - offset)}%`, background: s.status === 'error' ? 'var(--critical)' : 'var(--series-1)' }} />
                      </div>
                      <span className="num text-right">{fmt.ms(s.durationMs)}</span>
                    </div>
                  )
                })}
                <pre className="mono mt-2 max-h-48 overflow-auto rounded-md bg-[var(--sunken)] p-2">{JSON.stringify(t.spans.map((s) => ({ name: s.name, ...s.attributes })), null, 1)}</pre>
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}

export function Logs() {
  const live = useLive()
  const [paused, setPaused] = useState<typeof live.logs>()
  const [filter, setFilter] = useState('')
  const [errorsOnly, setErrorsOnly] = useState(false)
  const lines = (paused ?? live.logs).filter((l) => (!errorsOnly || /error|failed/.test(l.event)) && (!filter || JSON.stringify(l).toLowerCase().includes(filter.toLowerCase())))
  const events = useMemo(() => {
    const c: Record<string, number> = {}
    for (const l of live.logs) c[l.event] = (c[l.event] ?? 0) + 1
    return Object.entries(c).sort((a, b) => b[1] - a[1])
  }, [live.logs])
  return (
    <div className="flex h-full flex-col">
      <Header title="Logs">
        <label className="flex items-center gap-1.5 text-[var(--muted)]">
          <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} /> Errors only
        </label>
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" className="rounded-md border border-[var(--line)] bg-[var(--sunken)] px-2 py-1 outline-none" />
        <Button onClick={() => setPaused(paused ? undefined : [...live.logs])}>
          {paused ? <Play size={12} /> : <Pause size={12} />} {paused ? 'Follow' : 'Pause'}
        </Button>
      </Header>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_220px] gap-3 p-5">
        <div className="mono min-h-0 overflow-auto rounded-xl border border-[var(--line)] bg-[var(--panel)] p-2">
          {lines.slice(-1500).map((l, i) => {
            const { at, event, ...rest } = l
            const bad = /error|failed/.test(event)
            return (
              <div key={i} className="whitespace-pre-wrap break-all py-px">
                <span className="text-[var(--muted)]">{at.slice(11, 23)}</span> <span className={bad ? 'font-semibold text-[var(--critical)]' : 'text-[var(--accent)]'}>{event}</span>{' '}
                {Object.keys(rest).length ? JSON.stringify(rest) : ''}
              </div>
            )
          })}
          {!lines.length ? <div className="text-[var(--muted)]">No log lines match.</div> : null}
        </div>
        <Panel title="Events">
          {events.map(([k, v]) => (
            <button key={k} type="button" onClick={() => setFilter(k)} className="flex w-full justify-between gap-2 py-0.5 text-left hover:text-[var(--accent)]">
              <span className="mono truncate">{k}</span>
              <span className="num">{v}</span>
            </button>
          ))}
        </Panel>
      </div>
    </div>
  )
}
