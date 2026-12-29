import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { displayTime } from './display-time'
import { WorkspaceSummary } from './PackWorkspace'
import { AgentMailSettings } from './AgentMailSettings'
import { HostPermissions } from './HostPermissions'
import { FullAccess } from './FullAccess'
import { ExtensionsSettings } from './ExtensionsSettings'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Monitor,
  Moon,
  Pause,
  Play,
  Plus,
  Search,
  Sun,
  Terminal,
  UsersRound,
} from 'lucide-react'
import { GiCircleForest } from 'react-icons/gi'
import { Face } from './Chrome'
import { PackIcon } from './PackIcon'
import { Button } from './Button'
import { api, type Row } from './cards'
import { browser } from './api'
import './workspace.css'
import {
  colorMode,
  paletteChoices,
  palettes,
  paletteTokens,
  pickTheme,
  selectedTheme,
  shownTheme,
  packColorStyle,
  type Appearance as AppearanceChoice,
  type Theme,
} from './appearance'
import { packColors, type PackColor } from '../runtime/pack-colors.ts'
import './appearance.css'
import { ServerConnection } from './ServerConnection'

const sections = ['General', 'Agents', 'Archived', 'Assistants', 'Extensions', 'About'] as const
type Section = (typeof sections)[number]
export type ArchivedRow = { id: string; open: string; title: string; detail: string }
const palettePreference = 'appearance-palette'

function applyPalette(theme: Theme) {
  const colors = palettes.find(([id]) => id === theme)?.[3]
  const root = document.documentElement
  root.toggleAttribute('data-custom-palette', !!colors)
  paletteTokens.forEach((token, index) => {
    if (colors) root.style.setProperty('--' + token, colors[index])
    else root.style.removeProperty('--' + token)
  })
}

let showing: AppearanceChoice | undefined
let systemDark: MediaQueryList | undefined

function osDark() {
  if (!systemDark) {
    systemDark = window.matchMedia('(prefers-color-scheme: dark)')
    systemDark.addEventListener('change', () => {
      if (showing) showAppearance(showing)
    })
  }
  return systemDark.matches
}

function showAppearance(next: AppearanceChoice) {
  showing = next
  applyPalette(shownTheme(next, osDark()))
}

function savedAppearance(mode: Parameters<typeof selectedTheme>[0]): AppearanceChoice {
  const last = localStorage.getItem(palettePreference)
  return {
    theme: selectedTheme(mode, last),
    choices: paletteChoices(
      localStorage.getItem(palettePreference + '-light'),
      localStorage.getItem(palettePreference + '-dark'),
      last,
    ),
  }
}

export function restoreAppearance() {
  void api.command('appearance').then(mode => {
    showAppearance(savedAppearance(mode))
  }).catch(() => {})
}

function DesktopNotifications({ fail }: { fail: (message: string) => void }) {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  useEffect(() => {
    let live = true
    api.command('desktopNotifications').then(value => { if (live) setEnabled(value) })
      .catch(e => { if (live) fail(e.message) })
    return () => { live = false }
  }, [fail])
  async function change(value?: boolean) {
    setBusy(true)
    setStatus('')
    if (value !== undefined) setEnabled(value)
    try {
      if (value === undefined) {
        await api.command('testDesktopNotification')
        setStatus('Test notification sent.')
      } else setEnabled(await api.command('desktopNotifications', { enabled: value }))
    } catch (e) {
      if (value !== undefined) setEnabled(enabled)
      setStatus((e as Error).message)
    } finally { setBusy(false) }
  }
  return <section>
    <h2>Desktop notifications</h2>
    <div className="settings-group">
      <div className="settings-row">
        <label className="setting-info" htmlFor="desktop-notifications">
          <strong>Agent messages</strong>
          <small>Notify me about agent messages across my Packs</small>
        </label>
        <Button disabled={!enabled || busy} onClick={() => void change()}>Send test</Button>
        <input id="desktop-notifications" type="checkbox" aria-label="Notify me about agent messages across my Packs"
          checked={enabled === true} disabled={busy || enabled === null}
          onChange={e => void change(e.target.checked)} />
      </div>
    </div>
    {status && <p role="status">{status}</p>}
  </section>
}

const zoomChoices = [
  ['small', 'Small', 13],
  ['default', 'Default', 15],
  ['large', 'Large', 18],
  ['extra-large', 'Extra large', 21],
] as const

function Zoom({ fail }: { fail: (message: string) => void }) {
  const [size, setSize] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const read = () => void api.command('zoom').then(value => { if (live) setSize(value) })
      .catch(e => { if (live) fail(e.message) })
    read()
    // The View menu and its shortcuts change zoom too, and zooming resizes the page.
    window.addEventListener('resize', read)
    return () => {
      live = false
      window.removeEventListener('resize', read)
    }
  }, [fail])
  async function choose(value: string) {
    try {
      setSize(await api.command('zoom', { size: value }))
    } catch {
      fail('Couldn’t save your zoom size.')
    }
  }
  return (
    <section>
      <h2 id="zoom-heading">Zoom</h2>
      <div className="settings-group">
        <div className="settings-row settings-choice-row">
          <span className="setting-info">
            <strong>Text and control size</strong>
            <small>Applies to the whole app.</small>
          </span>
          <div className="theme-options zoom-options" role="group" aria-labelledby="zoom-heading">
            {zoomChoices.map(([id, label, sample]) => (
              <button type="button" key={id} aria-pressed={size === id} disabled={size === null}
                onClick={() => void choose(id)}>
                <span className="zoom-sample" aria-hidden="true" style={{ fontSize: sample }}>Aa</span>
                <span className="theme-label">
                  {label}
                  {size === id && <Check aria-hidden="true" className="theme-check" />}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

function ChromeExtension({ fail }: { fail: (message: string) => void }) {
  const [shown, setShown] = useState(false)
  const [copied, setCopied] = useState('')
  const [copyError, setCopyError] = useState('')
  const [busy, setBusy] = useState(false)

  async function copyConnection() {
    setBusy(true)
    setCopied('')
    setCopyError('')
    try {
      const { expires } = await api.command('chromeExtension', { action: 'connect' })
      setCopied(new Date(expires).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
    } catch (error) {
      const reason = error instanceof Error && error.message ? error.message : 'Try again.'
      setCopyError(`Couldn’t copy the connection. ${reason}`)
    } finally {
      setBusy(false)
    }
  }

  async function act(work: () => Promise<void>) {
    setBusy(true)
    try {
      await work()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section>
      <h2>Chrome</h2>
      <div className="settings-group">
        <div className="settings-row">
          <span className="setting-info">
            <strong>1. Get the extension</strong>
            <small>{shown ? 'It’s in the Finder window that just opened.' : 'Ask your agents about any page, from a side panel in Chrome.'}</small>
          </span>
          <Button type="button" disabled={busy} onClick={() => void act(async () => {
            await api.command('chromeExtension', { action: 'show' })
            setShown(true)
          })}>Show in Finder</Button>
        </div>
        <div className="settings-row">
          <span className="setting-info">
            <strong>2. Add it to Chrome</strong>
            <small>Open <code className="chrome-address">chrome://extensions</code>, turn on Developer mode, then drag the folder onto that page.</small>
          </span>
        </div>
        <div className="settings-row">
          <span className="setting-info">
            <strong>3. Connect it</strong>
            <small role="status">{copied ? `Copied. Click the Wolfpack icon in Chrome and paste it before ${copied}. It works once.` : 'Copy this, then click the Wolfpack icon in Chrome and paste.'}</small>
            {copyError && <small role="alert" className="failure">{copyError}</small>}
          </span>
          <Button type="button" disabled={busy} onClick={() => void copyConnection()}>Copy connection</Button>
        </div>
      </div>
    </section>
  )
}

export function Appearance({ fail }: { fail: (message: string) => void }) {
  const [appearance, setAppearance] = useState<AppearanceChoice | null>(null)
  const [saving, save] = useState(false)
  useEffect(() => {
    let live = true
    api
      .command('appearance')
      .then((value) => {
        if (live) setAppearance(savedAppearance(value))
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
    return () => {
      live = false
    }
  }, [fail])
  async function choose(value: Theme) {
    if (!appearance) return
    const next = pickTheme(appearance, value, osDark())
    save(true)
    try {
      await api.command('appearance', { theme: colorMode(next.theme) })
      localStorage.setItem(palettePreference, next.theme)
      localStorage.setItem(palettePreference + '-light', next.choices.light)
      localStorage.setItem(palettePreference + '-dark', next.choices.dark)
      showAppearance(next)
      setAppearance(next)
    } catch {
      fail('Couldn’t save your appearance preference.')
    } finally {
      save(false)
    }
  }
  function option(value: Theme, label: string, Icon: typeof Sun) {
    const selected = appearance?.theme === 'system'
      ? value === 'system' || Object.values(appearance.choices).includes(value)
      : appearance?.theme === value
    return (
      <button type="button" key={value} aria-pressed={selected}
        disabled={saving || !appearance} onClick={() => void choose(value)}>
        <span className="theme-label">
          <Icon aria-hidden="true" />
          {label}
          {selected && <Check aria-hidden="true" className="theme-check" />}
        </span>
      </button>
    )
  }
  return (
    <section>
      <h2>Appearance</h2>
      <div className="settings-group">
        <div className="settings-row settings-choice-row">
          <span className="setting-info">
            <strong>Match system</strong>
            <small>Follow this computer’s light or dark mode.</small>
          </span>
          <div className="theme-options settings-system-choice" role="group" aria-label="Follow system appearance">
            {option('system', 'System', Monitor)}
          </div>
        </div>
      </div>
      {(['light', 'dark'] as const).map(group => (
        <div className="theme-palette-group" key={group}>
          <h3 id={'appearance-' + group}>{group === 'light' ? 'Light palettes' : 'Dark palettes'}</h3>
          <div className="theme-options" role="group" aria-labelledby={'appearance-' + group}>
            {palettes.filter(([, , mode]) => mode === group).map(([id, label]) =>
              option(id, label, group === 'light' ? Sun : Moon),
            )}
          </div>
        </div>
      ))}
    </section>
  )
}

export function Settings({
  initialSection='General', setup, editPack, editIcon, changeColor,
  pack,
  data,
  act,
  inspect,
  modal,
  registering,
  thread,
  fail,
  archived,
  restoreArchived,
}: {
  setup?: ReactNode
  editPack: () => void
  editIcon: () => void
  changeColor: (color: PackColor) => Promise<void>
  initialSection?: Section
  pack: string
  data: PackSnapshotView
  act: (action: string, args: Row) => Promise<any>
  inspect: (agent: Row) => void
  modal: (name: string) => void
  registering: boolean
  thread: string
  fail: (message: string) => void
  archived: { groups: ArchivedRow[]; councils: ArchivedRow[]; canRestore: boolean }
  restoreArchived: (kind: 'group' | 'council', row: ArchivedRow) => Promise<void>
}) {
  const [section, setSection] = useState<Section>(initialSection)
  const [query, setQuery] = useState('')
  const [assistants, setAssistants] = useState<Row[] | null>(null)
  const [discoveryError, setDiscoveryError] = useState(false)
  const [restoreId, setRestoreId] = useState('')
  const [restored, setRestored] = useState('')
  const [colorSaving, setColorSaving] = useState(false)
  const [colorError, setColorError] = useState('')
  const [pausing, setPausing] = useState(false)
  const tabs = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (section !== 'Assistants' || registering) return
    let live = true
    setAssistants(null)
    setDiscoveryError(false)
    api
      .command('discovery', { pack })
      .then((rows) => {
        if (live) setAssistants(rows)
      })
      .catch(() => {
        if (live) setDiscoveryError(true)
      })
    return () => {
      live = false
    }
  }, [section, registering, pack])
  const agents = data.agents as Row[],
    removed = data.removed as Row[]
  const matches = removed.filter((a) =>
    (a.name + ' ' + a.role).toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <section className="settings-page">
      <h1>Settings</h1>
      <div
        className="settings-tabs"
        ref={tabs}
        role="tablist"
        aria-label="Settings sections"
      >
        {sections.map((s, i) => (
          <button
            key={s}
            role="tab"
            aria-selected={s === section}
            id={'tab-' + s}
            aria-controls="settings-section"
            tabIndex={s === section ? 0 : -1}
            onClick={() => setSection(s)}
            onKeyDown={(e) => {
              const next = (i + 1) % sections.length
              const previous = (i + sections.length - 1) % sections.length
              const target = {
                ArrowRight: next,
                ArrowDown: next,
                ArrowLeft: previous,
                ArrowUp: previous,
                Home: 0,
                End: sections.length - 1,
              }[e.key]
              if (target === undefined) return
              e.preventDefault()
              setSection(sections[target])
              tabs.current?.querySelectorAll('button')[target].focus()
            }}
          >
            {s}
          </button>
        ))}
      </div>
      <div
        id="settings-section"
        role="tabpanel"
        aria-labelledby={'tab-' + section}
        key={section}
        className="settings-section"
      >
        {section === 'General' && (
          <>
            {setup && (
              <section>
                <h2>Setup</h2>
                {setup}
              </section>
            )}
            {!browser && <Zoom fail={fail} />}
            <Appearance fail={fail} />
            <DesktopNotifications fail={fail} />
            {!browser && <ChromeExtension fail={fail} />}
            <ServerConnection />
            <section>
              <h2>Computer</h2>
              <HostPermissions />
              <FullAccess />
            </section>
            <section>
              <h2>Email</h2>
              <AgentMailSettings pack={pack} agents={agents} />
            </section>
            <section>
              <h2>{data.pack.name}</h2>
              <div className="settings-group">
                <div className="settings-row">
                  <span className="setting-icon"><PackIcon name={data.pack.icon} size={22}/></span>
                  <span className="setting-info"><strong>Pack icon</strong><small>Shown wherever this Pack is listed.</small></span>
                  <Button onClick={editIcon}>Edit Pack icon</Button>
                </div>
                {!data.workshop && <div className="settings-row pack-color-row">
                  <span className="setting-icon"><span className="pack-color-current" aria-hidden="true" /></span>
                  <span className="setting-info"><strong>Pack color</strong><small>Tints this Pack’s menus and chats.</small></span>
                  <div className="pack-color-choices" role="group" aria-label="Pack color choices">
                    {packColors.map(color => <button key={color.id} type="button" disabled={colorSaving}
                      aria-pressed={(data.pack.colorTheme ?? 'neutral') === color.id} style={packColorStyle(color.id)}
                      onClick={async () => {
                        setColorSaving(true)
                        setColorError('')
                        try { await changeColor(color.id) }
                        catch (error) { setColorError(error instanceof Error ? error.message : String(error)) }
                        finally { setColorSaving(false) }
                      }}><span aria-hidden="true" />{color.name}</button>)}
                  </div>
                  {colorError && <p role="alert" className="failure">{colorError}</p>}
                </div>}
                <WorkspaceSummary pack={pack} settings={data.pack.workspace} edit={editPack} />
                <div className="settings-row">
                  <span
                    className={
                      'setting-icon status-' +
                      (data.pack.paused ? 'paused' : 'active')
                    }
                  >
                    {data.pack.paused ? <Pause /> : <Play />}
                  </span>
                  <span className="setting-info">
                    <strong>Pack activity</strong>
                    <small>{data.pack.paused ? 'Paused' : 'Running'}</small>
                  </span>
                  <Button
                    disabled={pausing}
                    onClick={async () => {
                      setPausing(true)
                      try {
                        await act('pause', { paused: !data.pack.paused })
                      } finally {
                        setPausing(false)
                      }
                    }}
                  >
                    {data.pack.paused ? 'Resume Pack' : 'Pause Pack'}
                  </Button>
                </div>
                <button
                  className="settings-row row-link"
                  onClick={() => setSection('Archived')}
                >
                  <span className="setting-icon">
                    <Archive />
                  </span>
                  <span className="setting-info">
                    <strong>Archived</strong>
                    <small>
                      {archived.groups.length} group {archived.groups.length === 1 ? 'chat' : 'chats'} · {archived.councils.length} {archived.councils.length === 1 ? 'council' : 'councils'}
                    </small>
                  </span>
                  <ChevronRight />
                </button>
                <button
                  className="settings-row row-link"
                  onClick={() => setSection('Agents')}
                >
                  <span className="setting-icon">
                    <UsersRound />
                  </span>
                  <span className="setting-info">
                    <strong>Pack agents</strong>
                    <small>
                      {agents.length} active · {removed.length} removed
                    </small>
                  </span>
                  <ChevronRight />
                </button>
              </div>
            </section>
          </>
        )}
        {section === 'Archived' && (
          <>
            {([['group', 'Group chats', archived.groups, 'No archived group chats.'],
              ['council', 'Councils', archived.councils, 'No archived councils.']] as const).map(([kind, heading, rows, empty]) => (
              <section key={kind}>
                <div className="settings-heading">
                  <h2>
                    {heading} <em>{rows.length}</em>
                  </h2>
                </div>
                <div className="settings-group">
                  {rows.map((row) => (
                    <div className="settings-row" key={row.id}>
                      <span className="setting-icon">
                        <Archive />
                      </span>
                      <span className="setting-info">
                        <strong>{row.title}</strong>
                        <small>{row.detail}</small>
                      </span>
                      {archived.canRestore && (
                        <Button
                          aria-label={'Restore ' + row.title}
                          disabled={!!restoreId}
                          onClick={async () => {
                            setRestoreId(row.id)
                            try {
                              await restoreArchived(kind, row)
                            } finally {
                              setRestoreId('')
                            }
                          }}
                        >
                          {restoreId === row.id ? 'Restoring…' : 'Restore'}
                        </Button>
                      )}
                    </div>
                  ))}
                  {!rows.length && <p>{empty}</p>}
                </div>
              </section>
            ))}
          </>
        )}
        {section === 'Agents' && (
          <>
            <section>
              <div className="settings-heading">
                <h2>
                  Active agents <em>{agents.length}</em>
                </h2>
                <Button onClick={() => modal('Add agent')}>
                  <Plus />
                  Add agent
                </Button>
              </div>
              <div className="settings-group">
                {agents.map((a) => (
                  <button
                    key={a.id}
                    aria-label={'Edit ' + a.name}
                    className="settings-row row-link"
                    onClick={() => inspect(a)}
                  >
                    <Face agent={a} />
                    <span className="setting-info">
                      <strong>{a.name}</strong>
                      <small>{a.role}</small>
                    </span>
                    <ChevronRight />
                  </button>
                ))}
                {!agents.length && (
                  <p className="settings-note">
                    Add an agent to start a conversation in this Pack.
                  </p>
                )}
              </div>
            </section>
            <details className="agent-archive">
              <summary>
                <Archive />
                <span>Removed agents</span>
                <em>{removed.length}</em>
                <ChevronDown />
              </summary>
              <div className="archive-contents">
                <p>Restore an agent to bring back their chats and files.</p>
                {!!removed.length && (
                  <label className="settings-search">
                    <Search />
                    <input
                      aria-label="Find a removed agent"
                      type="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search by name or role"
                    />
                  </label>
                )}
                {matches.map((a) => (
                  <div className="settings-row" key={a.id}>
                    <Face agent={a} />
                    <span className="setting-info">
                      <strong>{a.name}</strong>
                      <small>
                        {a.role} · Removed{' '}
                        {displayTime(a.removed_at)}
                      </small>
                    </span>
                    <Button
                      disabled={!!restoreId}
                      onClick={async () => {
                        setRestoreId(a.id)
                        try {
                          if (await act('restoreMember', { id: a.id }))
                            setRestored(a.name + ' restored to the Pack.')
                        } finally {
                          setRestoreId('')
                        }
                      }}
                    >
                      {restoreId === a.id ? 'Restoring…' : 'Restore'}
                    </Button>
                  </div>
                ))}
                {!matches.length && (
                  <p>
                    {removed.length
                      ? 'No matching agents.'
                      : 'No removed agents.'}
                  </p>
                )}
              </div>
            </details>
            <span role="status" className="settings-feedback">
              {restored}
            </span>
          </>
        )}
        {section === 'Assistants' && (
          <section>
            <div className="settings-heading">
              <h2>Installed assistants</h2>
              <Button onClick={() => modal('Register executable')}>
                <Plus />
                Register executable
              </Button>
            </div>
            {discoveryError ? (
              <p role="alert">
                Assistant discovery failed. Reopen Assistants to try again.
              </p>
            ) : assistants === null ? (
              <p role="status">Checking installed assistants…</p>
            ) : (
              <div className="settings-group">
                {assistants.map((a, i) => (
                  <div className="assistant-item" key={a.name + i}>
                    <div className="settings-row">
                      <span className="setting-icon">
                        <Terminal />
                      </span>
                      <span className="setting-info">
                        <strong>{a.name}</strong>
                        <small>
                          {a.path
                            ? a.version || a.tier
                            : 'Executable unavailable on this Mac'}
                        </small>
                      </span>
                      <span className="assistant-state">
                        {a.path
                          ? a.tier === 'Registered only'
                            ? 'Registered'
                            : 'Detected'
                          : 'Unavailable'}
                      </span>
                    </div>
                    {a.path && (
                      <details className="assistant-details">
                        <summary>Executable details</summary>
                        <code>{a.path}</code>
                        <small>{a.tier}</small>
                    {a.tier === 'Explicit native checkpoint' && thread && (
                      <Button
                        onClick={() => act('codexCheckpoint', { thread })}
                      >
                        Open or resume native checkpoint
                      </Button>
                    )}

                      </details>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
        {section === 'Extensions' && <ExtensionsSettings fail={fail} />}
        {section === 'About' && (
          <section className="settings-about">
            <div className="about-brand">
              <GiCircleForest />
              <h2>Wolfpack</h2>
            </div>
            <p>Your Packs, conversations, and workspace settings are stored on this Mac.</p>
            <p className="settings-note">
              Circle forest by Delapouite · Game-icons.net · CC BY 3.0
            </p>
          </section>
        )}
      </div>
    </section>
  )
}
