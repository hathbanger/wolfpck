import { Camera, Cpu, RotateCw } from 'lucide-react'
import { useState } from 'react'
import { api, fmt } from '../api.ts'
import { BarList, Button, Panel, Status, Table } from '../charts.tsx'
import { usePoll } from '../live.ts'
import { Header, type Overview } from './overview.tsx'

type Profile = { file: string; seconds: number; top: { name: string; where: string; percent: number; ms: number }[] }

export function Operations() {
  const { data } = usePoll<Overview>('/v1/console/overview', 10_000)
  const [seconds, setSeconds] = useState(10)
  const [profile, setProfile] = useState<Profile>()
  const [heap, setHeap] = useState<{ file: string; bytes: number; ms: number }>()
  const [busy, setBusy] = useState<string>()
  const [note, setNote] = useState<string>()
  const run = async (what: string, job: () => Promise<void>) => {
    setBusy(what)
    setNote(undefined)
    try {
      await job()
    } catch (e) {
      setNote((e as Error).message)
    } finally {
      setBusy(undefined)
    }
  }
  const s = data?.server
  return (
    <div>
      <Header title="Operations" />
      <div className="grid gap-3 p-5 xl:grid-cols-2">
        {note ? <div className="text-[var(--critical)] xl:col-span-2">{note}</div> : null}
        <Panel
          title="CPU profile"
          actions={
            <>
              <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} className="rounded-md border border-[var(--line)] bg-[var(--sunken)] px-1.5 py-0.5">
                {[5, 10, 30, 60].map((n) => (
                  <option key={n} value={n}>
                    {n} s
                  </option>
                ))}
              </select>
              <Button tone="primary" disabled={!!busy} onClick={() => run('profile', async () => setProfile(await api('/v1/console/profile', { seconds })))}>
                <Cpu size={12} /> {busy === 'profile' ? `Sampling ${seconds}s…` : 'Record'}
              </Button>
            </>
          }
        >
          {profile ? (
            <>
              <div className="mb-2 text-[12px] text-[var(--muted)]">
                Self time over {profile.seconds}s. Full profile: <code className="mono break-all">{profile.file}</code> (open in Chrome DevTools → Performance)
              </div>
              <BarList
                rows={profile.top.map((f) => ({ label: <span className="mono">{f.name}</span>, value: f.percent, sub: <span className="mono">{f.where.split('/').slice(-2).join('/')}</span> }))}
                format={(v) => v.toFixed(1) + '%'}
              />
            </>
          ) : (
            <div className="text-[var(--muted)]">Samples wolfpackd's main thread with the V8 profiler and lists where the time went.</div>
          )}
        </Panel>
        <Panel
          title="Heap snapshot"
          actions={
            <Button disabled={!!busy} onClick={() => confirm('Writing a heap snapshot pauses wolfpackd for a few seconds and can use as much disk as the heap. Continue?') && run('heap', async () => setHeap(await api('/v1/console/heap-snapshot', {})))}>
              <Camera size={12} /> {busy === 'heap' ? 'Writing…' : 'Take snapshot'}
            </Button>
          }
        >
          {heap ? (
            <div>
              Wrote {fmt.bytes(heap.bytes)} in {fmt.ms(heap.ms)} to <code className="mono break-all">{heap.file}</code>
            </div>
          ) : (
            <div className="text-[var(--muted)]">For memory leaks: load the file in Chrome DevTools → Memory.</div>
          )}
        </Panel>
        <Panel
          title="Runtime"
          actions={
            <Button disabled={!!busy} onClick={() => run('resume', async () => void (await api('/v1/console/resume', {})))}>
              <RotateCw size={12} /> Run wake checks
            </Button>
          }
        >
          <div className="text-[var(--muted)]">Runs the same catch-up wolfpackd does after the Mac sleeps: overdue routines, watches and conversation work resume.</div>
        </Panel>
        <Panel title="OpenTelemetry">
          {s ? (
            <div className="grid gap-2">
              <Status tone={s.otel ? 'good' : 'idle'}>{s.otel ? `Exporting OTLP/HTTP to ${s.otel}` : 'Recording locally; OTLP export off'}</Status>
              <div className="text-[var(--muted)]">
                Every HTTP request, runtime command, broker call and assistant tool runs in a span; metrics are OTel counters, histograms and observable gauges. Set <code className="mono">OTEL_EXPORTER_OTLP_ENDPOINT</code> for a collector, Jaeger or Grafana Alloy before starting wolfpackd to export them too. wolfpackd itself defaults to port 4318, the usual OTLP port, so run the collector on another one.
              </div>
            </div>
          ) : null}
        </Panel>
        <Panel title="Server" className="xl:col-span-2">
          {s ? (
            <Table
              rows={[
                ['Version', s.version],
                ['Node', s.node],
                ['Platform', s.platform],
                ['PID', String(s.pid)],
                ['Uptime', fmt.duration(s.uptime)],
                ['Root', s.root],
                ['API', `http://127.0.0.1:${s.port}`],
                ['Interview pages', s.publicUrl ?? `:${s.publicPort}`],
                ['Runtime', s.runtime],
                ['Assistant model', `${s.model}${s.agentReady ? '' : ' (no ANTHROPIC_API_KEY)'}`],
                ['Event-stream clients', String(s.eventClients)],
                ['Log lines kept', `${fmt.n(data?.logs.total)} (${fmt.n(data?.logs.errors)} errors)`],
              ].map(([k, v]) => ({ k, v }))}
              columns={[
                { key: 'k', label: 'Setting', width: '220px' },
                { key: 'v', label: 'Value', render: (r) => <span className="mono break-all">{r.v}</span> },
              ]}
              dense
            />
          ) : null}
        </Panel>
      </div>
    </div>
  )
}
