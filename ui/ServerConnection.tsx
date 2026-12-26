import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { PairingCodeInput } from './PairingCodeInput'
import { api, browser } from './api'
import { passkeyAddress, passkeysAvailable } from './browser-session'
import { Button } from './Button'
import type { ExternalForwardAttempt } from './ExternalForward'
import './server-connection.css'

export type ConnectionStatus = {
  state: 'embedded' | 'managed' | 'connecting' | 'connected' | 'offline' | 'pairing'
  url?: string
  role?: 'viewer' | 'member' | 'operator' | 'admin'
}
const Connection = createContext<ConnectionStatus>({ state: 'embedded' })
export const useConnection = () => useContext(Connection)
const RecheckConnection = createContext<(() => Promise<ConnectionStatus>) | undefined>(undefined)
export const useRecheckConnection = () => useContext(RecheckConnection)

const ExternalForwardAttempts = createContext<Map<string, ExternalForwardAttempt> | null>(null)
export const useExternalForwardAttempts = () => useContext(ExternalForwardAttempts)

export function ServerConnectionGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<ConnectionStatus | null>(api.connectionStatus ? null : { state: 'embedded' })
  const [failed, setFailed] = useState(false)
  const rechecking = useRef<Promise<ConnectionStatus> | undefined>(undefined)
  const version = useRef(0)
  // Survive a transient disconnect without keeping outside quotes on disk.
  const forwardAttempts = useRef(new Map<string, ExternalForwardAttempt>())
  const forwardServer = useRef<string | undefined>(undefined)
  function updateStatus(next: ConnectionStatus) {
    setFailed(false)
    if (next.state === 'pairing' || (next.role && next.role !== 'admin')) {
      forwardAttempts.current.clear()
    } else if (next.state === 'connected' || next.state === 'managed' || next.state === 'embedded') {
      const server = next.url ?? next.state
      if (forwardServer.current !== server) forwardAttempts.current.clear()
      forwardServer.current = server
    }
    setStatus(previous => previous?.state === next.state && previous?.url === next.url && previous?.role === next.role ? previous : next)
  }
  function recheck() {
    if (!rechecking.current) {
      version.current++
      rechecking.current = api.connectionStatus!(true).then(next => {
        updateStatus(next)
        return next
      }).finally(() => { rechecking.current = undefined })
    }
    return rechecking.current
  }
  useEffect(() => {
    if (!api.connectionStatus) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const current = version.current
      try {
        if (rechecking.current) return
        const next = await api.connectionStatus!()
        if (!stopped && current === version.current) updateStatus(next)
      } catch {
        if (!stopped && current === version.current) setFailed(true)
      } finally {
        if (!stopped) timer = setTimeout(refresh, 500)
      }
    }
    void refresh()
    return () => { stopped = true; clearTimeout(timer) }
  }, [])
  if (failed || !status) return <main className="connection-recovery" role="status">{failed ? 'Connection status unavailable. Retrying…' : 'Checking server connection…'}</main>
  return <Connection.Provider value={status}>
    {status.state === 'embedded' || status.state === 'managed' || status.state === 'connected'
      ? <RecheckConnection.Provider value={status.state !== 'connected' ? undefined : recheck}>
          <ExternalForwardAttempts.Provider value={forwardAttempts.current}>{children}</ExternalForwardAttempts.Provider>
        </RecheckConnection.Provider>
      : <main className="connection-recovery"><ServerConnection /></main>}
  </Connection.Provider>
}

const descriptions: Record<ConnectionStatus['state'], string> = {
  embedded: 'Using the Wolfpack server running on this Mac.',
  managed: 'Connected through your launch environment.',
  connecting: 'Connecting to your paired Wolfpack server…',
  connected: 'Connected to your Wolfpack server.',
  offline: 'Server offline. Retrying automatically without starting a separate local server.',
  pairing: 'Pair this device with a one-time code from your Wolfpack server.',
}

const stateLabels: Record<ConnectionStatus['state'], string> = {
  embedded: 'Local',
  managed: 'Managed',
  connecting: 'Connecting',
  connected: 'Connected',
  offline: 'Offline',
  pairing: 'Needs pairing',
}

export function ServerConnection() {
  const { state, url, role } = useConnection()
  const [address, setAddress] = useState(url ?? '')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [added, setAdded] = useState('')
  const pairing = useRef(false)
  const addressInput = useRef<HTMLInputElement>(null)
  if (!api.connectionStatus) return null
  async function submit(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await action() }
    catch (err) { setError((err as Error).message) }
    finally { setCode(''); setBusy(false) }
  }
  function pairWith(value: string) {
    if (pairing.current) return
    pairing.current = true
    void submit(() => api.pairServer!(browser ? location.origin : address, value)).finally(() => { pairing.current = false })
  }
  function pair(e: FormEvent) {
    e.preventDefault()
    pairWith(code)
  }

  const pairForm = (
    <form className="server-pair-form" onSubmit={pair}>
      <p className="server-pair-hint">
        Generate a one-time code on your Mac with <code>wolfpackctl pair</code> (or <code>node server/ctl.ts pair --role admin</code>).
      </p>
      {!browser && (
        <label>
          Server URL
          <input
            ref={addressInput}
            required
            autoComplete="off"
            type="url"
            placeholder="https://your-mac.ts.net:4318"
            value={address}
            onChange={e => setAddress(e.target.value)}
            disabled={busy}
          />
        </label>
      )}
      <label>
        Pairing code
        <PairingCodeInput
          value={code}
          busy={busy}
          onChange={setCode}
          onComplete={next => { if (browser || addressInput.current?.checkValidity()) pairWith(next) }}
        />
      </label>
      <Button type="submit" variant="default" disabled={busy}>Pair server</Button>
    </form>
  )

  return <section className="server-connection" aria-label="Server connection">
    <div className="server-connection-header">
      <h2>Server connection</h2>
      <span className={`server-state-pill state-${state}`}>{stateLabels[state]}</span>
    </div>
    <p className="server-connection-summary" role="status">
      {browser && state === 'pairing' ? 'Pair this browser with a one-time code from your Wolfpack server.' : descriptions[state]}
    </p>
    {(url || (state === 'connected' && role)) && (
      <dl className="server-meta">
        {url && <>
          <dt>Server</dt>
          <dd className="server-address">{url}</dd>
        </>}
        {state === 'connected' && role && <>
          <dt>Device role</dt>
          <dd className="server-role">{role}</dd>
        </>}
      </dl>
    )}
    {browser && state === 'connected' && api.addPasskey && passkeysAvailable() && (
      <div className="server-passkey-row">
        <Button type="button" variant="default" disabled={busy} onClick={() => {
          const name = window.prompt('Name this passkey', /iPhone|iPad|Android/.test(navigator.userAgent) ? 'My iPhone' : 'This browser')
          if (name !== null) void submit(async () => { await api.addPasskey!(name.trim() || 'Passkey'); setAdded('Passkey added. Next time, sign in with Face ID or Touch ID instead of a pairing code.') })
        }}>Add a passkey for this device</Button>
        <p className="server-passkey-hint">Sign in next time with one-tap Face ID or Touch ID without needing a new code.</p>
        {added && <p role="status">{added}</p>}
      </div>
    )}
    {state !== 'managed' && <>
      {browser && api.passkeySignIn && state !== 'connected' && state !== 'connecting' && (
        <div className="server-passkey-signin">
          {passkeysAvailable()
            ? <Button type="button" variant="default" disabled={busy} onClick={() => void submit(() => api.passkeySignIn!())}>Sign in with a passkey</Button>
            : passkeyAddress() && <p>To sign in with a passkey, open <a href={passkeyAddress()!}>this page on localhost</a>.</p>}
        </div>
      )}
      {state !== 'connecting' && (
        state === 'connected'
          ? <details className="server-repair">
              <summary>Pair with a new code</summary>
              {pairForm}
            </details>
          : pairForm
      )}
      {api.useEmbedded && state !== 'embedded' && <Button type="button" disabled={busy} onClick={() => void submit(() => api.useEmbedded!())}>Use embedded server</Button>}
    </>}
    {error && <p className="server-connection-error" role="alert">{error}</p>}
  </section>
}
