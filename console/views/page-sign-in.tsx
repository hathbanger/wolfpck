import { Check, Copy, LogOut, ShieldCheck, X } from 'lucide-react'
import { useState } from 'react'
import { api, fmt } from '../api.ts'
import { Button, Panel, Status, Table } from '../charts.tsx'
import { usePoll } from '../live.ts'

type ProviderState = { clientId?: string; enabled: boolean; secret: boolean; ready: boolean; redirectUri: string }
type Summary = { publicUrl?: string; secure: boolean; owner: string[]; sessionDays: number; providers: Record<'google' | 'github', ProviderState>; sessions: number; requests: number }
type Viewer = { provider: 'google' | 'github'; email?: string; login?: string; name?: string }
type Session = { id: string; viewer: Viewer; seen: number; created: number; agent?: string }
type AccessRequest = { id: string; page: string; pack: string; viewer: Viewer; note?: string; at: number }
type View = { page: string; provider: string; email?: string; name?: string; at: number }

const field = 'rounded-lg border border-[var(--line)] bg-[var(--sunken)] px-2.5 py-1 outline-none'
const label = { google: 'Google', github: 'GitHub' } as const
const setup = {
  google: { console: 'https://console.cloud.google.com/apis/credentials', steps: 'Create an OAuth client ID of type Web application and add the redirect URI below.' },
  github: { console: 'https://github.com/settings/applications/new', steps: 'Register a new OAuth app, set the callback URL to the redirect URI below, then generate a client secret.' },
}
export const viewerName = (v: Viewer) => v.name ?? v.email ?? (v.login ? '@' + v.login : 'Viewer')
export const viewerDetail = (v: Viewer) => [v.login ? '@' + v.login : undefined, v.email].filter(Boolean).join(' · ') + ` · ${label[v.provider]}`

function ProviderCard({ id, state, onSave }: { id: 'google' | 'github'; state: ProviderState; onSave: (change: Record<string, unknown>) => Promise<void> }) {
  const [clientId, setClientId] = useState(state.clientId ?? '')
  const [secret, setSecret] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const save = async (change: Record<string, unknown>) => {
    setBusy(true)
    try {
      await onSave({ [id]: change })
      setSecret('')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rounded-lg border border-[var(--line)] p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="font-medium">{label[id]}</div>
        <Status tone={state.ready ? 'good' : state.clientId ? 'warning' : 'idle'}>
          {state.ready ? 'Ready' : state.clientId ? (state.secret ? 'Off' : 'Needs secret') : 'Not set up'}
        </Status>
      </div>
      <p className="m-0 mb-2 text-[12px] text-[var(--muted)]">
        <a className="hover:underline" href={setup[id].console} target="_blank" rel="noreferrer">Open {label[id]} settings</a>. {setup[id].steps}
      </p>
      <div className="mb-2 flex items-center gap-2 rounded-md bg-[var(--sunken)] px-2 py-1.5">
        <span className="mono min-w-0 flex-1 truncate text-[12px]" title={state.redirectUri}>{state.redirectUri}</span>
        <button className="shrink-0 text-[var(--muted)] hover:text-[var(--text)]" aria-label="Copy redirect URI"
          onClick={() => { void navigator.clipboard.writeText(state.redirectUri); setCopied(true); setTimeout(() => setCopied(false), 1500) }}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
      <div className="grid gap-2">
        <input className={field} placeholder="Client ID" value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" spellCheck={false} />
        <input className={field} type="password" placeholder={state.secret ? 'Client secret saved; paste to replace' : 'Client secret'} value={secret}
          onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" />
        <div className="flex flex-wrap gap-2">
          <Button tone="primary" disabled={busy || !clientId.trim() || (!secret && !state.secret)}
            onClick={() => void save({ clientId: clientId.trim(), enabled: true, ...(secret ? { clientSecret: secret.trim() } : {}) })}>
            {state.ready ? 'Save' : 'Turn on'}
          </Button>
          {state.ready ? <Button disabled={busy} onClick={() => void save({ enabled: false })}>Turn off</Button> : null}
        </div>
      </div>
    </div>
  )
}

export type Access = { mode: 'link' } | { mode: 'signed-in'; allow: string[] }

export function describeAccess(access?: Access) {
  if (!access || access.mode === 'link') return 'Anyone with the link'
  const people = access.allow.filter((r) => r !== 'owner')
  return people.length ? people.join(', ') : 'Only you'
}

export function AccessEditor({ value, inherited, canInherit, onSave, onCancel }: {
  value?: Access; inherited?: boolean; canInherit?: boolean; onSave: (access: Access | null) => Promise<void>; onCancel: () => void
}) {
  const initial = inherited && canInherit ? 'inherit' : !value || value.mode === 'link' ? 'link' : value.allow.filter((r) => r !== 'owner').length ? 'people' : 'me'
  const [mode, setMode] = useState(initial)
  const [rules, setRules] = useState(value?.mode === 'signed-in' ? value.allow.filter((r) => r !== 'owner').join(', ') : '')
  const [busy, setBusy] = useState(false)
  const options: [string, string][] = [...(canInherit ? [['inherit', 'Pack default']] as [string, string][] : []),
    ['link', 'Anyone with the link'], ['me', 'Only me'], ['people', 'People I choose']]
  const save = async () => {
    setBusy(true)
    try {
      await onSave(mode === 'inherit' ? null : mode === 'link' ? { mode: 'link' } : { mode: 'signed-in', allow: mode === 'me' ? [] : rules.split(/[\s,]+/).filter(Boolean) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mt-2 grid gap-2 rounded-lg border border-[var(--line)] bg-[var(--sunken)] p-2.5">
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Who can open">
        {options.map(([id, text]) => (
          <button key={id} role="radio" aria-checked={mode === id} onClick={() => setMode(id)}
            className={`rounded-full border px-2.5 py-1 text-[12px] ${mode === id ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]'}`}>
            {text}
          </button>
        ))}
      </div>
      {mode === 'people' ? (
        <input className={field} autoFocus spellCheck={false} value={rules} onChange={(e) => setRules(e.target.value)}
          placeholder="ada@company.com, @company.com, github:octocat, github-org:acme" />
      ) : null}
      <div className="flex gap-2">
        <Button tone="primary" disabled={busy || (mode === 'people' && !rules.trim())} onClick={() => void save()}>Save</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

export function PageSignIn({ fail }: { fail: (message: string) => void }) {
  const summary = usePoll<Summary>('/v1/viewer-auth', 15_000)
  const requests = usePoll<AccessRequest[]>('/v1/viewer-auth/requests', 10_000)
  const sessions = usePoll<Session[]>('/v1/viewer-auth/sessions', 15_000)
  const views = usePoll<{ views: View[] }>('/v1/viewer-auth/views', 15_000)
  const [owner, setOwner] = useState<string>()
  const run = async (task: () => Promise<unknown>, reload: (() => void)[] = []) => {
    try {
      await task()
      for (const r of [summary.reload, ...reload]) r()
    } catch (e) {
      fail((e as Error).message)
    }
  }
  const s = summary.data
  if (!s) return null
  const ownerText = owner ?? s.owner.join(', ')
  return (
    <Panel title={<span className="inline-flex items-center gap-1.5"><ShieldCheck size={14} />Page sign-in</span>}
      actions={<Status tone={s.secure ? 'good' : 'warning'}>{s.secure ? 'HTTPS' : 'Needs an HTTPS public address'}</Status>}>
      <p className="m-0 mb-3 text-[12px] text-[var(--muted)]">
        Coworkers and guests sign in with Google or GitHub to open pages you limit to them. Wolfpack verifies the identity with the provider,
        keeps no passwords and stores client secrets encrypted with this server’s key.
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        {(['google', 'github'] as const).map((id) => (
          <ProviderCard key={id} id={id} state={s.providers[id]} onSave={(change) => run(() => api('/v1/viewer-auth', change, 'PUT'))} />
        ))}
      </div>
      <div className="mt-3 rounded-lg border border-[var(--line)] p-3">
        <div className="mb-1 font-medium">Your identities</div>
        <p className="m-0 mb-2 text-[12px] text-[var(--muted)]">These accounts can open every signed-in page. Separate with commas: you@company.com, github:you.</p>
        <div className="flex gap-2">
          <input className={`${field} flex-1`} value={ownerText} onChange={(e) => setOwner(e.target.value)} spellCheck={false} />
          <Button disabled={owner === undefined} onClick={() => void run(async () => {
            await api('/v1/viewer-auth', { owner: ownerText.split(/[\s,]+/).filter(Boolean) }, 'PUT')
            setOwner(undefined)
          })}>Save</Button>
        </div>
      </div>
      {requests.data?.length ? (
        <div className="mt-3">
          <h3 className="mb-2">Access requests</h3>
          <div className="grid gap-2">
            {requests.data.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-3 rounded-lg border border-[var(--line)] p-2.5">
                <div className="min-w-0">
                  <div className="font-medium">{viewerName(r.viewer)}</div>
                  <div className="truncate text-[12px] text-[var(--muted)]">{viewerDetail(r.viewer)} · {fmt.ago(r.at)}{r.note ? ` · “${r.note}”` : ''}</div>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button tone="primary" onClick={() => void run(() => api(`/v1/viewer-auth/requests/${r.id}`, { decision: 'approved' }), [requests.reload])}><Check size={13} /> Approve</Button>
                  <Button onClick={() => void run(() => api(`/v1/viewer-auth/requests/${r.id}`, { decision: 'denied' }), [requests.reload])}><X size={13} /> Decline</Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <div className="mt-3">
        <div className="mb-2 flex items-center justify-between">
          <h3>Signed-in viewers</h3>
          {sessions.data?.length ? <Button tone="danger" onClick={() => void run(() => api('/v1/viewer-auth/sessions', undefined, 'DELETE'), [sessions.reload])}>Sign everyone out</Button> : null}
        </div>
        <Table rows={sessions.data ?? []} empty="Nobody is signed in." initial={{ key: 'seen', desc: true }} columns={[
          { key: 'viewer', label: 'Viewer', value: (x) => viewerName(x.viewer), render: (x) => <span title={viewerDetail(x.viewer)}>{viewerName(x.viewer)}</span> },
          { key: 'provider', label: 'Via', value: (x) => x.viewer.provider, render: (x) => label[x.viewer.provider] },
          { key: 'seen', label: 'Last seen', align: 'right', render: (x) => fmt.ago(x.seen) },
          { key: 'id', label: '', align: 'right', render: (x) => (
            <button className="text-[var(--muted)] hover:text-[var(--critical)]" aria-label={`Sign out ${viewerName(x.viewer)}`}
              onClick={() => void run(() => api(`/v1/viewer-auth/sessions/${x.id}`, undefined, 'DELETE'), [sessions.reload])}><LogOut size={14} /></button>
          ) },
        ]} />
      </div>
      {views.data?.views.length ? (
        <div className="mt-3">
          <h3 className="mb-2">Recent views</h3>
          <Table rows={views.data.views.slice(0, 20)} dense initial={{ key: 'at', desc: true }} columns={[
            { key: 'email', label: 'Who', value: (v) => v.email ?? v.name ?? '', render: (v) => v.name ? `${v.name} (${v.email ?? v.provider})` : v.email ?? v.provider },
            { key: 'page', label: 'Page', render: (v) => <span className="mono">{v.page.slice(0, 10)}…</span> },
            { key: 'at', label: 'When', align: 'right', render: (v) => fmt.ago(v.at) },
          ]} />
        </div>
      ) : null}
    </Panel>
  )
}
