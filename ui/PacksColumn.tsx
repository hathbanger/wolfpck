import { useEffect, useState } from 'react'
import { Hammer, PanelLeftClose, PanelLeftOpen, Plus, Radio, Settings2 } from 'lucide-react'
import type { Row } from './cards'
import { packColorStyle } from './appearance'
import { PackIcon } from './PackIcon'
import { startVisibleInterval } from './visible-interval'
import './packs-column.css'
import { LeftMenuResize, type LeftMenuSize } from './LeftMenuResize'

export function PacksColumn({ packs, pack, loading, refresh, create, select, commandCenterOpen, openCommandCenter, settingsOpen, openSettings, workshop, workshopOpen, workshopNews, resize }: {
  resize: LeftMenuSize
  packs: Row[]
  pack: string
  loading: boolean
  refresh: () => Promise<Record<string, number>>
  create?: () => void
  select: (id: string, notifications?: boolean) => void
  commandCenterOpen: boolean
  openCommandCenter: () => void
  settingsOpen: boolean
  openSettings?: () => void
  workshop: () => void
  workshopOpen: boolean
  workshopNews: number
}) {
  const [expanded, setExpanded] = useState(false)
  const toggleLabel = expanded ? 'Collapse Packs rail' : 'Expand Packs rail'
  const [pending, setPending] = useState<Record<string, number>>({})
  const hasPacks = packs.length > 0
  useEffect(() => {
    if (loading) return
    let active = true
    let reading = false
    let changed = false
    async function load() {
      if (document.hidden) return
      if (reading) {
        changed = true
        return
      }
      reading = true
      do {
        changed = false
        try {
          const counts = await refresh()
          if (active) setPending(counts)
        } catch {
          // Keep the last known rail state and retry on the next change or wake.
        }
      } while (active && changed && !document.hidden)
      reading = false
    }
    const stop = startVisibleInterval(load, 10_000, { allPacks: true, refreshOnWake: true })
    void load()
    return () => { active = false; stop() }
  }, [loading, refresh])

  return <nav id="packs-rail" className="packs-column" aria-label="Packs" data-expanded={expanded || undefined}>
    <div className="traffic-space" aria-hidden="true" />
    {expanded && <LeftMenuResize label="Resize Packs rail" controls="packs-rail" size={resize} />}
    <button type="button" className="packs-create packs-toggle" aria-label={toggleLabel}
      aria-expanded={expanded} title={toggleLabel} onClick={() => setExpanded(current => !current)}>
      {expanded ? <PanelLeftClose aria-hidden="true" /> : <PanelLeftOpen aria-hidden="true" />}
      {expanded && <span>Packs</span>}
    </button>
    <div className="packs-list">
      {loading && !hasPacks && <small className={expanded ? undefined : 'sr-only'} role="status">Loading…</small>}
      <ul>
        {packs.map(p => <li key={p.id}>
          <button type="button" className="packs-choice" style={packColorStyle(p.colorTheme)} data-pack-choice={p.id}
            aria-label={p.name} aria-current={p.id === pack ? 'true' : undefined} title={p.name}
            onClick={() => { if (p.id !== pack) select(p.id) }}>
            <PackIcon name={p.icon} size={22} color={p.colorTheme && p.colorTheme !== 'neutral' ? 'var(--pack-accent)' : undefined} />
            {expanded && <span>{p.name}</span>}
          </button>
          {pending[p.id] > 0 && <button type="button" className="packs-notifications"
            aria-label={`Notifications for ${p.name}`}
            aria-description={`${pending[p.id]} pending notifications`}
            title={`${p.name}: ${pending[p.id]} pending notifications`}
            onClick={() => select(p.id, true)}>
            {pending[p.id] > 99 ? '99+' : pending[p.id]}
          </button>}
        </li>)}
      </ul>
    </div>
    {create && <button type="button" className="packs-create" aria-label="New Pack" title="New Pack" onClick={create}>
      <Plus size={16} aria-hidden="true" />
      {expanded && <span>New Pack</span>}
    </button>}
    <button type="button" className="packs-create packs-command-center" aria-label="Command Center" title="Command Center"
      aria-current={commandCenterOpen ? 'page' : undefined} onClick={openCommandCenter}>
      <Radio size={19} aria-hidden="true" />
      {expanded && <span>Command Center</span>}
    </button>
    <button type="button" className="packs-create packs-workshop" aria-label="Workshop" title="Workshop"
      aria-current={workshopOpen ? 'page' : undefined} onClick={workshop}
      aria-description={workshopNews ? workshopNews + ' new Workshop releases' : undefined}>
      <Hammer size={16} aria-hidden="true" />
      {expanded && <span>Workshop</span>}
      {workshopNews > 0 && <span className="packs-badge" aria-hidden="true">{workshopNews > 99 ? '99+' : workshopNews}</span>}
    </button>
    <button type="button" className="packs-create packs-settings" aria-label="App Settings" title="App Settings"
      aria-current={settingsOpen ? 'page' : undefined} disabled={!openSettings} onClick={openSettings}>
      <Settings2 size={16} aria-hidden="true" />
      {expanded && <span>App Settings</span>}
    </button>
  </nav>
}
