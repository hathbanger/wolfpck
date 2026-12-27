import { useEffect, useState } from 'react'
import { ChevronDown, Puzzle } from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { openBrowse } from './browse-store'

type Setting = { key: string; type: 'string' | 'number' | 'boolean'; label: string; description?: string; secret?: boolean; value?: string | number | boolean }
type Permissions = { network: string[]; secrets: string[]; commands: string[]; files?: string[] }
export type Extension = {
  id: string; name: string; version: string; source: string; sha256: string; description: string
  permissions: Permissions; enabled: boolean; allPacks: boolean; loaded: boolean; tools: string[]
  settings: Setting[]; packs: { id: string; name: string; enabled: boolean }[]
}
export type Inspection = {
  id: string; name: string; version: string; description: string; source: string; sha256: string
  permissions: Permissions; installed?: { version: string; sha256: string }; permissionChanges: string[]
}

export const trustStatement = 'Extensions run inside wolfpackd with the same authority as Wolfpack itself. Install only code you trust.'

const list = (items: string[] = []) => items.length ? items.join(', ') : 'none'

function PermissionList({ permissions }: { permissions: Permissions }) {
  return (
    <dl className="extension-permissions">
      <dt>Network</dt><dd>{permissions.network.includes('*') ? 'any site' : list(permissions.network)}</dd>
      <dt>Secrets</dt><dd>{list(permissions.secrets)}</dd>
      <dt>Commands</dt><dd>{list(permissions.commands)}</dd>
      {!!permissions.files?.length && <><dt>Files</dt><dd>{list(permissions.files)}</dd></>}
    </dl>
  )
}

export function ExtensionReview({ inspection, busy, confirm, cancel, action }: { inspection: Inspection; busy: boolean; confirm: () => void; cancel: () => void; action: string }) {
  return (
    <section className="kit-panel" aria-label={`Review ${inspection.name}`}>
      <p><b>{inspection.name}</b> ({inspection.id}) {inspection.version}{inspection.installed && `, replacing ${inspection.installed.version}`}</p>
      {inspection.description && <p>{inspection.description}</p>}
      <p><small>Source: {inspection.source}</small></p>
      <p><small>SHA-256: <code>{inspection.sha256}</code></small></p>
      <PermissionList permissions={inspection.permissions} />
      {!!inspection.permissionChanges.length && <p role="alert">New permissions: {inspection.permissionChanges.join('; ')}</p>}
      <p><b>{trustStatement}</b></p>
      <div className="extension-actions">
        <Button disabled={busy} onClick={confirm}>{action}</Button>
        <Button disabled={busy} onClick={cancel}>Cancel</Button>
      </div>
    </section>
  )
}

function SettingsForm({ extension, save, busy }: { extension: Extension; save: (values: Row) => void; busy: boolean }) {
  if (!extension.settings.length) return null
  return (
    <form className="extension-settings" onSubmit={(event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      const values: Row = {}
      for (const s of extension.settings) {
        if (s.type === 'boolean') values[s.key] = form.has(s.key)
        else {
          const raw = String(form.get(s.key) ?? '')
          if (s.secret && !raw) continue
          values[s.key] = s.type === 'number' ? Number(raw) : raw
        }
      }
      save(values)
    }}>
      {extension.settings.map(s => (
        <label key={s.key}>
          {s.label}
          {s.type === 'boolean'
            ? <input name={s.key} type="checkbox" defaultChecked={s.value === true} />
            : <input name={s.key} type={s.secret ? 'password' : s.type === 'number' ? 'number' : 'text'} defaultValue={s.secret ? '' : String(s.value ?? '')} autoComplete="off" />}
          {s.description && <small>{s.description}</small>}
        </label>
      ))}
      <Button disabled={busy}>Save settings</Button>
    </form>
  )
}

export function ExtensionsSettings({ fail }: { fail: (message: string) => void }) {
  const [extensions, setExtensions] = useState<Extension[] | null>(null)
  const [source, setSource] = useState('')
  const [review, setReview] = useState<{ inspection: Inspection; update?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const refresh = async () => {
    try { setExtensions(await api.command('extensionList')) }
    catch (e) { setError((e as Error).message) }
  }
  useEffect(() => { void refresh() }, [])

  async function run(action: string, args: Row, after?: () => void) {
    setBusy(true)
    setError('')
    try {
      const result = await api.command(action, args)
      after?.()
      await refresh()
      return result
    } catch (e) {
      setError((e as Error).message)
      fail((e as Error).message)
    } finally { setBusy(false) }
  }

  async function inspect(from: string, update?: string) {
    setBusy(true)
    setError('')
    try { setReview({ inspection: await api.command('extensionInspect', { source: from }), update }) }
    catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  async function pick() {
    try {
      const path = await api.command('pickExtension')
      if (typeof path === 'string') setSource(path)
    } catch (e) { setError((e as Error).message) }
  }

  return (
    <section className="extensions-settings" aria-label="Extensions">
      <h2>Extensions</h2>
      <p>Extensions add tools and integrations to this Wolfpack server. Each Pack chooses which installed extensions it uses. {trustStatement}</p>
      <div className="extension-actions"><Button type="button" onClick={() => openBrowse('Plugins')}>Browse plugins</Button></div>
      <form className="extension-install" onSubmit={(event) => {
        event.preventDefault()
        if (source.trim()) void inspect(source.trim())
      }}>
        <label>
          Install from a folder, .tgz, https:// tarball or git+https:// URL
          <input value={source} onChange={e => setSource(e.target.value)} placeholder="/path/to/extension or https://…" />
        </label>
        <div className="extension-actions">
          <Button type="button" disabled={busy} onClick={() => void pick()}>Choose…</Button>
          <Button disabled={busy || !source.trim()}>Review install</Button>
        </div>
      </form>
      {review && (
        <ExtensionReview inspection={review.inspection} busy={busy} action={review.update ? 'Update' : 'Install'}
          cancel={() => setReview(null)}
          confirm={() => void (review.update
            ? run('extensionUpdate', { id: review.update, sha256: review.inspection.sha256 }, () => setReview(null))
            : run('extensionInstall', { source: review.inspection.source, sha256: review.inspection.sha256 }, () => { setReview(null); setSource('') }))} />
      )}
      {error && <p role="alert">{error}</p>}
      {extensions === null ? <p>Loading extensions…</p> : !extensions.length ? <p>No extensions installed.</p> : extensions.map(extension => (
        <details className="kit-setting-group" key={extension.id}>
          <summary>
            <span><Puzzle size={15} /> {extension.name} <small>{extension.version}</small></span>
            <small>{!extension.enabled ? 'Off' : extension.loaded ? `${extension.packs.filter(p => p.enabled).length} Packs` : 'Not loaded'}</small>
            <ChevronDown size={15} />
          </summary>
          <section className="kit-panel">
            {extension.description && <p>{extension.description}</p>}
            <p><small>{extension.id} · {extension.source}</small></p>
            <p><small>SHA-256: <code>{extension.sha256}</code></small></p>
            {!!extension.tools.length && <p><small>Tools: {extension.tools.join(', ')}</small></p>}
            <PermissionList permissions={extension.permissions} />
            <label>
              <input type="checkbox" checked={extension.enabled} disabled={busy}
                onChange={e => void run('extensionEnable', { id: extension.id, enabled: e.target.checked })} />
              Enabled on this server
            </label>
            <label>
              <input type="checkbox" checked={extension.allPacks} disabled={busy || !extension.enabled}
                onChange={e => void run('extensionEnable', { id: extension.id, enabled: true, allPacks: e.target.checked })} />
              On for every Pack unless a Pack turns it off
            </label>
            {extension.enabled && extension.packs.length > 0 && (
              <fieldset className="extension-packs">
                <legend>Packs</legend>
                {extension.packs.map(p => (
                  <label key={p.id}>
                    <input type="checkbox" checked={p.enabled} disabled={busy}
                      onChange={e => void run('extensionPackEnable', { id: extension.id, pack: p.id, enabled: e.target.checked })} />
                    {p.name}
                  </label>
                ))}
              </fieldset>
            )}
            <SettingsForm extension={extension} busy={busy} save={values => void run('extensionSettings', { id: extension.id, values })} />
            <div className="extension-actions">
              <Button disabled={busy} onClick={() => void inspect(extension.source, extension.id)}>Check for update</Button>
              <Button disabled={busy} onClick={() => {
                if (window.confirm(`Remove ${extension.name}? Its Pack tables stay unless you purge them.`))
                  void run('extensionRemove', { id: extension.id })
              }}>Remove</Button>
              <Button disabled={busy} onClick={() => {
                if (window.confirm(`Remove ${extension.name} and purge its data from every Pack?`))
                  void run('extensionRemove', { id: extension.id, purge: true })
              }}>Remove and purge</Button>
            </div>
          </section>
        </details>
      ))}
    </section>
  )
}
