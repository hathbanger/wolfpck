import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import { buildLabel, sameBuild, uiBuild, type Build } from './version'
import { versionRefresh } from './version-refresh'

type Update = {
  commit: string | null
  latest: string | null
  behind: number
  contained: boolean
  dirty: boolean
  dependencies: boolean
  commits: { sha: string; subject: string }[]
  error: string | null
  running: { from: string; to: string; step: string } | null
  last: { ok: boolean; to: string; at: number; error?: string } | null
}

const short = (sha: string | null | undefined) => (sha ?? '').slice(0, 7)

export function VersionTag() {
  const [server, setServer] = useState<Build | null>(null)
  const [update, setUpdate] = useState<Update | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const menu = useRef<HTMLDetailsElement>(null)
  const reads = useRef<ReturnType<typeof versionRefresh<Update>>>(null)
  useEffect(() => {
    const refresh = versionRefresh<Update>({
      readBuild: () => api.command('version'),
      readUpdate: () => api.command('serverUpdate'),
      setBuild: setServer,
      setUpdate,
    })
    reads.current = refresh
    refresh.refresh()
    const timer = setInterval(refresh.refresh, 60_000)
    window.addEventListener('focus', refresh.refresh)
    return () => {
      refresh.dispose()
      reads.current = null
      clearInterval(timer)
      window.removeEventListener('focus', refresh.refresh)
    }
  }, [])
  useEffect(() => {
    const outside = (e: PointerEvent) => { if (menu.current?.open && !menu.current.contains(e.target as Node)) menu.current.open = false }
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape' && menu.current?.open) { menu.current.open = false; menu.current.querySelector('summary')?.focus() } }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [])
  useEffect(() => {
    if (!update?.running) return
    const timer = setInterval(() => reads.current?.refresh(), 3_000)
    return () => clearInterval(timer)
  }, [update?.running])
  const stale = !!server && !sameBuild(uiBuild, server)
  const behind = !!update && update.contained && update.behind > 0
  const diverged = !!update && !update.contained
  const failed = update?.last && !update.last.ok && update.last.to === update.latest ? update.last : null
  const restart = () => api.relaunch ? void api.relaunch().catch(e => setError(e.message)) : location.reload()
  const run = async () => {
    setBusy(true)
    setError('')
    try { await reads.current?.changeUpdate(() => api.command('serverUpdateRun')) }
    catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }
  const check = async () => {
    setBusy(true)
    setError('')
    try { await reads.current?.changeUpdate(() => api.command('serverUpdateCheck')) }
    catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }
  const title = `Window ${buildLabel(uiBuild)}\nServer ${server ? buildLabel(server) : 'unavailable'}`
  const badge = update?.running ? 'Updating' : stale ? 'Restart' : behind ? `${update.behind} behind` : diverged ? 'Not on main' : null
  return (
    <details className="rail-version" ref={menu} onToggle={event => {
      if (event.currentTarget.open) reads.current?.refresh()
    }}>
      <summary title={title} aria-label={title.replace(/\n/g, '. ') + (badge ? '. ' + badge : '')}>
        v{uiBuild.version}
        {uiBuild.commit && <span className="rail-version-commit">{uiBuild.commit}{uiBuild.dirty ? '+' : ''}</span>}
        {badge && <span className={'rail-version-badge' + (update?.running ? ' working' : '')}>{badge}</span>}
      </summary>
      <div className="rail-version-menu" role="group" aria-label="Version">
        <dl>
          <dt>This window</dt><dd>{buildLabel(uiBuild)}</dd>
          <dt>Server</dt><dd>{server ? buildLabel(server) : 'unavailable'}</dd>
          <dt>Latest main</dt><dd>{update?.latest ? short(update.latest) : update?.error ? 'unknown' : '…'}</dd>
        </dl>
        {stale && !update?.running && <section>
          <p>The server was updated. Restart this window to load the new version.</p>
          <button type="button" className="primary" onClick={restart}>Restart Wolfpack</button>
        </section>}
        {update?.running && <section role="status">
          <p><strong>Updating to {short(update.running.to)}</strong><br />{update.running.step}…</p>
          <p className="quiet">The server restarts at the end. Then restart this window.</p>
        </section>}
        {behind && !update.running && <section>
          <p><strong>Server is {update.behind} commit{update.behind === 1 ? '' : 's'} behind main</strong></p>
          <ul>{update.commits.slice(0, 8).map(c => <li key={c.sha}><code>{c.sha}</code> {c.subject}</li>)}</ul>
          {update.behind > 8 && <p className="quiet">and {update.behind - 8} more</p>}
          {update.dependencies
            ? <p className="quiet">This update changes dependencies, so it needs <code>npm ci</code> in the server checkout first.</p>
            : <button type="button" className="primary" disabled={busy} onClick={() => void run()}>Update server</button>}
          <p className="quiet">Waits for running work to finish, builds, then restarts the server.</p>
        </section>}
        {diverged && <section><p>The server runs {short(update.commit)}, which isn&apos;t on main. Merge it into main before updating.</p></section>}
        {failed && !update?.running && <section><p><strong>The last update failed.</strong></p><pre>{failed.error}</pre></section>}
        {update?.error && <p className="quiet">Couldn&apos;t check GitHub: {update.error}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {!update?.running && <button type="button" disabled={busy} onClick={() => void check()}>Check now</button>}
      </div>
    </details>
  )
}
