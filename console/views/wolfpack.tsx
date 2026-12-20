import { Globe, Lock, Pause, Play, Play as Run, RefreshCw } from 'lucide-react'
import { AccessEditor, describeAccess, type Access } from './page-sign-in.tsx'
import { useEffect, useState } from 'react'
import { api, fmt } from '../api.ts'
import { Breakdown, Button, Panel, Status, Table, Tile } from '../charts.tsx'
import { usePoll } from '../live.ts'
import { Header, type Overview } from './overview.tsx'

type TableStat = { name: string; rows: number; columns: number; breakdown?: Record<string, number> }
type PackStat = { id: string; name: string; paused: boolean; bytes: { db: number; wal: number; total: number }; rows: number; tables: TableStat[]; scannedMs: number }
type Result = { columns: string[]; rows: Record<string, unknown>[]; truncated: boolean; ms: number }

function Query({ pack, preset }: { pack: string; preset?: string }) {
  const [sql, setSql] = useState(preset ?? "select name, type from sqlite_master where type = 'table' order by name limit 50")
  const [result, setResult] = useState<Result>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (preset) setSql(preset)
  }, [preset])
  const run = async () => {
    setBusy(true)
    setError(undefined)
    try {
      setResult(await api<Result>(`/v1/console/packs/${pack}/query`, { sql, limit: 1000 }))
    } catch (e) {
      setError((e as Error).message)
      setResult(undefined)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel
      title="Query (read-only SQL)"
      actions={
        <Button tone="primary" onClick={run} disabled={busy}>
          <Run size={12} /> {busy ? 'Running…' : 'Run  ⌘↵'}
        </Button>
      }
    >
      <textarea
        value={sql}
        onChange={(e) => setSql(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) run()
        }}
        spellCheck={false}
        rows={4}
        className="mono w-full resize-y rounded-lg border border-[var(--line)] bg-[var(--sunken)] p-2 outline-none focus:border-[var(--accent)]"
      />
      {error ? <div className="mt-2 text-[var(--critical)]">{error}</div> : null}
      {result ? (
        <div className="mt-2">
          <div className="mb-1 text-[12px] text-[var(--muted)]">
            {fmt.n(result.rows.length)} rows{result.truncated ? ' (first 1,000)' : ''} · {fmt.ms(result.ms)}
          </div>
          <div className="max-h-[480px] overflow-auto">
            <Table<Record<string, unknown>>
              rows={result.rows}
              dense
              columns={result.columns.map((c) => ({
                key: c,
                label: c,
                value: (r) => (typeof r[c] === 'number' ? (r[c] as number) : String(r[c] ?? '')),
                render: (r) => {
                  const v = r[c]
                  const text = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)
                  return (
                    <span className="mono block max-w-[420px] truncate" title={text}>
                      {v == null ? <span className="text-[var(--muted)]">null</span> : text}
                    </span>
                  )
                },
              }))}
            />
          </div>
        </div>
      ) : null}
    </Panel>
  )
}

function PackDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [fresh, setFresh] = useState(0)
  const { data, error } = usePoll<PackStat>(`/v1/console/packs/${id}${fresh ? '?fresh=1' : ''}`, 0, [fresh])
  const [filter, setFilter] = useState('')
  const [preset, setPreset] = useState<string>()
  const [columns, setColumns] = useState<{ table: string; list: { name: string; type: string; pk: number; notnull: number }[] }>()
  if (error) return <div className="p-5 text-[var(--critical)]">{error}</div>
  if (!data) return <div className="p-5 text-[var(--muted)]">Scanning…</div>
  const tables = data.tables.filter((t) => t.name.includes(filter))
  return (
    <div>
      <Header title={data.name}>
        <Button onClick={() => setFresh((n) => n + 1)}>
          <RefreshCw size={12} /> Rescan
        </Button>
        <Button onClick={onBack}>All Packs</Button>
      </Header>
      <div className="grid gap-3 p-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <Tile label="Rows" value={fmt.n(data.rows)} />
          <Tile label="Tables" value={fmt.n(data.tables.length)} />
          <Tile label="Database" value={fmt.bytes(data.bytes.db)} sub={`WAL ${fmt.bytes(data.bytes.wal)}`} />
          <Tile label="Folder" value={fmt.bytes(data.bytes.total)} />
          <Tile label="Scan time" value={fmt.ms(data.scannedMs)} />
        </div>
        <div className="grid gap-3 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <Panel
            title="Tables"
            actions={<input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" className="rounded-md border border-[var(--line)] bg-[var(--sunken)] px-2 py-0.5 outline-none" />}
          >
            <div className="max-h-[640px] overflow-auto">
              <Table
                rows={tables}
                dense
                initial={{ key: 'rows', desc: true }}
                onRow={async (t) => {
                  setPreset(`select * from ${t.name} order by rowid desc limit 50`)
                  setColumns({ table: t.name, list: await api(`/v1/console/packs/${id}/tables/${t.name}`) })
                }}
                columns={[
                  { key: 'name', label: 'Table', render: (t) => <span className="mono">{t.name}</span> },
                  { key: 'rows', label: 'Rows', align: 'right', render: (t) => fmt.n(t.rows) },
                  { key: 'columns', label: 'Cols', align: 'right' },
                  { key: 'breakdown', label: 'Status', value: (t) => Object.keys(t.breakdown ?? {}).length, render: (t) => (t.breakdown ? <Breakdown counts={t.breakdown} /> : null) },
                ]}
              />
            </div>
          </Panel>
          <div className="grid content-start gap-3">
            <Query pack={id} preset={preset} />
            {columns ? (
              <Panel title={`Columns of ${columns.table}`}>
                <div className="flex flex-wrap gap-1.5">
                  {columns.list.map((c) => (
                    <span key={c.name} className="mono rounded-md border border-[var(--line)] px-1.5 py-0.5">
                      {c.pk ? '🔑 ' : ''}
                      {c.name} <span className="text-[var(--muted)]">{c.type || 'any'}</span>
                    </span>
                  ))}
                </div>
              </Panel>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}

export function Wolfpack() {
  const { data, reload } = usePoll<Overview>('/v1/console/overview', 10_000)
  const [open, setOpen] = useState<string>()
  const [busy, setBusy] = useState<string>()
  if (open) return <PackDetail id={open} onBack={() => setOpen(undefined)} />
  const toggle = async (id: string, name: string, paused: boolean) => {
    if (!confirm(`${paused ? 'Resume' : 'Pause'} ${name}? ${paused ? '' : 'Its agents, routines and watches stop until you resume it.'}`)) return
    setBusy(id)
    try {
      await api(`/v1/console/packs/${id}/pause`, { paused: !paused })
      reload()
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <div>
      <Header title="Packs & data" />
      <div className="grid gap-3 p-5 lg:grid-cols-2 2xl:grid-cols-3">
        {(data?.packs ?? []).map((p) => (
          <Panel
            key={p.id}
            title={
              <button type="button" className="hover:underline" onClick={() => setOpen(p.id)}>
                {p.name}
              </button>
            }
            actions={
              <>
                <Status tone={p.paused ? 'warning' : 'good'}>{p.paused ? 'Paused' : 'Running'}</Status>
                <Button disabled={busy === p.id} onClick={() => toggle(p.id, p.name, p.paused)}>
                  {p.paused ? <Play size={12} /> : <Pause size={12} />}
                  {p.paused ? 'Resume' : 'Pause'}
                </Button>
              </>
            }
          >
            <div className="grid grid-cols-4 gap-2">
              {[
                ['Agents', p.agents],
                ['Threads', p.threads],
                ['Routines', p.routines],
                ['Segments', p.segments],
              ].map(([k, v]) => (
                <div key={k as string}>
                  <div className="text-[11px] text-[var(--muted)]">{k}</div>
                  <div className="num text-base font-semibold">{fmt.n(v as number)}</div>
                </div>
              ))}
            </div>
            <div className="mt-3 grid gap-1 text-[12px]">
              <div className="flex justify-between gap-3">
                <span className="text-[var(--muted)]">Tasks</span>
                <Breakdown counts={p.tasks ?? {}} />
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[var(--muted)]">Watches</span>
                <Breakdown counts={p.watches ?? {}} />
              </div>
              <div className="num flex justify-between gap-3 text-[var(--muted)]">
                <span>
                  {fmt.n(p.rows)} rows in {fmt.n(p.tables)} tables
                </span>
                <span>
                  db {fmt.bytes(p.bytes?.db)} · wal {fmt.bytes(p.bytes?.wal)} · folder {fmt.bytes(p.bytes?.total)}
                </span>
              </div>
              <div className="mono truncate text-[11px] text-[var(--muted)]">{p.id}</div>
            </div>
            <div className="mt-2">
              <Button onClick={() => setOpen(p.id)}>Open tables & query</Button>
            </div>
          </Panel>
        ))}
        {data && !data.packs.length ? <div className="text-[var(--muted)]">No Packs yet.</div> : null}
      </div>
      <Pages packs={(data?.packs ?? []).map((p) => ({ id: p.id, name: p.name }))} />
    </div>
  )
}

type PublishedPage = { token: string; title: string; author: string; published: string; url: string; markdown: string; json: string; pack: string; packName: string; access?: Access; accessInherited?: boolean }

function PackDefault({ pack, changed }: { pack: { id: string; name: string }; changed: () => void }) {
  const { data, reload } = usePoll<{ access: Access | null }>(`/v1/viewer-auth/packs/${pack.id}/access`, 0)
  const [editing, setEditing] = useState(false)
  if (!data) return null
  return (
    <div className="border-b border-[var(--line)] pb-2">
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium">{pack.name}</span>
        <button className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] px-2 py-0.5 text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
          onClick={() => setEditing(!editing)} aria-expanded={editing}>
          {data.access?.mode === 'signed-in' ? <Lock size={11} /> : <Globe size={11} />}{describeAccess(data.access ?? undefined)}
        </button>
      </div>
      {editing ? <AccessEditor value={data.access ?? undefined} onCancel={() => setEditing(false)} onSave={async (access) => {
        await api(`/v1/viewer-auth/packs/${pack.id}/access`, { access }, 'PUT')
        setEditing(false)
        reload()
        changed()
      }} /> : null}
    </div>
  )
}

function Pages({ packs }: { packs: { id: string; name: string }[] }) {
  const { data, reload } = usePoll<{ pages: PublishedPage[]; publicUrl?: string }>('/v1/console/pages', 15_000)
  const viewers = usePoll<{ counts: Record<string, { viewers: number; last: number }> }>('/v1/viewer-auth/views', 30_000)
  const [busy, setBusy] = useState<string>()
  const [editing, setEditing] = useState<string>()
  const [error, setError] = useState<string>()
  const setAccess = async (page: PublishedPage, access: Access | null) => {
    setError(undefined)
    try {
      await api(`/v1/viewer-auth/packs/${page.pack}/pages/${page.token}/access`, { access })
      setEditing(undefined)
      reload()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const revoke = async (page: PublishedPage) => {
    if (!confirm(`Revoke “${page.title}”? Its link stops working for everyone.`)) return
    setBusy(page.token)
    try {
      await api(`/v1/console/packs/${page.pack}/pages/${page.token}/revoke`, {})
      reload()
    } finally {
      setBusy(undefined)
    }
  }
  const local = !data?.publicUrl || /^http:\/\/127\.0\.0\.1/.test(data.publicUrl)
  return (
    <div className="px-5 pb-5">
      <Panel title="Published pages" actions={<Status tone={local ? 'warning' : 'good'}>{local ? 'This Mac only' : 'Public'}</Status>}>
        {local ? (
          <div className="mb-3 text-[12px] text-[var(--muted)]">
            Links open only on this Mac until wolfpackd runs with Tailscale Funnel: set <span className="mono">{'{"expose":"funnel"}'}</span> in server/public.json and restart.
          </div>
        ) : null}
        {error ? <div className="mb-2 text-[12px] text-[var(--critical)]" role="alert">{error}</div> : null}
        {packs.length ? (
          <details className="mb-3 text-[13px]">
            <summary className="cursor-pointer text-[12px] text-[var(--muted)]">Who can open each Pack’s pages by default</summary>
            <div className="mt-2 grid gap-2">{packs.map((pack) => <PackDefault key={pack.id} pack={pack} changed={reload} />)}</div>
          </details>
        ) : null}
        <div className="grid gap-2 text-[13px]">
          {(data?.pages ?? []).map((page) => (
            <div key={page.token} className="flex items-center justify-between gap-3 border-b border-[var(--line)] pb-2">
              <div className="min-w-0">
                <a className="font-medium hover:underline" href={page.url} target="_blank" rel="noreferrer">{page.title}</a>
                <div className="text-[11px] text-[var(--muted)]">
                  {page.author} · {page.packName} · {fmt.ago(Date.parse(page.published))} ·{' '}
                  <a className="hover:underline" href={page.markdown} target="_blank" rel="noreferrer">Markdown</a> ·{' '}
                  <a className="hover:underline" href={page.json} target="_blank" rel="noreferrer">JSON</a>
                </div>
                <button className="mt-1 inline-flex items-center gap-1 rounded-full border border-[var(--line)] px-2 py-0.5 text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
                  onClick={() => setEditing(editing === page.token ? undefined : page.token)} aria-expanded={editing === page.token}>
                  {page.access?.mode === 'signed-in' ? <Lock size={11} /> : <Globe size={11} />}
                  {describeAccess(page.access)}{page.accessInherited && page.access?.mode === 'signed-in' ? ' (Pack default)' : ''}
                  {viewers.data?.counts[page.token] ? ` · ${viewers.data.counts[page.token].viewers} viewer${viewers.data.counts[page.token].viewers === 1 ? '' : 's'}` : ''}
                </button>
                {editing === page.token ? <AccessEditor value={page.access} inherited={page.accessInherited} canInherit
                  onSave={(access) => setAccess(page, access)} onCancel={() => setEditing(undefined)} /> : null}
              </div>
              <div className="flex shrink-0 gap-2 self-start">
                <Button onClick={() => navigator.clipboard.writeText(page.url)}>Copy link</Button>
                <Button disabled={busy === page.token} onClick={() => revoke(page)}>Revoke</Button>
              </div>
            </div>
          ))}
          {data && !data.pages.length ? <div className="text-[var(--muted)]">No pages yet. Agents publish them with pages.publish.</div> : null}
        </div>
      </Panel>
    </div>
  )
}
