import { KeyRound, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { addPasskey, api, fmt } from '../api.ts'
import { passkeyAddress, passkeysAvailable } from '../../ui/browser-session.ts'
import { Button, Panel, Status, Table } from '../charts.tsx'
import { usePoll } from '../live.ts'
import { Interviews } from './interviews.tsx'
import { PageSignIn } from './page-sign-in.tsx'
import { Header } from './overview.tsx'

const roles = ['viewer', 'member', 'operator', 'admin'] as const
type Role = typeof roles[number]
type Device = { id: string; name: string; created: number; lastSeen: number | null; revoked: number | null; role?: Role; control?: boolean }
type AccessSettings = { remote: boolean; lockdown: boolean }
type AuditEntry = { seq: number; at: number; device: string | null; event: string }
type Audit = { entries: AuditEntry[]; head: { seq: number }; verified: { ok: boolean } }
type Passkey = { id: string; name: string; role: Role; rpId: string; created: number; lastUsed: number | null; revoked: number | null }

export function Access() {
  const devices = usePoll<Device[]>('/v1/devices', 10_000)
  const access = usePoll<AccessSettings>('/v1/access', 10_000)
  const accessSettings = access.data
  const auditHead = usePoll<Audit>(accessSettings ? '/v1/audit?limit=1' : null, 10_000)
  const auditSeq = auditHead.data?.head.seq
  const audit = usePoll<Audit>(auditSeq === undefined ? null : `/v1/audit?limit=15&after=${Math.max(0, auditSeq - 15)}`, 0, [auditSeq])
  const passkeys = usePoll<Passkey[]>(accessSettings ? '/v1/passkeys' : null, 10_000)
  const [passkeyName, setPasskeyName] = useState('This Mac')
  const [passkeyRole, setPasskeyRole] = useState<Role>('admin')
  const [code, setCode] = useState<{ code: string; expires: number; role?: Role }>()
  const [role, setRole] = useState<Role>('operator')
  const [saving, setSaving] = useState(false)
  const [savingRole, setSavingRole] = useState(false)
  const [error, setError] = useState<string>()
  const act = async (run: () => Promise<unknown>) => {
    setError(undefined)
    try {
      await run()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const changeAccess = (patch: Partial<AccessSettings>) => act(async () => {
    setSaving(true)
    try { await api('/v1/access', patch) }
    finally { setSaving(false); access.reload(); auditHead.reload() }
  })
  return (
    <div>
      <Header title="Access & interviews" />
      <div className="grid gap-3 p-5 xl:grid-cols-2">
        {error ? <div className="text-[var(--critical)] xl:col-span-2">{error}</div> : null}
        <Panel
          title="Paired devices"
          actions={
            <div className="flex items-center gap-2">
              {access.data ? <label>Pairing role{' '}
                <select className="rounded border border-[var(--line)] bg-[var(--sunken)] p-1" value={role} onChange={(event) => setRole(event.target.value as Role)}>
                  {roles.map(value => <option key={value}>{value}</option>)}
                </select>
              </label> : null}
              <Button tone="primary" onClick={() => act(async () => setCode(await api('/v1/pairing-codes', access.data ? { role } : {})))}>
                <KeyRound size={12} /> New pairing code
              </Button>
            </div>
          }
        >
          {code ? (
            <div className="mb-3 rounded-lg border border-[var(--line)] bg-[var(--sunken)] p-3">
              <div className="text-[var(--muted)]">Pairing code, single use, expires {new Date(code.expires).toLocaleTimeString()}</div>
              <div className="mono mt-1 text-2xl font-semibold tracking-widest">{code.code}</div>
              {code.role ? <div className="mt-1 text-[var(--muted)]">Device role {code.role}</div> : null}
            </div>
          ) : null}
          <Table
            rows={devices.data ?? []}
            initial={{ key: 'lastSeen', desc: true }}
            columns={[
              { key: 'name', label: 'Device' },
              { key: 'state', label: 'State', value: (d) => (d.revoked ? 1 : 0), render: (d) => <Status tone={d.revoked ? 'critical' : 'good'}>{d.revoked ? 'revoked' : 'active'}</Status> },
              ...(access.data ? [{ key: 'role', label: 'Role', value: (d: Device) => d.role ?? '', render: (d: Device) => (
                d.control || d.revoked || !d.role ? (d.role ?? '–') :
                  <select className="rounded border border-[var(--line)] bg-[var(--sunken)] p-1" aria-label={'Role for ' + d.name} value={d.role} disabled={savingRole} onChange={(event) => {
                    const next = event.target.value as Role
                    void act(async () => {
                      setSavingRole(true)
                      try { await api(`/v1/devices/${d.id}`, { role: next }, 'PATCH') }
                      finally { setSavingRole(false); devices.reload(); auditHead.reload() }
                    })
                  }}>
                    {roles.map(value => <option key={value}>{value}</option>)}
                  </select>
              ) }] : []),
              { key: 'lastSeen', label: 'Last seen', align: 'right', value: (d) => d.lastSeen ?? 0, render: (d) => fmt.ago(d.lastSeen) },
              { key: 'created', label: 'Paired', align: 'right', value: (d) => d.created, render: (d) => new Date(d.created).toLocaleDateString() },
              {
                key: 'actions',
                label: '',
                render: (d) =>
                  d.revoked || d.control ? null : (
                    <Button
                      tone="danger"
                      onClick={() =>
                        confirm(`Revoke ${d.name}? It loses access immediately.${d.name === 'wolfpackctl' ? ' This is the control token the desktop and wolfpackctl use; the server issues a new one on its next start.' : ''}`) &&
                        act(async () => {
                          await api(`/v1/devices/${d.id}`, undefined, 'DELETE')
                          devices.reload()
                          auditHead.reload()
                        })
                      }
                    >
                      <Trash2 size={12} /> Revoke
                    </Button>
                  ),
              },
            ]}
          />
        </Panel>
        {accessSettings ? <Panel
          title="Passkeys"
          actions={passkeysAvailable() ? (
            <div className="flex items-center gap-2">
              <input aria-label="Passkey name" className="w-32 rounded border border-[var(--line)] bg-[var(--sunken)] p-1" value={passkeyName} onChange={(event) => setPasskeyName(event.target.value)} />
              <select aria-label="Passkey role" className="rounded border border-[var(--line)] bg-[var(--sunken)] p-1" value={passkeyRole} onChange={(event) => setPasskeyRole(event.target.value as Role)}>
                {roles.map(value => <option key={value}>{value}</option>)}
              </select>
              <Button tone="primary" onClick={() => act(async () => { await addPasskey(passkeyName, passkeyRole); passkeys.reload(); auditHead.reload() })}>
                <Plus size={12} /> Add passkey
              </Button>
            </div>
          ) : null}
        >
          {!passkeysAvailable() && passkeyAddress() ? (
            <p className="mb-3 text-[var(--muted)]">Passkeys are tied to a hostname. Open <a href={passkeyAddress()!}>this console on localhost</a> to add or use one.</p>
          ) : null}
          <p className="mb-3 text-[var(--muted)]">Signing in with a passkey (Touch ID on this Mac) creates a new device with the passkey's role.</p>
          <Table
            rows={passkeys.data ?? []}
            initial={{ key: 'created', desc: true }}
            columns={[
              { key: 'name', label: 'Passkey' },
              { key: 'role', label: 'Role' },
              { key: 'rpId', label: 'Site' },
              { key: 'state', label: 'State', value: (k) => (k.revoked ? 1 : 0), render: (k) => <Status tone={k.revoked ? 'critical' : 'good'}>{k.revoked ? 'revoked' : 'active'}</Status> },
              { key: 'lastUsed', label: 'Last used', align: 'right', value: (k) => k.lastUsed ?? 0, render: (k) => fmt.ago(k.lastUsed) },
              {
                key: 'actions',
                label: '',
                render: (k) => k.revoked ? null : (
                  <Button tone="danger" onClick={() => confirm(`Revoke ${k.name}? Devices signed in with it lose access too.`) && act(async () => {
                    await api(`/v1/passkeys/${encodeURIComponent(k.id)}`, undefined, 'DELETE')
                    passkeys.reload(); devices.reload(); auditHead.reload()
                  })}>
                    <Trash2 size={12} /> Revoke
                  </Button>
                ),
              },
            ]}
          />
        </Panel> : null}
        {accessSettings ? <Panel title="Server access">
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={saving} onClick={() => void changeAccess({remote: !accessSettings.remote})}>
              Remote access {accessSettings.remote ? 'on' : 'off'}
            </Button>
            <Button disabled={saving} onClick={() => void changeAccess({lockdown: !accessSettings.lockdown})}>
              Lockdown {accessSettings.lockdown ? 'on' : 'off'}
            </Button>
          </div>
          {audit.data ? <div className="mt-4">
            <div className="mb-2 flex items-center gap-2">
              <h3>Recent audit activity</h3>
              <Status tone={audit.data.verified.ok ? 'good' : 'critical'}>{audit.data.verified.ok ? 'Verified' : 'Integrity check failed'}</Status>
            </div>
            <Table rows={audit.data.entries} initial={{key:'at', desc:true}} columns={[
              {key:'event',label:'Event'},
              {key:'device',label:'Device',render:(entry) => devices.data?.find(device => device.id === entry.device)?.name ?? entry.device ?? 'Server'},
              {key:'at',label:'Time',align:'right',render:(entry) => fmt.time(entry.at)},
            ]}/>
          </div> : null}
        </Panel> : null}
        <PageSignIn fail={setError} />
        <Interviews fail={setError} />
      </div>
    </div>
  )
}
