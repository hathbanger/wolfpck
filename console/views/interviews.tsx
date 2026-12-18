import { Copy, Sparkles, X } from 'lucide-react'
import { useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api, fmt } from '../api.ts'
import { Button, Panel, Status, Table } from '../charts.tsx'
import { usePoll } from '../live.ts'

const presets = ['Architecture', 'Engineering delivery', 'Security & privacy', 'Legal & regulatory', 'Sourcing & org readiness', 'Product skeptic']
const lengths = [15, 30, 45, 60, 90]
const field = 'rounded-lg border border-[var(--line)] bg-[var(--sunken)] px-2.5 py-1 outline-none'

type Interview = {
  id: string; name: string; created: number; started: boolean; seat: string | null; link: string
  usage: { input: number; output: number }; roles: string[]; minutes: number | null; background: string; plan: string | null
}
type Made = { name: string; link: string; roles: string[]; minutes: number | null; plan: string | null }

function Made({ made, close }: { made: Made; close: () => void }) {
  return (
    <div className="mb-3 rounded-lg border border-[var(--line)] bg-[var(--sunken)] p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-medium">
            Link for {made.name}
            {made.minutes ? ` · ${made.minutes} min` : ''}
            {made.roles.length ? ` · ${made.roles.join(', ')}` : ''}
          </div>
          <code className="mono break-all">{made.link}</code>
        </div>
        <div className="flex shrink-0 gap-1.5">
          <Button tone="primary" onClick={() => navigator.clipboard.writeText(made.link)}><Copy size={12} /> Copy link</Button>
          <Button onClick={close} title="Close"><X size={12} /></Button>
        </div>
      </div>
      {made.plan ? (
        <details className="mt-2" open>
          <summary className="cursor-pointer text-[12px] text-[var(--muted)]">Interview plan the interviewer will follow</summary>
          <div className="prose-console mt-2 max-h-[420px] overflow-auto">
            <Markdown remarkPlugins={[remarkGfm]}>{made.plan}</Markdown>
          </div>
        </details>
      ) : null}
      <div className="mt-2 text-[12px] text-[var(--muted)]">The link opens the interview page on the public port. Anyone with it can take the interview, so send it only to {made.name}.</div>
    </div>
  )
}

export function Interviews({ fail }: { fail: (message: string | undefined) => void }) {
  const interviews = usePoll<Interview[]>('/v1/interviews', 10_000)
  const [name, setName] = useState('')
  const [roles, setRoles] = useState<string[]>([])
  const [custom, setCustom] = useState('')
  const [background, setBackground] = useState('')
  const [minutes, setMinutes] = useState(45)
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<Made>()
  const toggle = (role: string) => setRoles((r) => (r.includes(role) ? r.filter((x) => x !== role) : [...r, role]))
  const addCustom = () => {
    const role = custom.trim().slice(0, 60)
    if (role && !roles.includes(role)) setRoles([...roles, role])
    setCustom('')
  }
  const tailored = roles.length > 0 || !!background.trim()
  const create = async () => {
    fail(undefined)
    setBusy(true)
    try {
      const r = await api<Made>('/v1/interviews', { name: name.trim(), roles, background: background.trim(), minutes })
      setMade(r)
      setName('')
      setRoles([])
      setBackground('')
      interviews.reload()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel title="Council seat interviews" className="xl:col-span-2">
      {made ? <Made made={made} close={() => setMade(undefined)} /> : null}
      <div className="mb-3 grid gap-2">
        <div className="flex flex-wrap gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Person's name, e.g. Matt Austin" className={`${field} min-w-[220px] flex-1`} />
          <label className="flex items-center gap-1.5">
            Length
            <select className={field} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
              {lengths.map((m) => <option key={m} value={m}>{m} min</option>)}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12px] text-[var(--muted)]">Roles</span>
          {[...presets, ...roles.filter((r) => !presets.includes(r))].map((role) => (
            <button
              key={role}
              type="button"
              aria-pressed={roles.includes(role)}
              onClick={() => toggle(role)}
              className={`rounded-full border px-2.5 py-0.5 text-[12px] ${roles.includes(role) ? 'border-transparent bg-[var(--accent)] text-white' : 'border-[var(--line)] hover:bg-[var(--sunken)]'}`}
            >
              {role}
            </button>
          ))}
          <input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom() } }}
            onBlur={addCustom}
            placeholder="Other role…"
            maxLength={60}
            className={`${field} w-[150px] py-0.5 text-[12px]`}
          />
        </div>
        <textarea
          value={background}
          onChange={(e) => setBackground(e.target.value)}
          rows={3}
          maxLength={4000}
          placeholder="Background (optional): their title and team, what they own, recent reviews, what you want their delegate to catch. Leave out NDA terms, customer data and credentials."
          className={`${field} resize-y py-1.5`}
        />
        <div className="flex items-center gap-2">
          <Button tone="primary" disabled={!name.trim() || busy} onClick={create}>
            <Sparkles size={12} /> {busy ? 'Generating interview…' : tailored ? 'Generate interview' : 'Create link'}
          </Button>
          <span className="text-[12px] text-[var(--muted)]">
            {tailored ? 'wolfpackd writes a plan for this person first. It takes up to a minute.' : 'Pick roles or add background to tailor the interview.'}
          </span>
        </div>
      </div>
      <Table
        rows={interviews.data ?? []}
        initial={{ key: 'created', desc: true }}
        columns={[
          { key: 'name', label: 'Person' },
          { key: 'roles', label: 'Roles', value: (i) => i.roles.join(', '), render: (i) => i.roles.join(', ') || '—' },
          { key: 'minutes', label: 'Length', align: 'right', value: (i) => i.minutes ?? 0, render: (i) => (i.minutes ? `${i.minutes} min` : '—') },
          { key: 'state', label: 'State', value: (i) => (i.seat ? 2 : i.started ? 1 : 0), render: (i) => <Status tone={i.seat ? 'good' : i.started ? 'warning' : 'idle'}>{i.seat ? 'seat file saved' : i.started ? 'in progress' : 'not started'}</Status> },
          { key: 'tokens', label: 'Tokens', align: 'right', value: (i) => i.usage.input + i.usage.output, render: (i) => fmt.n(i.usage.input + i.usage.output) },
          { key: 'created', label: 'Created', align: 'right', value: (i) => i.created, render: (i) => new Date(i.created).toLocaleDateString() },
          {
            key: 'link', label: '', render: (i) => (
              <div className="flex justify-end gap-1.5">
                {i.plan ? <Button onClick={() => setMade(i)}>Plan</Button> : null}
                <Button onClick={() => navigator.clipboard.writeText(i.link)}><Copy size={12} /> Link</Button>
              </div>
            ),
          },
        ]}
      />
    </Panel>
  )
}
