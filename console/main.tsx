import { Activity, Bot, Database, Gauge, KeyRound, LayoutDashboard, Logs, Moon, Network, Sun, Wrench, Coins } from 'lucide-react'
import { StrictMode, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { forgetToken, readToken, saveToken, signInWithPasskey } from './api.ts'
import { passkeyAddress, passkeysAvailable } from '../ui/browser-session.ts'
import { Status } from './charts.tsx'
import { LiveContext, useLive, useLiveFeed } from './live.ts'
import { Access } from './views/access.tsx'
import { Assistant } from './views/assistant.tsx'
import { Logs as LogsView, Traces } from './views/observe.tsx'
import { Operations } from './views/ops.tsx'
import { Models } from './views/models.tsx'
import { Overview } from './views/overview.tsx'
import { Performance } from './views/performance.tsx'
import { Wolfpack } from './views/wolfpack.tsx'
import './style.css'
import { buildLabel, sameBuild, uiBuild, type Build } from '../ui/version.ts'
import { usePoll as useVersionPoll } from './live.ts'

function ConsoleVersion() {
  const { data } = useVersionPoll<{ server?: { version: string; commit?: string | null; dirty?: boolean } }>('/v1/console/overview', 60000)
  const server: Build | null = data?.server ? { version: data.server.version, commit: data.server.commit ?? null, dirty: !!data.server.dirty } : null
  const stale = !!server && !sameBuild(uiBuild, server)
  return (
    <div className="px-1 text-[10px] leading-4 text-[var(--muted)] opacity-70" title={stale ? 'The console page is a different build than the server. Reload to update.' : undefined}>
      <div>UI {buildLabel(uiBuild)}</div>
      <div>Server {server ? buildLabel(server) : '…'}{stale ? ' · reload' : ''}</div>
    </div>
  )
}

const views = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, render: () => <Overview /> },
  { id: 'performance', label: 'Performance', icon: Gauge, render: () => <Performance /> },
  { id: 'models', label: 'Models & tokens', icon: Coins, render: () => <Models /> },
  { id: 'wolfpack', label: 'Packs & data', icon: Database, render: () => <Wolfpack /> },
  { id: 'traces', label: 'Traces', icon: Network, render: () => <Traces /> },
  { id: 'logs', label: 'Logs', icon: Logs, render: () => <LogsView /> },
  { id: 'access', label: 'Access & interviews', icon: KeyRound, render: () => <Access /> },
  { id: 'operations', label: 'Operations', icon: Wrench, render: () => <Operations /> },
  { id: 'assistant', label: 'Assistant', icon: Bot, render: () => <Assistant /> },
] as const

type ViewId = (typeof views)[number]['id']

function useTheme() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => (localStorage.getItem('wolfpackd.theme') as 'light' | 'dark') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'))
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('wolfpackd.theme', theme)
  }, [theme])
  return [theme, setTheme] as const
}

function SignIn({ onDone, error }: { onDone: () => void; error?: string }) {
  const [value, setValue] = useState('')
  const [passkeyError, setPasskeyError] = useState<string>()
  return (
    <div className="flex h-full items-center justify-center p-6">
      <form
        className="w-full max-w-md rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-6"
        onSubmit={(e) => {
          e.preventDefault()
          try { saveToken(value) } catch { setPasskeyError('That is not a wolfpackd token.'); return }
          onDone()
        }}
      >
        <div className="mb-1 flex items-center gap-2 text-base font-semibold">
          <Activity size={18} /> wolfpackd console
        </div>
        <p className="mt-0 text-[var(--muted)]">
          Open this page with <code className="mono">npm run ctl -- console</code>, or paste the token from <code className="mono">&lt;root&gt;/server/control.token</code>. It stays in this tab only.
        </p>
        {error || passkeyError ? <p className="text-[var(--critical)]">{passkeyError ?? error}</p> : null}
        {passkeysAvailable() ? (
          <button
            type="button"
            onClick={() => signInWithPasskey().then(onDone, (e) => setPasskeyError((e as Error).message))}
            className="mb-3 w-full rounded-lg border border-[var(--line)] px-3 py-2 font-medium"
          >
            Sign in with a passkey
          </button>
        ) : passkeyAddress() ? (
          <p className="text-[var(--muted)]">To sign in with a passkey, open <a href={passkeyAddress()!}>this console on localhost</a>.</p>
        ) : null}
        <input
          autoFocus
          type="password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Device token"
          className="mono w-full rounded-lg border border-[var(--line)] bg-[var(--sunken)] px-3 py-2 outline-none focus:border-[var(--accent)]"
        />
        <button type="submit" className="mt-3 w-full rounded-lg bg-[var(--accent)] px-3 py-2 font-medium text-white">
          Open console
        </button>
      </form>
    </div>
  )
}

function Shell({ children, view, setView, onSignOut }: { children: ReactNode; view: ViewId; setView: (v: ViewId) => void; onSignOut: () => void }) {
  const [theme, setTheme] = useTheme()
  const live = useLive()
  return (
    <div className="grid h-full grid-cols-[212px_minmax(0,1fr)]">
      <nav className="flex flex-col gap-0.5 border-r border-[var(--line)] bg-[var(--sunken)] p-2">
        <div className="mb-2 flex items-center gap-2 px-2 pt-1 font-semibold">
          <Activity size={16} className="text-[var(--accent)]" /> wolfpackd
        </div>
        {views.map((v) => (
          <button
            key={v.id}
            type="button"
            onClick={() => setView(v.id)}
            className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-left ${view === v.id ? 'bg-[var(--panel)] font-medium shadow-[0_0_0_1px_var(--line)]' : 'text-[var(--muted)] hover:text-[var(--ink)]'}`}
          >
            <v.icon size={15} />
            {v.label}
          </button>
        ))}
        <div className="mt-auto flex flex-col gap-2 p-2">
          <Status tone={!live.connected ? 'critical' : live.runtime === 'ready' ? 'good' : live.runtime === 'failed' ? 'critical' : 'warning'}>
            {!live.connected ? 'Disconnected' : `Runtime ${live.runtime}`}
          </Status>
          <ConsoleVersion />
          <div className="flex gap-2">
            <button type="button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} className="rounded-lg border border-[var(--line)] p-1.5" title="Toggle theme">
              {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            </button>
            <button type="button" onClick={onSignOut} className="rounded-lg border border-[var(--line)] px-2 text-[12px] text-[var(--muted)]">
              Sign out
            </button>
          </div>
        </div>
      </nav>
      <main className="min-w-0 overflow-auto">{children}</main>
    </div>
  )
}

function App() {
  const [token, setToken] = useState(readToken)
  const [authError, setAuthError] = useState<string>()
  const [view, setView] = useState<ViewId>(() => (views.some((v) => v.id === location.hash.slice(1)) ? (location.hash.slice(1) as ViewId) : 'overview'))
  const live = useLiveFeed(!!token, () => {
    forgetToken()
    setAuthError('That token was refused. Pair again or use the control token.')
    setToken(null)
  })
  useEffect(() => {
    if (token) history.replaceState(null, '', '#' + view)
  }, [view, token])
  if (!token)
    return (
      <SignIn
        error={authError}
        onDone={() => {
          setAuthError(undefined)
          setToken(readToken())
        }}
      />
    )
  const current = views.find((v) => v.id === view)!
  return (
    <LiveContext.Provider value={live}>
      <Shell
        view={view}
        setView={setView}
        onSignOut={() => {
          forgetToken()
          setToken(null)
        }}
      >
        {current.render()}
      </Shell>
    </LiveContext.Provider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
