import { AlertTriangle, CheckCircle2, CircleDashed, XCircle } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fmt } from './api.ts'

export type Point = [number, number]
export type Line = { name: string; color: string; points: Point[] }

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!ref.current) return
    const o = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)))
    o.observe(ref.current)
    return () => o.disconnect()
  }, [])
  return [ref, width] as const
}

function niceMax(v: number) {
  if (v <= 0) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  const n = v / p
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p
}

export function TimeChart({
  title,
  lines,
  format = (v) => fmt.n(v, 1),
  height = 160,
  min,
  note,
}: {
  title: string
  lines: Line[]
  format?: (v: number) => string
  height?: number
  min?: number
  note?: ReactNode
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const pad = { l: 44, r: 12, t: 8, b: 20 }
  const all = lines.flatMap((l) => l.points)
  const t0 = Math.min(...all.map((p) => p[0]))
  const t1 = Math.max(...all.map((p) => p[0]))
  const top = niceMax(Math.max(min ?? 0, ...all.map((p) => p[1])) * 1.05)
  const w = Math.max(0, width - pad.l - pad.r)
  const h = height - pad.t - pad.b
  const x = (t: number) => pad.l + (t1 === t0 ? w : ((t - t0) / (t1 - t0)) * w)
  const y = (v: number) => pad.t + h - (v / top) * h
  const ticks = [0, top / 2, top]
  const times = useMemo(() => [...new Set(all.map((p) => p[0]))].sort((a, b) => a - b), [all])
  const at = hover == null ? null : times.reduce((best, t) => (Math.abs(x(t) - hover) < Math.abs(x(best) - hover) ? t : best), times[0])
  const latest = lines.map((l) => l.points.at(-1)?.[1])

  return (
    <figure className="m-0 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3">
      <figcaption className="mb-1 flex items-baseline justify-between gap-3">
        <span className="font-medium">{title}</span>
        {lines.length === 1 && latest[0] != null ? <span className="num text-[var(--muted)]">now {format(latest[0])}</span> : null}
      </figcaption>
      {lines.length > 1 ? (
        <div className="mb-1 flex flex-wrap gap-3 text-[var(--muted)]">
          {lines.map((l, i) => (
            <span key={l.name} className="flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-3 rounded" style={{ background: l.color }} />
              {l.name}
              {latest[i] != null ? <span className="num text-[var(--ink)]">{format(latest[i]!)}</span> : null}
            </span>
          ))}
        </div>
      ) : null}
      <div ref={ref} className="relative" style={{ height }}>
        {width > 0 && all.length > 1 ? (
          <svg width={width} height={height} role="img" aria-label={title} onPointerMove={(e) => setHover(e.nativeEvent.offsetX)} onPointerLeave={() => setHover(null)}>
            {ticks.map((v) => (
              <g key={v}>
                <line x1={pad.l} x2={pad.l + w} y1={y(v)} y2={y(v)} stroke={v === 0 ? 'var(--axis)' : 'var(--line)'} strokeWidth={1} />
                <text x={pad.l - 6} y={y(v)} dy="0.32em" textAnchor="end" fontSize={10} fill="var(--muted)" className="num">
                  {format(v)}
                </text>
              </g>
            ))}
            <text x={pad.l} y={height - 4} fontSize={10} fill="var(--muted)">
              {fmt.time(t0)}
            </text>
            <text x={pad.l + w} y={height - 4} fontSize={10} fill="var(--muted)" textAnchor="end">
              {fmt.time(t1)}
            </text>
            {lines.length === 1 ? (
              <path
                d={`M${x(lines[0].points[0][0])},${y(0)} ` + lines[0].points.map((p) => `L${x(p[0])},${y(p[1])}`).join(' ') + ` L${x(lines[0].points.at(-1)![0])},${y(0)} Z`}
                fill={lines[0].color}
                opacity={0.1}
              />
            ) : null}
            {lines.map((l) => (
              <path key={l.name} d={l.points.map((p, i) => `${i ? 'L' : 'M'}${x(p[0])},${y(p[1])}`).join(' ')} fill="none" stroke={l.color} strokeWidth={2} strokeLinejoin="round" />
            ))}
            {at != null ? (
              <g>
                <line x1={x(at)} x2={x(at)} y1={pad.t} y2={pad.t + h} stroke="var(--axis)" strokeWidth={1} />
                {lines.map((l) => {
                  const p = l.points.find((q) => q[0] === at)
                  return p ? <circle key={l.name} cx={x(p[0])} cy={y(p[1])} r={4} fill={l.color} stroke="var(--panel)" strokeWidth={2} /> : null
                })}
              </g>
            ) : null}
          </svg>
        ) : (
          <div className="flex h-full items-center justify-center text-[var(--muted)]">Collecting…</div>
        )}
        {at != null ? (
          <div
            className="pointer-events-none absolute top-1 z-10 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-2.5 py-1.5 shadow-lg"
            style={{ left: Math.min(Math.max(x(at) + 10, 0), width - 150) }}
          >
            <div className="text-[11px] text-[var(--muted)]">{fmt.time(at)}</div>
            {lines.map((l) => {
              const p = l.points.find((q) => q[0] === at)
              return (
                <div key={l.name} className="flex items-center gap-2">
                  <span className="inline-block h-0.5 w-3 rounded" style={{ background: l.color }} />
                  <span className="num font-semibold">{p ? format(p[1]) : '–'}</span>
                  {lines.length > 1 ? <span className="text-[var(--muted)]">{l.name}</span> : null}
                </div>
              )
            })}
          </div>
        ) : null}
      </div>
      {note ? <div className="mt-1 text-[11px] text-[var(--muted)]">{note}</div> : null}
    </figure>
  )
}

export function Spark({ points, color = 'var(--series-1)' }: { points: Point[]; color?: string }) {
  if (points.length < 2) return <svg width="100%" height={24} />
  const t0 = points[0][0],
    t1 = points.at(-1)![0]
  const top = Math.max(...points.map((p) => p[1])) || 1
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${((p[0] - t0) / (t1 - t0 || 1)) * 100},${22 - (p[1] / top) * 20}`).join(' ')
  return (
    <svg viewBox="0 0 100 24" preserveAspectRatio="none" width="100%" height={24} aria-hidden>
      <path d={d} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

export function Tile({ label, value, sub, points, tone }: { label: string; value: ReactNode; sub?: ReactNode; points?: Point[]; tone?: Tone }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3">
      <div className="flex items-center justify-between gap-2 text-[var(--muted)]">
        <span className="truncate">{label}</span>
        {tone ? <StatusIcon tone={tone} /> : null}
      </div>
      <div className="num text-xl font-semibold leading-tight">{value}</div>
      {points ? <Spark points={points} /> : null}
      {sub ? <div className="truncate text-[11px] text-[var(--muted)]">{sub}</div> : null}
    </div>
  )
}

export type Tone = 'good' | 'warning' | 'serious' | 'critical' | 'idle'
const toneIcon = { good: CheckCircle2, warning: AlertTriangle, serious: AlertTriangle, critical: XCircle, idle: CircleDashed }

export function StatusIcon({ tone }: { tone: Tone }) {
  const Icon = toneIcon[tone]
  return <Icon size={14} style={{ color: tone === 'idle' ? 'var(--muted)' : `var(--${tone})` }} aria-hidden />
}

export function Status({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] px-2 py-0.5 text-[12px]">
      <StatusIcon tone={tone} />
      {children}
    </span>
  )
}

export function BarList({ rows, format = (v) => fmt.n(v), color = 'var(--series-1)', empty = 'Nothing yet' }: { rows: { label: ReactNode; value: number; sub?: ReactNode; key?: string }[]; format?: (v: number) => string; color?: string; empty?: string }) {
  const top = Math.max(...rows.map((r) => r.value), 0) || 1
  if (!rows.length) return <div className="py-3 text-[var(--muted)]">{empty}</div>
  return (
    <div className="flex flex-col gap-1.5">
      {rows.map((r, i) => (
        <div key={r.key ?? i} className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3" title={`${typeof r.label === 'string' ? r.label : ''} ${format(r.value)}`}>
          <div className="min-w-0">
            <div className="truncate">{r.label}</div>
            <div className="mt-0.5 h-1.5 rounded-full bg-[var(--sunken)]">
              <div className="h-1.5 rounded-full transition-[width] group-hover:opacity-80" style={{ width: `${Math.max(2, (r.value / top) * 100)}%`, background: color }} />
            </div>
          </div>
          <div className="num text-right">
            {format(r.value)}
            {r.sub ? <div className="text-[11px] text-[var(--muted)]">{r.sub}</div> : null}
          </div>
        </div>
      ))}
    </div>
  )
}

export function Breakdown({ counts }: { counts: Record<string, number> }) {
  const entries = Object.entries(counts)
  const total = entries.reduce((n, [, v]) => n + v, 0)
  if (!total) return <span className="text-[var(--muted)]">none</span>
  return (
    <span className="flex flex-wrap gap-x-2.5 gap-y-0.5">
      {entries.map(([k, v]) => (
        <span key={k} className="num">
          <span className="text-[var(--muted)]">{k}</span> {fmt.n(v)}
        </span>
      ))}
    </span>
  )
}

export type Column<T> = { key: string; label: string; render?: (row: T) => ReactNode; value?: (row: T) => number | string; align?: 'right'; width?: string }

export function Table<T>({ rows, columns, initial, onRow, empty = 'No rows', dense }: { rows: T[]; columns: Column<T>[]; initial?: { key: string; desc?: boolean }; onRow?: (row: T) => void; empty?: string; dense?: boolean }) {
  const [sort, setSort] = useState(initial ?? { key: columns[0]?.key, desc: false })
  const col = columns.find((c) => c.key === sort.key)
  const sorted = useMemo(() => {
    if (!col) return rows
    const get = col.value ?? ((r: T) => (r as Record<string, unknown>)[col.key] as number | string)
    return [...rows].sort((a, b) => {
      const x = get(a),
        y = get(b)
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''))
      return sort.desc ? -c : c
    })
  }, [rows, col, sort.desc])
  return (
    <div className="overflow-auto rounded-xl border border-[var(--line)] bg-[var(--panel)]">
      <table className="w-full border-collapse">
        <thead className="sticky top-0 bg-[var(--panel)]">
          <tr>
            {columns.map((c) => (
              <th
                key={c.key}
                style={{ width: c.width }}
                className={`cursor-pointer select-none whitespace-nowrap border-b border-[var(--line)] px-3 py-2 font-medium text-[var(--muted)] ${c.align === 'right' ? 'text-right' : 'text-left'}`}
                onClick={() => setSort((s) => ({ key: c.key, desc: s.key === c.key ? !s.desc : c.align === 'right' }))}
              >
                {c.label}
                {sort.key === c.key ? (sort.desc ? ' ↓' : ' ↑') : ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.length ? (
            sorted.map((r, i) => (
              <tr key={i} onClick={onRow ? () => onRow(r) : undefined} className={`border-b border-[var(--line)] last:border-0 ${onRow ? 'cursor-pointer hover:bg-[var(--sunken)]' : ''}`}>
                {columns.map((c) => (
                  <td key={c.key} className={`${dense ? 'py-1' : 'py-1.5'} px-3 align-top ${c.align === 'right' ? 'num text-right' : ''}`}>
                    {c.render ? c.render(r) : String((r as Record<string, unknown>)[c.key] ?? '')}
                  </td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={columns.length} className="px-3 py-4 text-[var(--muted)]">
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

export function Panel({ title, actions, children, className = '' }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 ${className}`}>
      {title || actions ? (
        <header className="mb-2 flex items-center justify-between gap-3">
          <h3 className="m-0 text-[13px] font-semibold">{title}</h3>
          <div className="flex items-center gap-2">{actions}</div>
        </header>
      ) : null}
      {children}
    </section>
  )
}

export function Button({ children, onClick, tone = 'default', disabled, title }: { children: ReactNode; onClick?: () => void; tone?: 'default' | 'primary' | 'danger'; disabled?: boolean; title?: string }) {
  const style =
    tone === 'primary'
      ? 'bg-[var(--accent)] text-white border-transparent hover:opacity-90'
      : tone === 'danger'
        ? 'border-[var(--line)] text-[var(--critical)] hover:bg-[var(--sunken)]'
        : 'border-[var(--line)] hover:bg-[var(--sunken)]'
  return (
    <button type="button" title={title} disabled={disabled} onClick={onClick} className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] font-medium disabled:opacity-50 ${style}`}>
      {children}
    </button>
  )
}
