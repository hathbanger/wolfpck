import { useState } from 'react'
import { fmt } from '../api.ts'
import { Panel, Table, TimeChart, type Column, type Point } from '../charts.tsx'
import { useLive, usePoll, type Bucket } from '../live.ts'
import { Header, type Overview, type Series } from './overview.tsx'

const latency = (label: string, key: string): Column<Series>[] => [
  { key, label, value: (s) => s.labels[key] ?? '', render: (s) => <span className="mono">{s.labels[key]}</span> },
  { key: 'count', label: 'Calls', align: 'right', value: (s) => s.count, render: (s) => fmt.n(s.count) },
  { key: 'perMinute', label: '/min', align: 'right', value: (s) => s.perMinute, render: (s) => fmt.n(s.perMinute) },
  { key: 'errors', label: 'Errors', align: 'right', value: (s) => s.errors, render: (s) => (s.errors ? <span className="text-[var(--critical)]">{fmt.n(s.errors)}</span> : '0') },
  { key: 'p50', label: 'p50', align: 'right', value: (s) => s.p50 ?? 0, render: (s) => fmt.ms(s.p50) },
  { key: 'p95', label: 'p95', align: 'right', value: (s) => s.p95 ?? 0, render: (s) => fmt.ms(s.p95) },
  { key: 'p99', label: 'p99', align: 'right', value: (s) => s.p99 ?? 0, render: (s) => fmt.ms(s.p99) },
  { key: 'max', label: 'Max', align: 'right', value: (s) => s.max ?? 0, render: (s) => fmt.ms(s.max) },
]

const httpColumns: Column<Series>[] = [
  { key: 'route', label: 'Route', value: (s) => `${s.labels.method} ${s.labels.route}`, render: (s) => <span className="mono">{s.labels.method} {s.labels.route}</span> },
  { key: 'status', label: 'Status', value: (s) => s.labels.status, render: (s) => <span className={Number(s.labels.status) >= 500 ? 'text-[var(--critical)]' : Number(s.labels.status) >= 400 ? 'text-[var(--serious)]' : ''}>{s.labels.status}</span> },
  { key: 'server', label: 'Port', value: (s) => s.labels.server },
  ...latency('', 'x').slice(1),
]

const ranges: [number, string][] = [[60, '1m'], [300, '5m'], [900, '15m'], [3600, '1h'], [86400, '24h'], [604800, '7d']]
type History = { step: number; gauges: Record<string, Point[]>; timelines: Record<'http' | 'commands' | 'broker', Bucket[]> }

export function Performance() {
  const live = useLive()
  const [range, setRange] = useState(300)
  const { data } = usePoll<Overview>('/v1/console/overview', 5000)
  const long = usePoll<History>(range > 900 ? `/v1/console/history?seconds=${range}` : null, 60_000, [range]).data
  const stored = range > 900 && long?.step === 60
  const since = Date.now() - range * 1000
  const cut = (p: [number, number][] = []) => (stored ? p : p.filter(([t]) => t >= since))
  const series = (k: 'http' | 'commands' | 'broker', pick: (b: Bucket) => number): Point[] => (long?.timelines[k] ?? []).map((b) => [b.t * 1000, pick(b)])
  const latencyOf = (k: 'http' | 'commands' | 'broker') => (stored ? series(k, (b) => (b.count ? b.sum / b.count : 0)) : live.latency[k])
  const errorsOf = (k: 'http' | 'commands' | 'broker') => (stored ? series(k, (b) => b.errors) : live.errors[k])
  const g = stored ? long.gauges : range > 900 ? {} : live.history
  return (
    <div>
      <Header title="Performance">
        <div className="flex rounded-lg border border-[var(--line)] p-0.5">
          {ranges.map(([s, label]) => (
            <button key={s} type="button" onClick={() => setRange(s)} className={`rounded-md px-2 py-0.5 ${range === s ? 'bg-[var(--sunken)] font-medium' : 'text-[var(--muted)]'}`}>
              {label}
            </button>
          ))}
        </div>
      </Header>
      <div className="grid gap-3 p-5">
        <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
          <TimeChart title="Mean command latency (ms)" lines={[{ name: 'Commands', color: 'var(--series-1)', points: cut(latencyOf('commands')) }]} format={(v) => fmt.n(v, 1)} min={1} />
          <TimeChart title="Mean HTTP latency (ms)" lines={[{ name: 'HTTP', color: 'var(--series-1)', points: cut(latencyOf('http')) }]} format={(v) => fmt.n(v, 1)} min={1} />
          <TimeChart title="Mean broker latency (ms)" lines={[{ name: 'Broker', color: 'var(--series-1)', points: cut(latencyOf('broker')) }]} format={(v) => fmt.n(v, 0)} min={10} note="Model, connector and verification calls the runtime makes through the server" />
          <TimeChart
            title={stored ? 'Errors (per minute)' : 'Errors (per second)'}
            lines={[
              { name: 'HTTP 5xx', color: 'var(--series-1)', points: cut(errorsOf('http')) },
              { name: 'Commands', color: 'var(--series-2)', points: cut(errorsOf('commands')) },
              { name: 'Broker', color: 'var(--series-3)', points: cut(errorsOf('broker')) },
            ]}
            format={(v) => fmt.n(v, 0)}
            min={1}
          />
          <TimeChart
            title="Event-loop delay (ms)"
            lines={[
              { name: 'p99', color: 'var(--series-1)', points: cut(g['process.event_loop.delay_p99']) },
              { name: 'max', color: 'var(--series-2)', points: cut(g['process.event_loop.delay_max'] ?? []) },
            ]}
            format={(v) => fmt.n(v, 1)}
            min={20}
          />
          <TimeChart title="Garbage collection (ms paused per second)" lines={[{ name: 'GC', color: 'var(--series-1)', points: cut(g['process.gc.ms_per_second']) }]} format={(v) => fmt.n(v, 1)} min={5} />
          <TimeChart title="Event loop busy (%)" lines={[{ name: 'ELU', color: 'var(--series-1)', points: cut(g['process.event_loop.utilization']) }]} format={(v) => fmt.n(v, 0) + '%'} min={10} />
          <TimeChart title="Open file descriptors" lines={[{ name: 'FDs', color: 'var(--series-1)', points: cut(g['process.open_fds']) }]} format={(v) => fmt.n(v, 0)} />
          <TimeChart title="Active handles" lines={[{ name: 'Handles', color: 'var(--series-1)', points: cut(g['process.handles']) }]} format={(v) => fmt.n(v, 0)} />
        </div>
        <Panel title="Runtime commands">
          <Table rows={data?.commands ?? []} columns={latency('Action', 'action')} initial={{ key: 'count', desc: true }} dense empty="No commands yet" />
        </Panel>
        <div className="grid gap-3 xl:grid-cols-2">
          <Panel title="Broker operations">
            <Table rows={data?.broker ?? []} columns={latency('Operation', 'op')} initial={{ key: 'count', desc: true }} dense empty="No broker calls yet" />
          </Panel>
          <Panel title="Garbage collection by kind">
            <Table rows={data?.gc ?? []} columns={latency('Kind', 'kind')} initial={{ key: 'count', desc: true }} dense />
          </Panel>
        </div>
        <Panel title="HTTP routes">
          <Table rows={data?.http ?? []} columns={httpColumns} initial={{ key: 'count', desc: true }} dense />
        </Panel>
        <Panel title="Every gauge">
          <Table
            rows={(data?.gauges ?? []).map((x) => ({ ...x, value: live.gauges[x.name] ?? x.value }))}
            columns={[
              { key: 'name', label: 'Gauge', render: (r) => <span className="mono">{r.name}</span> },
              { key: 'value', label: 'Now', align: 'right', value: (r) => r.value ?? 0, render: (r) => `${fmt.n(r.value, 2)} ${r.unit === '1' ? '' : r.unit}` },
              { key: 'help', label: 'Meaning' },
            ]}
            dense
          />
        </Panel>
      </div>
    </div>
  )
}
