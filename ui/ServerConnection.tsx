import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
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
  embedded: 'Using the server on this Mac.',
  managed: 'The server is configured by your launch environment.',
  connecting: 'Connecting to your paired server…',
  connected: 'Connected with an ordinary device credential. Desktop control operations are unavailable.',
  offline: 'Server offline. Wolfpack will retry without starting an embedded server.',
  pairing: 'Pair this desktop again with a fresh code from the server.',
}
export function ServerConnection() {
  const { state, url, role } = useConnection()
  const [address, setAddress] = useState(url ?? '')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [added, setAdded] = useState('')
  if (!api.connectionStatus) return null
  async function submit(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    setCode('')
    try { await action() }
    catch (err) { setError((err as Error).message) }
    finally { setBusy(false) }
  }
  function pair(e: FormEvent) {
    e.preventDefault()
    void submit(() => api.pairServer!(browser ? location.origin : address, code))
  }
  return <section className="server-connection" aria-label="Server connection">
    <h2>Server connection</h2>
    <p role="status">{browser && state === 'pairing' ? 'Pair this browser with a one-time code from the server.' : descriptions[state]}</p>
    {state === 'connected' && role && <p>Device role {role}</p>}
    {browser && state === 'connected' && api.addPasskey && passkeysAvailable() && <>
      <Button type="button" disabled={busy} onClick={() => {
        const name = window.prompt('Name this passkey', /iPhone|iPad|Android/.test(navigator.userAgent) ? 'My phone' : 'This browser')
        if (name !== null) void submit(async () => { await api.addPasskey!(name.trim() || 'Passkey'); setAdded('Passkey added. Next time, sign in with it instead of a pairing code.') })
      }}>Add a passkey for this device</Button>
      {added && <p role="status">{added}</p>}
    </>}
    {url && <p className="server-address">{url}</p>}
    {state !== 'managed' && <>
      {state !== 'connecting' && <form onSubmit={pair}>
        <p>Run <code>wolfpackctl pair</code> on the server to get a one-time code.</p>
        {!browser && <label>Server URL<input required autoComplete="off" type="url" placeholder="https://wolfpack.example.com" value={address} onChange={e => setAddress(e.target.value)} disabled={busy} /></label>}
        <label>Pairing code<input required autoComplete="off" spellCheck={false} type="password" maxLength={9} value={code} onChange={e => setCode(e.target.value)} disabled={busy} /></label>
        <Button type="submit" disabled={busy}>Pair server</Button>
      </form>}
      {browser && api.passkeySignIn && state !== 'connected' && state !== 'connecting' && (passkeysAvailable()
        ? <Button type="button" disabled={busy} onClick={() => void submit(() => api.passkeySignIn!())}>Sign in with a passkey</Button>
        : passkeyAddress() && <p>To sign in with a passkey, open <a href={passkeyAddress()!}>this page on localhost</a>.</p>)}
      {api.useEmbedded && state !== 'embedded' && <Button type="button" disabled={busy} onClick={() => void submit(() => api.useEmbedded!())}>Use embedded server</Button>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>
}
