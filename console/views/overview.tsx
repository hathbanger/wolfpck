import { fmt } from '../api.ts'
import { BarList, Breakdown, Panel, Status, Tile, TimeChart, type Tone } from '../charts.tsx'
import { usePoll, useLive } from '../live.ts'

export type Series = { name: string; labels: Record<string, string>; count: number; errors: number; perMinute: number; errorsPerMinute: number; mean?: number; p50?: number; p95?: number; p99?: number; max?: number }
export type Overview = {
  server: {
    version: string
    commit?: string | null
    dirty?: boolean
    node: string
    platform: string
    root: string
    pid: number
    port: number
    publicPort: number
    publicUrl?: string
    uptime: number
    runtime: string
    otel: string | null
    model: string
    agentReady: boolean
    eventClients: number
  }
  gauges: { name: string; unit: string; help: string; value?: number }[]
  http: Series[]
  commands: Series[]
  broker: Series[]
  gc: Series[]
  agent: { turns: Series[]; tools: Series[]; tokens: Series[] }
  devices: { id: string; name: string; created: number; lastSeen: number | null; revoked: number | null }[]
  interviews: { id: string; name: string; created: number; turns: number; seat: boolean; usage: { input: number; output: number } }[]
  packs: {
    id: string
    name: string
    paused: boolean
    rows?: number
    tables?: number
    bytes?: { db: number; wal: number; total: number }
    agents?: number
    threads?: number
    segments?: number
    routines?: number
    tasks?: Record<string, number>
    watches?: Record<string, number>
    scannedMs?: number
    error?: string
  }[]
  disk: Record<string, number>
  logs: { total: number; errors: number }
}

export const toneFor = (v: number | null | undefined, warn: number, bad: number): Tone => (v == null ? 'idle' : v >= bad ? 'critical' : v >= warn ? 'warning' : 'good')

export function Header({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-[var(--line)] bg-[var(--page)]/90 px-5 py-3 backdrop-blur">
      <h1 className="m-0 text-base font-semibold">{title}</h1>
      <div className="flex items-center gap-2">{children}</div>
    </header>
  )
}

const sum = (list: Series[], key: 'perMinute' | 'errorsPerMinute' | 'count' | 'errors') => list.reduce((n, s) => n + s[key], 0)

export function Overview() {
  const live = useLive()
  const { data } = usePoll<Overview>('/v1/console/overview', 5000)
  const g = live.gauges
  const h = live.history
  const s = data?.server
  const totalTasks = (data?.packs ?? []).reduce((acc, p) => {
    for (const [k, v] of Object.entries(p.tasks ?? {})) acc[k] = (acc[k] ?? 0) + v
    return acc
  }, {} as Record<string, number>)
  const reqPerMin = data ? sum(data.http, 'perMinute') : undefined
  const errPerMin = data ? sum(data.http, 'errorsPerMinute') + sum(data.commands, 'errorsPerMinute') + sum(data.broker, 'errorsPerMinute') : undefined

  return (
    <div>
      <Header title="Overview">
        {s ? (
          <span className="text-[var(--muted)]">
            v{s.version}{s.commit ? ` · ${s.commit}${s.dirty ? '+' : ''}` : ''} · pid {s.pid} · up {fmt.duration(s.uptime)} · {s.node}
          </span>
        ) : null}
      </Header>
      <div className="grid gap-3 p-5">
        <div className="flex flex-wrap gap-2">
          <Status tone={live.runtime === 'ready' ? 'good' : live.runtime === 'failed' ? 'critical' : 'warning'}>Runtime {live.runtime}</Status>
          {s ? (
            <>
              <Status tone={s.eventClients ? 'good' : 'idle'}>{s.eventClients} event clients</Status>
              <Status tone={s.otel ? 'good' : 'idle'}>{s.otel ? `OTLP → ${s.otel}` : 'OTLP export off'}</Status>
              <Status tone={s.agentReady ? 'good' : 'warning'}>{s.agentReady ? `Assistant ready · ${s.model}` : 'Assistant needs ANTHROPIC_API_KEY'}</Status>
              <Status tone="idle">
                API :{s.port} · interviews :{s.publicPort}
              </Status>
            </>
          ) : null}
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
          <Tile label="CPU" value={`${fmt.n(g['process.cpu.percent'], 1)}%`} points={h['process.cpu.percent']} tone={toneFor(g['process.cpu.percent'], 70, 95)} />
          <Tile label="Memory (RSS)" value={`${fmt.n(g['process.memory.rss'])} MB`} points={h['process.memory.rss']} sub={`heap ${fmt.n(g['process.memory.heap_used'])} MB`} />
          <Tile label="Event loop busy" value={`${fmt.n(g['process.event_loop.utilization'], 1)}%`} points={h['process.event_loop.utilization']} tone={toneFor(g['process.event_loop.utilization'], 60, 90)} />
          <Tile label="Loop delay p99" value={fmt.ms(g['process.event_loop.delay_p99'])} points={h['process.event_loop.delay_p99']} tone={toneFor(g['process.event_loop.delay_p99'], 50, 200)} />
          <Tile label="GC pause" value={`${fmt.n(g['process.gc.ms_per_second'], 1)} ms/s`} points={h['process.gc.ms_per_second']} />
          <Tile label="Requests" value={`${fmt.n(reqPerMin)}/min`} points={live.rates.http} />
          <Tile label="Errors" value={`${fmt.n(errPerMin)}/min`} tone={errPerMin ? 'serious' : 'good'} sub="HTTP 5xx, commands, broker" />
          <Tile label="Handles · FDs" value={`${fmt.n(g['process.handles'])} · ${fmt.n(g['process.open_fds'])}`} points={h['process.open_fds']} />
        </div>
        <div className="grid gap-3 lg:grid-cols-2">
          <TimeChart title="CPU (%)" lines={[{ name: 'CPU', color: 'var(--series-1)', points: h['process.cpu.percent'] ?? [] }]} format={(v) => fmt.n(v, 0) + '%'} min={10} />
          <TimeChart
            title="Memory (MB)"
            lines={[
              { name: 'RSS', color: 'var(--series-1)', points: h['process.memory.rss'] ?? [] },
              { name: 'Heap used', color: 'var(--series-2)', points: h['process.memory.heap_used'] ?? [] },
            ]}
            format={(v) => fmt.n(v, 0)}
          />
          <TimeChart title="Event-loop delay p99 (ms)" lines={[{ name: 'p99', color: 'var(--series-1)', points: h['process.event_loop.delay_p99'] ?? [] }]} format={(v) => fmt.n(v, 1)} min={20} />
          <TimeChart
            title="Throughput (per second)"
            lines={[
              { name: 'HTTP', color: 'var(--series-1)', points: live.rates.http },
              { name: 'Commands', color: 'var(--series-2)', points: live.rates.commands },
              { name: 'Broker', color: 'var(--series-3)', points: live.rates.broker },
            ]}
            format={(v) => fmt.n(v, 0)}
            min={1}
          />
        </div>
        <div className="grid gap-3 lg:grid-cols-3">
          <Panel title={`Packs (${data?.packs.length ?? 0})`}>
            <div className="flex flex-col divide-y divide-[var(--line)]">
              {(data?.packs ?? []).map((p) => (
                <div key={p.id} className="flex flex-col gap-0.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{p.name}</span>
                    <Status tone={p.error ? 'critical' : p.paused ? 'warning' : 'good'}>{p.error ? 'unreadable' : p.paused ? 'paused' : 'running'}</Status>
                  </div>
                  <div className="num text-[12px] text-[var(--muted)]">
                    {fmt.n(p.agents)} agents · {fmt.n(p.threads)} threads · {fmt.n(p.routines)} routines · {fmt.n(p.rows)} rows · {fmt.bytes(p.bytes?.total)}
                  </div>
                </div>
              ))}
            </div>
          </Panel>
          <Panel title="Tasks across Packs">
            <BarList rows={Object.entries(totalTasks).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: k, value: v }))} empty="No tasks yet" />
          </Panel>
          <Panel title="Slowest commands (p95, last 2,048 calls each)">
            <BarList
              rows={(data?.commands ?? [])
                .slice()
                .sort((a, b) => (b.p95 ?? 0) - (a.p95 ?? 0))
                .slice(0, 8)
                .map((c) => ({ label: c.labels.action, value: c.p95 ?? 0, sub: `${fmt.n(c.count)} calls` }))}
              format={fmt.ms}
              empty="No commands yet"
            />
          </Panel>
        </div>
        <div className="grid gap-3 lg:grid-cols-3">
          <Panel title="Disk use under the root">
            <BarList rows={Object.entries(data?.disk ?? {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: k, value: v }))} format={fmt.bytes} />
          </Panel>
          <Panel title="Watches across Packs">
            {(data?.packs ?? []).map((p) => (
              <div key={p.id} className="flex justify-between gap-2 py-1">
                <span>{p.name}</span>
                <Breakdown counts={p.watches ?? {}} />
              </div>
            ))}
          </Panel>
          <Panel title="Recent errors">
            <div className="mono flex max-h-56 flex-col gap-1 overflow-auto">
              {live.logs
                .filter((l) => /error|failed/.test(l.event))
                .slice(-12)
                .reverse()
                .map((l, i) => (
                  <div key={i} className="truncate" title={JSON.stringify(l)}>
                    <span className="text-[var(--muted)]">{l.at.slice(11, 19)}</span> <span className="text-[var(--critical)]">{l.event}</span> {String(l.message ?? l.op ?? '')}
                  </div>
                ))}
              {!live.logs.some((l) => /error|failed/.test(l.event)) ? <span className="text-[var(--muted)]">None in the last {live.logs.length} log lines</span> : null}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  )
}
