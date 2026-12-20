import { useState } from 'react'
import { api, fmt } from '../api.ts'
import { BarList, Button, Panel, Table, Tile, TimeChart, type Column, type Line, type Point } from '../charts.tsx'
import { usePoll } from '../live.ts'
import { Header } from './overview.tsx'
import { CostLedgerPanel } from './cost-ledger.tsx'
import { BudgetWarning, PriceEditor, SpendChart, SpendTiles, TopSpenders, usd, type Budget, type Money, type Spend } from './spend.tsx'

type Group = { key: string; label: string; calls: number; input: number; cached: number; output: number; reasoning: number; total: number; failed: number; p50?: number | null; p90?: number | null } & Money
type ModelGroup = Group & { provider: string; model: string; billing: 'token' | 'subscription' }
type Usage = {
  hours: number
  packs: { id: string; name: string }[]
  bucket: number
  totals: { calls: number; input: number; cached: number; output: number; reasoning: number; total: number; failed: number; unmeasured: number } & Money
  byModel: ModelGroup[]
  byMember: Group[]
  bySurface: Group[]
  byTier: Group[]
  byPack: Group[]
  series: ({ t: number; model: string; total: number; output: number; calls: number } & Money)[]
  topTasks: ({ task: string; member: string; input: string; calls: number; total: number; output: number; model: string; tier: string; pack: string } & Money)[]
  recent: { at: number; surface: string; provider: string; model: string; effort: string | null; tier: string; total: number; output: number; ms: number | null; outcome: string; measured: number; member: string; pack: string; billing: 'token' | 'subscription'; usd: number | null; reportedUsd: number | null }[]
  rateLimits: { provider: string; at: number; limitName?: string; planType?: string; windows: { name: string; usedPercent: number; windowMinutes?: number; resetsAt?: number }[] }[]
  lightModels: { provider: string; model: string; pack: string; packName: string }[]
  spend: Spend
  budget: Budget
  pricesError?: string
}

const colors = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)']
const ranges = [1, 6, 24, 24 * 7, 24 * 30]
const tok = (v: number | null | undefined) => (v == null ? '–' : v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e4 ? (v / 1e3).toFixed(1) + 'k' : fmt.n(v))
const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) + '%' : '–')
const rangeLabel = (h: number) => (h < 24 ? h + 'h' : h / 24 + 'd')
const windowLabel = (m?: number) => (!m ? '' : m >= 1440 ? Math.round(m / 1440) + '-day' : m >= 60 ? Math.round(m / 60) + '-hour' : m + '-minute')

function modelLines(u: Usage, key: 'total' | 'output' | 'calls'): Line[] {
  const ranked = u.byModel.map((m) => m.label)
  const shown = ranked.slice(0, ranked.length > 4 ? 3 : 4)
  const name = (m: string) => (shown.includes(m) ? m : 'Other')
  const names = [...shown, ...(ranked.length > shown.length ? ['Other'] : [])]
  const times = [...new Set(u.series.map((s) => s.t))].sort((a, b) => a - b)
  const start = Math.floor(u.series.length ? Math.min(u.series[0].t, Date.now() - u.hours * 3_600_000) / u.bucket : 0) * u.bucket
  const grid: number[] = []
  for (let t = start; t <= Date.now(); t += u.bucket) grid.push(t)
  const at = new Map<string, number>()
  for (const s of u.series) at.set(name(s.model) + '\u0000' + s.t, (at.get(name(s.model) + '\u0000' + s.t) ?? 0) + s[key])
  return names.map((n, i) => ({
    name: n,
    color: colors[i],
    points: (grid.length ? grid : times).map((t) => [t, at.get(n + '\u0000' + t) ?? 0] as Point),
  }))
}

const groupColumns = (label: string): Column<Group>[] => [
  { key: 'label', label, value: (g) => g.label, render: (g) => <span className="mono">{g.label}</span> },
  { key: 'calls', label: 'Calls', align: 'right', value: (g) => g.calls, render: (g) => fmt.n(g.calls) },
  { key: 'total', label: 'Tokens', align: 'right', value: (g) => g.total, render: (g) => tok(g.total) },
  { key: 'input', label: 'Input', align: 'right', value: (g) => g.input, render: (g) => tok(g.input) },
  { key: 'cached', label: 'Cached', align: 'right', value: (g) => g.cached, render: (g) => pct(g.cached, g.input) },
  { key: 'output', label: 'Output', align: 'right', value: (g) => g.output, render: (g) => tok(g.output) },
  { key: 'reasoning', label: 'Reasoning', align: 'right', value: (g) => g.reasoning, render: (g) => tok(g.reasoning) },
  { key: 'perCall', label: 'Per call', align: 'right', value: (g) => (g.calls ? g.total / g.calls : 0), render: (g) => tok(g.calls ? Math.round(g.total / g.calls) : 0) },
  { key: 'failed', label: 'Failed', align: 'right', value: (g) => g.failed, render: (g) => (g.failed ? <span className="text-[var(--critical)]">{fmt.n(g.failed)}</span> : '0') },
]

const spendCell = (g: Money & { billing?: string }) =>
  g.unpriced && !g.billed && !g.equivalent ? <span className="text-[var(--warning)]">set a price</span> : g.billing === 'subscription' ? <span title="API-equivalent value of subscription traffic">{usd(g.equivalent)} eq.</span> : usd(g.billed)

const modelColumns: Column<ModelGroup>[] = [
  ...(groupColumns('Model') as Column<ModelGroup>[]),
  { key: 'spend', label: 'Spend', align: 'right', value: (g) => (g.billing === 'subscription' ? g.equivalent : g.billed), render: spendCell },
  { key: 'p50', label: 'p50', align: 'right', value: (g) => g.p50 ?? 0, render: (g) => fmt.ms(g.p50) },
  { key: 'p90', label: 'p90', align: 'right', value: (g) => g.p90 ?? 0, render: (g) => fmt.ms(g.p90) },
]

function LightModels({ u, refresh }: { u: Usage; refresh: () => void }) {
  const pack = u.packs[0]?.id
  const [choice, setChoice] = useState('')
  const [busy, setBusy] = useState(false)
  const { data } = usePoll<{ result?: { models: { id: string; name: string }[] }; models?: { id: string; name: string }[] }>(pack ? `/v1/console/packs/${pack}/models?provider=codex-account` : '', 0, [pack])
  const models = data?.result?.models ?? data?.models ?? []
  const current = (id: string) => u.lightModels.find((l) => l.pack === id && l.provider === 'codex-account')?.model
  const save = async (model: string | null) => {
    setBusy(true)
    try {
      for (const p of u.packs) await api(`/v1/console/packs/${p.id}/light-model`, { provider: 'codex-account', model })
      refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel title="Light model">
      <p className="m-0 mb-3 text-[var(--muted)]">
        Agents mark a handoff <span className="mono">tier: light</span> when a lookup, status check, summary, triage or short draft is enough. Light work runs at low effort on this model; without one it runs at low effort on the agent&apos;s own model.
      </p>
      <div className="mb-3 grid gap-1">
        {u.packs.map((p) => (
          <div key={p.id} className="flex justify-between gap-2">
            <span>{p.name}</span>
            <span className="mono">{current(p.id) ?? 'same model, low effort'}</span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select className="rounded-md border border-[var(--line)] bg-[var(--panel)] px-2 py-1" value={choice} onChange={(e) => setChoice(e.target.value)}>
          <option value="">Choose a ChatGPT account model…</option>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <Button tone="primary" disabled={!choice || busy} onClick={() => save(choice)}>
          Use for light work
        </Button>
        <Button disabled={busy || !u.lightModels.length} onClick={() => save(null)}>
          Clear
        </Button>
      </div>
    </Panel>
  )
}

function Limits({ u }: { u: Usage }) {
  if (!u.rateLimits.length) return <Tile label="Plan limit" value="–" sub="Reported on the next Codex turn" />
  return (
    <>
      {u.rateLimits.flatMap((r) =>
        r.windows.map((w) => (
          <Tile
            key={r.provider + w.name}
            label={`${windowLabel(w.windowMinutes) || w.name} plan limit`}
            value={w.usedPercent + '%'}
            tone={w.usedPercent >= 90 ? 'critical' : w.usedPercent >= 70 ? 'warning' : 'good'}
            sub={w.resetsAt ? 'Resets ' + new Date(w.resetsAt * 1000).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : r.planType ?? r.provider}
          />
        )),
      )}
    </>
  )
}

export function Models() {
  const [hours, setHours] = useState(24)
  const [tick, setTick] = useState(0)
  const { data: u, error } = usePoll<Usage>(`/v1/console/usage?hours=${hours}`, 15000, [hours, tick])
  const [metric, setMetric] = useState<'total' | 'output' | 'calls'>('total')
  return (
    <div>
      <Header title="Models & tokens">
        {ranges.map((h) => (
          <Button key={h} tone={h === hours ? 'primary' : 'default'} onClick={() => setHours(h)}>
            {rangeLabel(h)}
          </Button>
        ))}
      </Header>
      {error ? <div className="p-5 text-[var(--critical)]">{String(error)}</div> : null}
      {!u ? (
        <div className="p-5 text-[var(--muted)]">Loading…</div>
      ) : (
        <div className="grid gap-4 p-5">
          <BudgetWarning u={u} />
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
            <Tile label="Tokens" value={tok(u.totals.total)} sub={`last ${rangeLabel(hours)}`} points={modelLines(u, 'total').reduce<Point[]>((sum, l) => l.points.map((p, i) => [p[0], p[1] + (sum[i]?.[1] ?? 0)]), [])} />
            <Tile label="Model calls" value={fmt.n(u.totals.calls)} sub={u.totals.failed ? `${fmt.n(u.totals.failed)} failed` : 'none failed'} tone={u.totals.failed ? 'warning' : undefined} />
            <Tile label="Input" value={tok(u.totals.input)} sub={`${pct(u.totals.cached, u.totals.input)} from cache`} />
            <Tile label="Output" value={tok(u.totals.output)} sub={`${tok(u.totals.reasoning)} reasoning`} />
            <Tile label="Per call" value={tok(u.totals.calls ? Math.round(u.totals.total / u.totals.calls) : 0)} sub="tokens, average" />
            <Tile label="Light share" value={pct(u.byTier.find((t) => t.key === 'light')?.calls ?? 0, u.totals.calls)} sub="of calls ran light" />
            <Limits u={u} />
          </div>
          <CostLedgerPanel modelSpend={u.spend.month} />
          <SpendTiles u={u} />
          {u.totals.unmeasured ? (
            <div className="text-[11px] text-[var(--muted)]">{fmt.n(u.totals.unmeasured)} calls returned no token counts (local models or older turns). They count as calls with zero tokens.</div>
          ) : null}
          <Panel
            title="By model over time"
            actions={
              <div className="flex gap-1">
                {(['total', 'output', 'calls'] as const).map((m) => (
                  <Button key={m} tone={m === metric ? 'primary' : 'default'} onClick={() => setMetric(m)}>
                    {m === 'total' ? 'Tokens' : m === 'output' ? 'Output' : 'Calls'}
                  </Button>
                ))}
              </div>
            }
          >
            <TimeChart
              title={metric === 'calls' ? 'Model calls per ' + fmt.duration(u.bucket / 1000) : (metric === 'total' ? 'Tokens' : 'Output tokens') + ' per ' + fmt.duration(u.bucket / 1000)}
              lines={modelLines(u, metric)}
              format={metric === 'calls' ? (v) => fmt.n(v) : tok}
              min={0}
              height={200}
              note={!u.series.length ? 'No model calls recorded in this range yet. Usage is recorded from this version on.' : undefined}
            />
          </Panel>
          <Panel title="Spend over time">
            <SpendChart u={u} />
          </Panel>
          <TopSpenders u={u} />
          <Panel title="Models">
            <Table rows={u.byModel} columns={modelColumns} initial={{ key: 'total', desc: true }} empty="No model calls yet" dense />
          </Panel>
          <div className="grid gap-4 lg:grid-cols-3">
            <Panel title="By agent">
              <BarList rows={u.byMember.slice(0, 12).map((g) => ({ key: g.key, label: g.label, value: g.total, sub: `${fmt.n(g.calls)} calls` }))} format={tok} />
            </Panel>
            <Panel title="By kind of work">
              <BarList rows={u.bySurface.map((g) => ({ key: g.key, label: g.label, value: g.total, sub: `${fmt.n(g.calls)} calls` }))} format={tok} color="var(--series-2)" />
            </Panel>
            <Panel title="Light and standard">
              <BarList rows={u.byTier.map((g) => ({ key: g.key, label: g.label, value: g.calls, sub: `${tok(g.total)} tokens · ${tok(g.calls ? Math.round(g.total / g.calls) : 0)} per call` }))} format={(v) => fmt.n(v) + ' calls'} color="var(--series-3)" />
            </Panel>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <Panel title="Most expensive tasks" className="lg:col-span-2">
              <Table
                rows={u.topTasks}
                columns={[
                  { key: 'input', label: 'Task', value: (t) => t.input, render: (t) => <span title={t.task}>{t.input || t.task.slice(0, 8)}</span> },
                  { key: 'member', label: 'Agent', value: (t) => t.member },
                  { key: 'model', label: 'Model', value: (t) => t.model, render: (t) => <span className="mono">{t.model}</span> },
                  { key: 'calls', label: 'Calls', align: 'right', value: (t) => t.calls },
                  { key: 'total', label: 'Tokens', align: 'right', value: (t) => t.total, render: (t) => tok(t.total) },
                  { key: 'billed', label: 'Metered cost', align: 'right', value: (t) => t.billed, render: (t) => usd(t.billed) },
                  { key: 'equivalent', label: 'API-eq.', align: 'right', value: (t) => t.equivalent, render: (t) => usd(t.equivalent) },
                ]}
                initial={{ key: 'total', desc: true }}
                empty="No task calls yet"
                dense
              />
            </Panel>
            <LightModels u={u} refresh={() => setTick((n) => n + 1)} />
          </div>
          {u.byPack.length > 1 ? (
            <Panel title="By Pack">
              <Table rows={u.byPack} columns={[...groupColumns('Pack'), {key:'metered',label:'Metered cost',align:'right',value:g=>g.billed,render:g=>usd(g.billed)}, {key:'equivalent',label:'API-equivalent',align:'right',value:g=>g.equivalent,render:g=>usd(g.equivalent)}]} initial={{ key: 'total', desc: true }} dense />
            </Panel>
          ) : null}
          <PriceEditor u={u} saved={() => setTick((n) => n + 1)} />
          <Panel title="Recent calls">
            <Table
              rows={u.recent}
              columns={[
                { key: 'at', label: 'When', value: (r) => r.at, render: (r) => fmt.ago(r.at) },
                { key: 'member', label: 'Agent', value: (r) => r.member },
                { key: 'surface', label: 'Kind', value: (r) => r.surface },
                { key: 'model', label: 'Model', value: (r) => r.model, render: (r) => <span className="mono">{r.model}{r.effort ? ' · ' + r.effort : ''}</span> },
                { key: 'tier', label: 'Tier', value: (r) => r.tier },
                { key: 'total', label: 'Tokens', align: 'right', value: (r) => r.total, render: (r) => (r.measured ? tok(r.total) : '–') },
                { key: 'usd', label: 'Cost', align: 'right', value: (r) => r.usd ?? -1, render: (r) => (r.reportedUsd != null ? usd(r.reportedUsd) + ' reported' : r.usd == null ? (r.measured ? <span className="text-[var(--warning)]">set a price</span> : '–') : r.billing === 'subscription' ? usd(r.usd) + ' eq.' : usd(r.usd)) },
                { key: 'ms', label: 'Time', align: 'right', value: (r) => r.ms ?? 0, render: (r) => fmt.ms(r.ms) },
                { key: 'outcome', label: 'Result', value: (r) => r.outcome, render: (r) => (r.outcome === 'ok' ? 'ok' : <span className="text-[var(--critical)]">{r.outcome}</span>) },
              ]}
              initial={{ key: 'at', desc: true }}
              empty="No calls yet"
              dense
            />
          </Panel>
        </div>
      )}
    </div>
  )
}
