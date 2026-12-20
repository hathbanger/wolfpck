import { useEffect, useState } from 'react'
import { api, fmt } from '../api.ts'
import { BarList, Button, Panel, Status, Table, Tile, TimeChart, type Column, type Point } from '../charts.tsx'
import { usePoll } from '../live.ts'

export type Money = { billed: number; equivalent: number; unpriced: number; reportedUsd?: number; reportedCostCalls?: number; estimatedMeteredUsd?: number }
export type Spend = { today: Money; week: Money; month: Money; calendarMonth: Money }
export type Budget = { monthlyUsd: number; billedMonth: number; used: number; exceeded: boolean } | null
type Price = { input: number; cached: number; output: number }
type Billing = 'token' | 'subscription'
type PricesFile = { prices: Record<string, Record<string, Price>>; billing: Record<string, Billing>; monthlyBudgetUsd?: number | null }
type PricesView = { path: string; file: PricesFile; prices: ({ provider: string; model: string; source: 'default' | 'override' } & Price)[]; billing: Record<string, Billing>; monthlyBudgetUsd: number | null; error?: string }
type Spender = { key: string; label: string; sub?: string } & Money
type SpendUsage = {
  hours: number
  bucket: number
  totals: Money
  spend: Spend
  budget: Budget
  pricesError?: string
  byModel: ({ provider: string; model: string; billing: Billing; calls: number } & Spender)[]
  byMember: ({ calls: number } & Spender)[]
  series: ({ t: number } & Money)[]
  topTasks: ({ task: string; input: string; member: string; model: string; pack: string } & Money)[]
}

export const usd = (v: number | null | undefined) =>
  v == null || !Number.isFinite(v) ? '–' : v === 0 ? '$0' : v < 0.01 ? '<$0.01' : v < 1000 ? '$' + v.toFixed(2) : '$' + Math.round(v).toLocaleString()

const tok = (v: number) => (v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e4 ? (v / 1e3).toFixed(1) + 'k' : fmt.n(v))

export function SpendTiles({ u }: { u: SpendUsage }) {
  const windows = [
    ['Today', u.spend.today],
    ['7 days', u.spend.week],
    ['30 days', u.spend.month],
  ] as const
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-7">
      {windows.map(([label, m]) => (
        <Tile key={'b' + label} label={`Metered · ${label}`} value={usd(m.billed)} sub={m.unpriced ? `${tok(m.unpriced)} tokens unpriced` : `${usd(m.reportedUsd ?? 0)} reported across providers · ${usd(m.estimatedMeteredUsd ?? 0)} metered estimates`} tone={m.unpriced ? 'warning' : undefined} />
      ))}
      {windows.map(([label, m]) => (
        <Tile key={'e' + label} label={`API-equivalent · ${label}`} value={usd(m.equivalent)} sub="subscription traffic at API prices" />
      ))}
      <Tile
        label="Monthly budget"
        value={u.budget ? Math.round(u.budget.used * 100) + '%' : '–'}
        sub={u.budget ? `${usd(u.budget.billedMonth)} of ${usd(u.budget.monthlyUsd)} metered this month` : 'Set one in Prices'}
        tone={u.budget ? (u.budget.exceeded ? 'critical' : u.budget.used >= 0.8 ? 'warning' : 'good') : undefined}
      />
    </div>
  )
}

export function BudgetWarning({ u }: { u: SpendUsage }) {
  return (
    <>
      {u.budget?.exceeded ? (
        <div role="alert" className="rounded-xl border border-[var(--critical)] bg-[var(--panel)] p-3">
          <Status tone="critical">Over budget</Status> Metered model cost this month is {usd(u.budget.billedMonth)}, past the {usd(u.budget.monthlyUsd)} monthly budget.
        </div>
      ) : null}
      {u.pricesError ? (
        <div role="alert" className="rounded-xl border border-[var(--warning)] bg-[var(--panel)] p-3">
          <Status tone="warning">Prices ignored</Status> {u.pricesError}
        </div>
      ) : null}
    </>
  )
}

export function SpendChart({ u }: { u: SpendUsage }) {
  const start = Math.floor(Math.min(u.series[0]?.t ?? Date.now(), Date.now() - u.hours * 3_600_000) / u.bucket) * u.bucket
  const sums = new Map<number, Money>()
  for (const s of u.series) {
    const m = sums.get(s.t) ?? { billed: 0, equivalent: 0, unpriced: 0 }
    m.billed += s.billed
    m.equivalent += s.equivalent
    sums.set(s.t, m)
  }
  const grid: number[] = []
  for (let t = start; t <= Date.now(); t += u.bucket) grid.push(t)
  const line = (k: 'billed' | 'equivalent') => grid.map((t) => [t, sums.get(t)?.[k] ?? 0] as Point)
  return (
    <TimeChart
      title={'Spend per ' + fmt.duration(u.bucket / 1000)}
      lines={[
        { name: 'Metered cost', color: 'var(--series-1)', points: line('billed') },
        { name: 'API-equivalent (subscription)', color: 'var(--series-2)', points: line('equivalent') },
      ]}
      format={usd}
      min={0}
      height={180}
      note={!u.series.length ? 'No model calls in this range.' : u.totals.unpriced ? `${tok(u.totals.unpriced)} tokens have no price yet and are not counted.` : undefined}
    />
  )
}

export function TopSpenders({ u }: { u: SpendUsage }) {
  const [kind, setKind] = useState<'billed' | 'equivalent'>(u.totals.billed || !u.totals.equivalent ? 'billed' : 'equivalent')
  const rank = <T extends Money>(rows: T[]) => rows.filter((r) => r[kind] > 0).sort((a, b) => b[kind] - a[kind]).slice(0, 10)
  return (
    <Panel
      title="Top spenders"
      actions={
        <div className="flex gap-1">
          <Button tone={kind === 'billed' ? 'primary' : 'default'} onClick={() => setKind('billed')}>
            Metered
          </Button>
          <Button tone={kind === 'equivalent' ? 'primary' : 'default'} onClick={() => setKind('equivalent')}>
            API-equivalent
          </Button>
        </div>
      }
    >
      <div className="grid gap-4 lg:grid-cols-3">
        <div>
          <div className="mb-2 text-[var(--muted)]">By agent</div>
          <BarList rows={rank(u.byMember).map((g) => ({ key: g.key, label: g.label, value: g[kind], sub: `${fmt.n(g.calls)} calls` }))} format={usd} empty="No priced calls" />
        </div>
        <div>
          <div className="mb-2 text-[var(--muted)]">By task</div>
          <BarList rows={rank(u.topTasks).map((t) => ({ key: t.task, label: <span title={t.task}>{t.input || t.task.slice(0, 8)}</span>, value: t[kind], sub: t.member || t.model }))} format={usd} color="var(--series-2)" empty="No priced tasks" />
        </div>
        <div>
          <div className="mb-2 text-[var(--muted)]">By model</div>
          <BarList rows={rank(u.byModel).map((m) => ({ key: m.key, label: <span className="mono">{m.model}</span>, value: m[kind], sub: m.provider }))} format={usd} color="var(--series-3)" empty="No priced models" />
        </div>
      </div>
    </Panel>
  )
}

type Row = { provider: string; model: string; price?: Price; source: 'default' | 'override' | 'unpriced' | 'new' }
const numberInput = 'w-20 rounded border border-[var(--line)] bg-[var(--sunken)] px-1.5 py-0.5 text-right num'

export function PriceEditor({ u, saved }: { u: SpendUsage; saved: () => void }) {
  const { data, error } = usePoll<PricesView>('/v1/console/prices', 0, [])
  const [draft, setDraft] = useState<PricesFile | null>(null)
  const [adding, setAdding] = useState({ provider: '', model: '' })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [budget, setBudget] = useState('')
  useEffect(() => {
    if (data && !draft) {
      setDraft(structuredClone(data.file))
      setBudget(data.monthlyBudgetUsd == null ? '' : String(data.monthlyBudgetUsd))
    }
  }, [data, draft])
  if (error) return <Panel title="Prices">{String(error)}</Panel>
  if (!data || !draft) return <Panel title="Prices">Loading…</Panel>
  const defaults = new Map(data.prices.filter((p) => p.source === 'default').map((p) => [p.provider + '\u0000' + p.model, p]))
  const rows = new Map<string, Row>()
  for (const p of data.prices) if (p.source === 'default') rows.set(p.provider + '\u0000' + p.model, { provider: p.provider, model: p.model, price: p, source: 'default' })
  for (const m of u.byModel)
    if (m.unpriced > 0 && !rows.has(m.provider + '\u0000' + m.model) && !rows.has(m.provider + '\u0000*'))
      rows.set(m.provider + '\u0000' + m.model, { provider: m.provider, model: m.model, source: 'unpriced' })
  for (const [provider, models] of Object.entries(draft.prices))
    for (const [model, price] of Object.entries(models)) rows.set(provider + '\u0000' + model, { provider, model, price, source: 'override' })
  const list = [...rows.values()].sort((a, b) => (a.source === 'unpriced' ? -1 : 0) - (b.source === 'unpriced' ? -1 : 0) || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model))
  const providers = [...new Set([...Object.keys(data.billing), ...u.byModel.map((m) => m.provider), ...Object.keys(draft.prices)])].sort()
  const billingOf = (p: string): Billing => draft.billing[p] ?? data.billing[p] ?? (p.endsWith('-account') ? 'subscription' : 'token')
  const setPrice = (provider: string, model: string, field: keyof Price, value: string) => {
    const base = draft.prices[provider]?.[model] ?? defaults.get(provider + '\u0000' + model) ?? { input: 0, cached: 0, output: 0 }
    const next = { input: base.input, cached: base.cached, output: base.output, [field]: value === '' ? 0 : Number(value) }
    setDraft({ ...draft, prices: { ...draft.prices, [provider]: { ...draft.prices[provider], [model]: next } } })
  }
  const reset = (provider: string, model: string) => {
    const { [model]: _, ...rest } = draft.prices[provider] ?? {}
    const prices = { ...draft.prices }
    if (Object.keys(rest).length) prices[provider] = rest
    else delete prices[provider]
    setDraft({ ...draft, prices })
  }
  const save = async () => {
    setBusy(true)
    setProblem('')
    try {
      const body: PricesFile = { ...draft, monthlyBudgetUsd: budget.trim() === '' ? null : Number(budget) }
      const next = await api<PricesView>('/v1/console/prices', body)
      setDraft(structuredClone(next.file))
      saved()
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const columns: Column<Row>[] = [
    { key: 'provider', label: 'Provider', value: (r) => r.provider, render: (r) => <span className="mono">{r.provider}</span> },
    { key: 'model', label: 'Model', value: (r) => r.model, render: (r) => <span className="mono">{r.model === '*' ? 'any model' : r.model}</span> },
    ...(['input', 'cached', 'output'] as const).map<Column<Row>>((f) => ({
      key: f,
      label: f === 'cached' ? 'Cached $/1M' : f === 'input' ? 'Input $/1M' : 'Output $/1M',
      align: 'right',
      render: (r) => (
        <input
          aria-label={`${f} price for ${r.provider} ${r.model}`}
          className={numberInput}
          type="number"
          min={0}
          step="any"
          value={r.source === 'unpriced' ? '' : String(r.price?.[f] ?? '')}
          onChange={(e) => setPrice(r.provider, r.model, f, e.target.value)}
        />
      ),
    })),
    {
      key: 'source',
      label: '',
      render: (r) =>
        r.source === 'unpriced' ? (
          <Status tone="warning">set a price</Status>
        ) : r.source === 'override' ? (
          <Button onClick={() => reset(r.provider, r.model)}>{defaults.has(r.provider + '\u0000' + r.model) ? 'Reset' : 'Remove'}</Button>
        ) : (
          <span className="text-[var(--muted)]">default</span>
        ),
    },
  ]
  return (
    <Panel
      title="Prices"
      actions={
        <Button tone="primary" disabled={busy} onClick={save}>
          Save prices
        </Button>
      }
    >
      <p className="m-0 mb-3 text-[var(--muted)]">
        Dollars per million tokens. Cached is the cache-read price. Reasoning is billed as output. Prices apply to every call in the range, past ones included. Saved to <span className="mono">{data.path}</span>.
      </p>
      {problem ? <div className="mb-3 text-[var(--critical)]">{problem}</div> : null}
      {data.error ? <div className="mb-3 text-[var(--warning)]">{data.error}</div> : null}
      <Table rows={list} columns={columns} empty="No prices" dense />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input aria-label="New price provider" placeholder="provider" className="w-32 rounded border border-[var(--line)] bg-[var(--sunken)] px-1.5 py-0.5" value={adding.provider} onChange={(e) => setAdding({ ...adding, provider: e.target.value })} />
        <input aria-label="New price model" placeholder="model, or * for any" className="w-48 rounded border border-[var(--line)] bg-[var(--sunken)] px-1.5 py-0.5" value={adding.model} onChange={(e) => setAdding({ ...adding, model: e.target.value })} />
        <Button
          disabled={!adding.provider.trim() || !adding.model.trim()}
          onClick={() => {
            setPrice(adding.provider.trim(), adding.model.trim(), 'input', '0')
            setAdding({ provider: '', model: '' })
          }}
        >
          Add price
        </Button>
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <div className="mb-2 text-[var(--muted)]">How each provider is paid for</div>
          <div className="grid gap-1">
            {providers.map((p) => (
              <label key={p} className="flex items-center justify-between gap-2">
                <span className="mono">{p}</span>
                <select
                  aria-label={'Billing for ' + p}
                  className="rounded border border-[var(--line)] bg-[var(--sunken)] p-1"
                  value={billingOf(p)}
                  onChange={(e) => setDraft({ ...draft, billing: { ...draft.billing, [p]: e.target.value as Billing } })}
                >
                  <option value="token">Billed per token</option>
                  <option value="subscription">Subscription (API-equivalent only)</option>
                </select>
              </label>
            ))}
          </div>
        </div>
        <div>
          <div className="mb-2 text-[var(--muted)]">Monthly metered-cost budget</div>
          <div className="flex items-center gap-2">
            <span>$</span>
            <input aria-label="Monthly budget in dollars" type="number" min={0} step="any" placeholder="none" className={numberInput + ' w-28'} value={budget} onChange={(e) => setBudget(e.target.value)} />
            <span className="text-[11px] text-[var(--muted)]">Counts reported and estimated metered model cost. Past it, the console warns and logs spend.budget_exceeded.</span>
          </div>
        </div>
      </div>
    </Panel>
  )
}
