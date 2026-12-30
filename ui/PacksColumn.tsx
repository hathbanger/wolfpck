import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import { Hammer, PanelLeftClose, PanelLeftOpen, Plus, Settings2 } from 'lucide-react'
import type { Row } from './cards'
import { packColorStyle } from './appearance'
import { CommandCenterIcon, PackIcon } from './PackIcon'
import { movePack, orderPacks, readPackOrder, savePackOrder } from './pack-order'
import { startVisibleInterval } from './visible-interval'
import './packs-column.css'
import { LeftMenuResize, type LeftMenuSize } from './LeftMenuResize'

export function PacksColumn({ packs, pack, loading, refresh, create, select, commandCenterOpen, openCommandCenter, settingsOpen, openSettings, workshop, workshopOpen, resize }: {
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
}) {
  const [expanded, setExpanded] = useState(false)
  const toggleLabel = expanded ? 'Collapse Packs rail' : 'Expand Packs rail'
  const [pending, setPending] = useState<Record<string, number>>({})
  const workshopNews = pending.workshop ?? 0
  const hasPacks = packs.length > 0
  const [order, setOrder] = useState(() => readPackOrder())
  const ordered = orderPacks(packs, order, p => p.id)
  const list = useRef<HTMLUListElement>(null)
  const dragged = useRef<string | undefined>(undefined)
  const moved = useRef<string | undefined>(undefined)
  const [drop, setDrop] = useState<{ id: string; after: boolean }>()
  useLayoutEffect(() => {
    if (!moved.current) return
    const choice = list.current?.querySelector<HTMLButtonElement>(`[data-pack-choice="${CSS.escape(moved.current)}"]`)
    moved.current = undefined
    choice?.focus({ preventScroll: true })
    choice?.scrollIntoView({ block: 'nearest' })
  }, [order])
  function place(id: string, target: string, after: boolean) {
    const ids = ordered.map(p => p.id as string)
    const next = movePack(ids, id, target, after)
    if (next.every((other, index) => other === ids[index])) return
    moved.current = id
    savePackOrder(next)
    setOrder(next)
  }
  function dropPoint(event: DragEvent<HTMLUListElement>) {
    const row = (event.target as Element).closest<HTMLElement>('[data-pack-row]')
    if (!row) return drop
    const box = row.getBoundingClientRect()
    return { id: row.dataset.packRow!, after: event.clientY > box.top + box.height / 2 }
  }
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
    <button type="button" className="packs-create packs-command-center" aria-label="Command Center" title="Command Center"
      aria-current={commandCenterOpen ? 'page' : undefined} onClick={openCommandCenter}>
      <CommandCenterIcon size={22} />
      {expanded && <span>Command Center</span>}
    </button>
    <button type="button" className="packs-create packs-workshop" aria-label="Workshop" title="Workshop"
      aria-current={workshopOpen ? 'page' : undefined} onClick={workshop}
      aria-description={workshopNews ? workshopNews + ' Workshop decisions and recoveries' : undefined}>
      <Hammer size={16} aria-hidden="true" />
      {expanded && <span>Workshop</span>}
      {workshopNews > 0 && <span className="packs-badge" aria-hidden="true">{workshopNews > 99 ? '99+' : workshopNews}</span>}
    </button>
    <div className="packs-list">
      {loading && !hasPacks && <small className={expanded ? undefined : 'sr-only'} role="status">Loading…</small>}
      <ul ref={list}
        onDragOver={event => {
          if (!dragged.current) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          const next = dropPoint(event)
          if (next?.id !== drop?.id || next?.after !== drop?.after) setDrop(next)
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop(undefined)
        }}
        onDrop={event => {
          const id = dragged.current
          const next = dropPoint(event)
          dragged.current = undefined
          setDrop(undefined)
          if (!id) return
          event.preventDefault()
          if (next) place(id, next.id, next.after)
        }}>
        {ordered.map((p, index) => <li key={p.id} data-pack-row={p.id}
          data-drop-edge={drop?.id === p.id && dragged.current !== p.id ? (drop?.after ? 'after' : 'before') : undefined}>
          <button type="button" className="packs-choice" style={packColorStyle(p.colorTheme)} data-pack-choice={p.id}
            aria-label={p.name} aria-current={p.id === pack ? 'true' : undefined} title={p.name}
            draggable aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            onDragStart={event => {
              dragged.current = p.id
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('application/x-wolfpack-pack', p.id)
            }}
            onDragEnd={() => { dragged.current = undefined; setDrop(undefined) }}
            onKeyDown={event => {
              if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
              event.preventDefault()
              const after = event.key === 'ArrowDown'
              const target = ordered[index + (after ? 1 : -1)]
              if (target) place(p.id, target.id, after)
            }}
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
    <button type="button" className="packs-create packs-settings" aria-label="App Settings" title="App Settings"
      aria-current={settingsOpen ? 'page' : undefined} disabled={!openSettings} onClick={openSettings}>
      <Settings2 size={16} aria-hidden="true" />
      {expanded && <span>App Settings</span>}
    </button>
  </nav>
}
