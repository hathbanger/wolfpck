import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { councilTitle } from '../runtime/council-title.ts'
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  Check,
  Ticket,
  Droplets,
  FolderOpen,
  Layers,
  LibraryBig,
  ScrollText,
  Plus,
  Settings2,
  UsersRound,
  Landmark,
  Mic,
  UserRoundPlus,
  Boxes,
  Trash2,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightOpen,
  ScanLine,
  Search,
  Pin,
  PinOff,
} from 'lucide-react'
import { DenIcon, PackIcon } from './PackIcon'
import { LeftMenuResize, type LeftMenuSize } from './LeftMenuResize'
import chiefPortrait from './chief-of-staff.jpg'
import { VersionTag } from './VersionTag'
import { ActionMenu, type MenuAnchor } from './ActionMenu'
import {
  addSidebarDen,
  withPackDens,
  moveWolfToDen,
  readSidebarDen,
  saveSidebarDen,
  sidebarWolfGroups,
  toggleSidebarDen,
  wolfDen,
  type SidebarDenLayout,
} from './sidebar-den'
import { Button } from './Button'
import { councilMonograms, currentPackCouncilSittings, sidebarCouncils } from './sidebar-councils'
import { sidebarGroupChats } from './sidebar-group-chats'
import { agentChatRoutes } from './agent-chat-routes'
import { sidebarRole } from './sidebar-role'
import { pinnedWolfChats } from './pinned-wolves'
import { GroupChatIcon } from './GroupChatIcon'
import './group-chats.css'
import {
  agentColors,
  agentPatterns,
  type AgentColor,
  type AgentPattern,
} from '../runtime/agent-colors'
import { wolfColors } from './wolf-shape'
import type { Row } from './cards'
import { wolfStill } from './wolf-shape'
import { productMarkPath, productMarkTransform } from '../runtime/product-mark.ts'
import { coatColor, faceTraits } from './face-traits'
export { coatColor } from './face-traits'
export function Face({
  agent,
  mark = false,
  brand = false,
  busy = false,
  className = '',
}: {
  agent?: Row
  mark?: boolean
  brand?: boolean
  busy?: boolean
  className?: string
}) {
  if (brand) return (
    <span aria-hidden="true" className={['face', className, busy ? 'working' : ''].join(' ')}>
      <svg className="wolf-still" viewBox="0 0 64 64" fill="var(--ink)" focusable="false">
        <path d={productMarkPath} fillRule="evenodd" transform={productMarkTransform}/>
      </svg>
    </span>
  )
  if (!mark && agent?.chief) return (
    <span aria-hidden="true" className={['face',className,busy ? 'working' : ''].join(' ')}>
      <img className="wolf-still chief-portrait" src={chiefPortrait} alt="" draggable={false}/>
    </span>
  )
  const key = mark ? 'pack' : (agent?.id ?? agent?.name ?? 'pack')
  const { portrait, color, pattern, glasses, badge } = faceTraits(agent ?? {}, mark)
  return (
    <span
      aria-hidden="true"
      data-wolf={key}
      data-pose={portrait}
      data-color={color}
      data-pattern={pattern}
      data-glasses={glasses}
      className={['face', className, busy ? 'working' : ''].join(' ')}
    >
      <img
        className="wolf-still"
        src={wolfStill(portrait, color, pattern, glasses)}
        alt=""
        draggable={false}
      />
      <span className="wolf-motion-layer" />
      {badge && <b className="custom-face">{badge}</b>}
    </span>
  )
}
export function Popover({
  label,
  trigger,
  children,
  className = '',
}: React.PropsWithChildren<{
  label: string
  trigger: React.ReactNode
  className?: string
}>) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (ref.current?.open && !ref.current.contains(e.target as Node))
        ref.current.open = false
    }
    function escape(e: KeyboardEvent) {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !document.querySelector('dialog[open]') &&
        ref.current?.open
      ) {
        e.preventDefault()
        ref.current.open = false
        ref.current.querySelector('summary')?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [])
  return (
    <details ref={ref} className={'popover ' + className}>
      <summary role="button" aria-label={label} title={label}>
        {trigger}
      </summary>
      <div
        className="pop-content"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button') && ref.current)
            ref.current.open = false
        }}
      >
        {children}
      </div>
    </details>
  )
}
export function Rail({
  hasIssueRemote,
  packs,
  pack,
  agents,
  data,
  thread,
  page,
  onPage,
  fileTarget,
  reorder,
  toolsOpen,
  toggleTools,
  packOpen,
  togglePack,
  openArchive,
  modal,
  nav,
  openWolfChat,
  wolfPins,
  toggleWolfPin,
  onRemove,
  inspect,
  jumpToLatest,
  setColor,
  setPattern,
  commands,
  resize,
}: {
  resize: LeftMenuSize
  hasIssueRemote: boolean
  packs: Row[]
  pack: string
  agents: Row[]
  data: PackSnapshotView | null
  thread: string
  page: string
  toolsOpen: boolean
  toggleTools: () => void
  onPage: (s: string) => void
  fileTarget?: string
  reorder: (order: string[]) => void
  packOpen: boolean
  openArchive: () => void
  togglePack: () => void
  modal: (s: string) => void
  nav: (s: string) => void
  openWolfChat: (thread: string) => void
  wolfPins: readonly string[]
  toggleWolfPin?: (id: string) => void
  jumpToLatest: () => void
  inspect: (a: Row) => void
  setColor: (a: Row, color: AgentColor) => void
  setPattern: (a: Row, pattern: AgentPattern) => void
  commands: () => void
  onRemove: (a: Row) => void
}) {
  const [menu, setMenu] = useState<
    (MenuAnchor & { id?: string; colors?: boolean; patterns?: boolean; moveToDen?: boolean }) | null
  >(null)
  const rank = new Map<string, number>((data?.sidebarOrder ?? []).map((id: string, i: number) => [id, i]))
  const ordered = agents.slice().sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER))
  const [denByPack, setDenByPack] = useState(() => new Map<string, SidebarDenLayout>())
  const savedDen = useMemo(() => readSidebarDen(pack), [pack])
  const layout = withPackDens(denByPack.get(pack) ?? savedDen, ordered.map(({id,denId,denName})=>({id,denId,denName})))
  const groups = sidebarWolfGroups(ordered, layout, (wolf) => wolf.id)
  const [wide, setWide] = useState(false)
  const [denName, setDenName] = useState<string | null>(null)
  const denListId = useId()
  const rosterRef = useRef<HTMLDivElement>(null)
  const movedWolf = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!movedWolf.current) return
    const wolf = rosterRef.current?.querySelector<HTMLButtonElement>(
      `[data-rail-wolf="${CSS.escape(movedWolf.current)}"]`,
    )
    const target = wolf?.closest('[inert]')
      ? wolf.closest('.rail-den-group')?.querySelector<HTMLButtonElement>('.rail-den')
      : wolf
    movedWolf.current = null
    target?.focus({ preventScroll: true })
  }, [layout])
  function updateDen(next: SidebarDenLayout) {
    saveSidebarDen(pack, next)
    setDenByPack((current) => new Map(current).set(pack, next))
  }
  function placeWolf(id: string, den: string | null) {
    movedWolf.current = id
    updateDen(moveWolfToDen(layout, id, den))
  }
  const denOf = (id: string) => wolfDen(layout, id)
  const drag = useRef<{ pack: string; id: string } | undefined>(undefined)
  const [drop, setDrop] = useState<{ id: string; after: boolean }>()
  const previousPack = useRef(pack)
  const [arrivingPack, setArrivingPack] = useState('')
  useLayoutEffect(() => {
    if (pack === previousPack.current) return
    setArrivingPack(previousPack.current ? pack : '')
    previousPack.current = pack
    setMenu(null)
    setDenName(null)
    setDrop(undefined)
    drag.current = undefined
  }, [pack])
  function moveAgent(id: string, target: string, after: boolean) {
    if (id === target || denOf(id) !== denOf(target)) return
    const order = ordered.map(a => a.id).filter(member => member !== id)
    const index = order.indexOf(target)
    if (index < 0) return
    order.splice(index + Number(after),0,id)
    reorder(order)
  }
  const councilsReady = data?.pack.id === pack
  const councils = currentPackCouncilSittings(data?.pack.id, pack, data?.councils)
  const groupChats = sidebarGroupChats(data, pack, agents, page === 'Chats' ? thread : undefined)
  const groupChatListId = useId()
  const [collapsedGroupPacks, setCollapsedGroupPacks] = useState(() => new Set<string>())
  const groupsExpanded = !collapsedGroupPacks.has(pack)
  function toggleGroupChats(expanded: boolean) {
    setCollapsedGroupPacks((current) => {
      const next = new Set(current)
      if (expanded) next.delete(pack)
      else next.add(pack)
      return next
    })
  }
  const groupsReady = councilsReady && Array.isArray(data?.groups)
  const canCreateGroup = groupsReady && agents.length >= 2
  const groupChatRequirement = 'At least two eligible agents are needed.'
  const series = sidebarCouncils(councils, page === 'Chats' ? thread : undefined).map(entry=>({
    ...entry,...councilTitle(entry.latest.name,entry.latest.subtitle),
  }))
  const hasArchivedCouncils = councilsReady && !!data?.archivedCouncils?.length
  const hasArchivedGroups = groupsReady && !!data?.archivedGroups?.length
  const councilBadges = councilMonograms(series)
  const subject = agents.find((a) => a.id === menu?.id)
  function openMenu(
    agent: Row | null,
    trigger: HTMLElement,
    x: number,
    y: number,
  ) {
    setMenu({ id: agent?.id, trigger, x, y })
  }
  const agentMenu = (a: Row) => ({
    'aria-haspopup': 'menu' as const,
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault()
      e.stopPropagation()
      openMenu(a, e.currentTarget, e.clientX, e.clientY)
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
      e.preventDefault()
      const rect = e.currentTarget.getBoundingClientRect()
      openMenu(a, e.currentTarget, rect.right, rect.top)
    },
  })
  function choose(action: () => void) {
    setMenu(null)
    action()
  }
  const personalChats = agentChatRoutes(data, pack).personal
  const pinsInSidebar = !!window.wolfpack?.macWindowControls
  const pinnedChats = pinsInSidebar ? pinnedWolfChats(data, pack, wolfPins) : []
  function renderWolf(a: Row) {
    const role = wide ? sidebarRole(a.role) : undefined
    const personal = personalChats.get(a.id)
    const selected = page === 'Chats' && thread === personal
    const opensMenu = agentMenu(a)
    return (
      <button
        {...opensMenu}
        className={'rail-agent ' + (selected ? 'selected' : '')}
        key={a.id}
        aria-label={'Chat with ' + a.name}
        aria-description={role}
        data-rail-wolf={a.id}
        data-file-thread={personal}
        data-file-over={personal && fileTarget === personal ? true : undefined}
        aria-current={selected ? 'true' : undefined}
        data-tip={wide ? undefined : a.name}
        title={wide ? a.name : undefined}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        draggable
        data-drop-edge={drop && drop.id === a.id ? (drop.after ? 'after' : 'before') : undefined}
        onDragStart={e => {
          drag.current = {pack,id:a.id}
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('application/x-wolfpack-agent',a.id)
        }}
        onDragEnd={() => { drag.current = undefined; setDrop(undefined) }}
        onDragOver={e => {
          const source = drag.current
          if (source?.pack !== pack || source.id === a.id || denOf(source.id) !== denOf(a.id)) {
            if (drop && source?.pack === pack) setDrop(undefined)
            return
          }
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          const row = e.currentTarget.getBoundingClientRect()
          const after = e.clientY > row.top + row.height / 2
          if (!drop || drop.id !== a.id || drop.after !== after) setDrop({id:a.id,after})
        }}
        onDrop={e => {
          const source = drag.current
          drag.current = undefined
          setDrop(undefined)
          if (!source || source.pack !== pack) return
          e.preventDefault()
          const row = e.currentTarget.getBoundingClientRect()
          moveAgent(source.id,a.id,e.clientY > row.top + row.height / 2)
        }}
        onKeyDown={(e) => {
          if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault()
            const after = e.key === 'ArrowDown'
            const group = groups.get(denOf(a.id)) ?? []
            const target = group[group.indexOf(a) + (after ? 1 : -1)]
            if (target) moveAgent(a.id,target.id,after)
            return
          }
          opensMenu.onKeyDown(e)
        }}
        onClick={() => {
          if (personal) openWolfChat(personal)
        }}
        onDoubleClick={() => {
          if (selected) jumpToLatest()
        }}
      >
        <Face agent={a} busy={data?.tasks.some((t: Row) => t.owner === a.id && t.state === 'running')} />
        {wide && (
          <span className="rail-agent-label">
            <span className="rail-agent-name">{a.name}</span>
            {role && <span className="rail-agent-role">{role}</span>}
          </span>
        )}
      </button>
    )
  }
  return (
    <aside
      id="chat-sidebar"
      className={wide ? 'rail rail-wide' : 'rail'}
      aria-label="Pack sidebar"
      onContextMenu={(e) => {
        e.preventDefault()
        openMenu(null, e.currentTarget, e.clientX, e.clientY)
      }}
    >
      <div className="traffic-space" aria-hidden="true" />
      {wide && <LeftMenuResize label="Resize chat sidebar" controls="chat-sidebar" size={resize} />}
      <button id="pack-toggle" data-pack={pack} className={'pack-rail-icon' + (packOpen ? ' selected' : '')}
        aria-label="Pack menu" aria-expanded={packOpen} aria-controls={packOpen ? 'workspace-tools' : undefined}
        title={data?.pack.name ?? 'Packs'} onClick={togglePack}>
        <PackIcon name={data?.pack.icon ?? packs.find(p=>p.id===pack)?.icon} size={38}/>
      </button>
      <VersionTag />
      <div className="rail-rule" />
      <div className="rail-members">
        {!!pinnedChats.length && (
          <div className="rail-den-group" role="group" aria-label="Pinned chats">
            <div className="rail-den-list">
              {pinnedChats.map(({ agent, thread: personal }) => (
                <button
                  {...agentMenu(agent)}
                  key={agent.id}
                  type="button"
                  className="rail-agent"
                  aria-label={'Open pinned chat with ' + agent.name}
                  title={agent.name}
                  disabled={!personal}
                  onClick={() => { if (personal) openWolfChat(personal) }}
                >
                  <Face agent={agent} />
                  {wide && <span className="rail-agent-name">{agent.name}</span>}
                </button>
              ))}
            </div>
          </div>
        )}
        {pack && (!groupsReady ? (
          <div className="rail-den-group">
            <div className="rail-den rail-group-loading" role="status">
              <span className="rail-group-loading-label">Loading group chats…</span>
              <span className="rail-group-loading-bars" aria-hidden="true" />
            </div>
          </div>
        ) : groupChats.length > 0 && (
          <div className="rail-den-group">
            <button type="button" className="rail-den rail-group-action rail-group-toggle" aria-label="Group chats" title="Group chats" aria-expanded={groupsExpanded}
              aria-controls={groupChatListId}
              data-active-room={!groupsExpanded && groupChats.some((room) => room.active) ? true : undefined}
              onClick={() => toggleGroupChats(!groupsExpanded)}>
              <UsersRound aria-hidden="true" />
              <span>{wide ? 'Group chats' : 'Groups'}</span>
            </button>
            <div id={groupChatListId} className="rail-den-reveal" inert={!groupsExpanded}>
              <div className="rail-den-clip">
                <div className="rail-den-list">
                  {groupChats.map((room) => (
                    <button type="button" key={room.id} className="rail-group-room"
                      aria-current={room.active ? 'true' : undefined} aria-description={room.names || undefined}
                      title={room.title} onClick={() => nav(room.id)}>
                      <span className="rail-group-faces" aria-hidden="true">
                        {room.appearance?.icon || room.appearance?.color ? <GroupChatIcon appearance={room.appearance} size={20} />
                          : room.members.length ? room.members.slice(0, 2).map((agent) => <Face key={agent.id} agent={agent} />) : <UsersRound />}
                      </span>
                      <span className="rail-agent-name">{room.title}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ))}
        <div
          ref={rosterRef}
          key={data ? pack : 'loading'}
          className={'rail-roster' + (arrivingPack === pack && data ? ' rail-roster-arriving' : '')}
        >
          {data && <>
            {groups.get(null)?.map(renderWolf)}
            {layout.dens.map((den, index) => {
              const listId = `${denListId}-${index}`
              return (
                <div className="rail-den-group" key={den.id}>
                  <button
                    type="button"
                    className="rail-den"
                    title={ordered.find(w=>'pack-'+w.denId===den.id)?.denMission || den.name}
                    aria-expanded={!den.collapsed}
                    aria-controls={listId}
                    onClick={() => updateDen(toggleSidebarDen(layout, den.id))}
                  >
                    <DenIcon size={wide ? 16 : 20} />
                    <span className="rail-agent-name">{den.name}</span>
                  </button>
                  <div id={listId} className="rail-den-reveal" inert={den.collapsed}>
                    <div className="rail-den-clip">
                      <div className="rail-den-list">{groups.get(den.id)?.map(renderWolf)}</div>
                    </div>
                  </div>
                </div>
              )
            })}
            {series.map(({ id, title, fullName, selected, target }) => (
              <button
                key={id}
                type="button"
                className={'rail-agent rail-council' + (selected ? ' selected' : '')}
                aria-label={'Council: ' + title}
                aria-current={selected ? 'true' : undefined}
                title={fullName}
                onClick={() => { if (!selected) nav(target) }}
              >
                <span className="rail-council-badge" aria-hidden="true">{councilBadges.get(id)}</span>
                {wide && <span className="rail-agent-name">{title}</span>}
              </button>
            ))}
          </>}
        </div>
        {pack && (series.length > 0 || hasArchivedCouncils) && (
          <Popover key={'councils-' + pack} label="Councils" className="rail-councils" trigger={<><Landmark aria-hidden="true" /><span>Councils</span></>}>
            <h2>Councils</h2>
            <div className="rail-council-list">
              {series.map(({ id, title, fullName, count, selected, target }) => (
                <button
                  type="button"
                  key={id}
                  aria-label={'Open council ' + title}
                  title={fullName}
                  aria-current={selected ? 'true' : undefined}
                  aria-description={count + (count === 1 ? ' session' : ' sessions')}
                  onClick={() => nav(target)}
                >
                  <span>{title}</span>
                  <small>{count} {count === 1 ? 'session' : 'sessions'}</small>
                </button>
              ))}
              {!series.length && <p>No councils in this Pack yet.</p>}
            </div>
            <button type="button" disabled={!councilsReady || agents.length < 2} onClick={() => modal('Create council')}>
              <Plus /> New council
            </button>
            <button type="button" onClick={() => modal('Seat interviews')}>
              <Mic /> Seat interviews
            </button>
            {(hasArchivedCouncils || hasArchivedGroups) && <button type="button" onClick={openArchive}>
              <Archive /> Archived
            </button>}
          </Popover>
        )}
        {wide && pack && <div className="rail-rule rail-rule-compact" aria-hidden="true" />}
        <Popover label="Create" className="rail-create" trigger={<><Plus aria-hidden="true" />{wide && <span>Create</span>}</>}>
          <button onClick={() => modal('Start a Pack')}>
            <Layers />
            New Pack
          </button>
          <button disabled={!pack} onClick={() => modal('Add agent')}>
            <UserRoundPlus />
            Add agent
          </button>
          {data && <button type="button" onClick={(event) => {
            // Return focus to Create when the dialog closes, not to the hidden menu item.
            event.currentTarget.closest('details')?.querySelector('summary')?.focus()
            setDenName('')
          }}>
            <DenIcon />
            Add Den
          </button>}
          <button
            disabled={!canCreateGroup}
            aria-description={groupsReady && !canCreateGroup ? groupChatRequirement : undefined}
            title={groupsReady && !canCreateGroup ? groupChatRequirement : undefined}
            onClick={() => {
              toggleGroupChats(true)
              modal('Create group')
            }}
          >
            <UsersRound />
            New group chat
          </button>
          <button
            disabled={agents.length < 2}
            onClick={() => modal('Create council')}
          >
            <Landmark />
            Create council
          </button>
        </Popover>
        {!wide && pack && <div className="rail-rule rail-rule-compact" aria-hidden="true" />}
        {pack && <button type="button" className={'rail-tool ' + (page === 'Project library' ? 'selected' : '')}
          aria-label="Project library" aria-current={page === 'Project library' ? 'page' : undefined}
          data-tip={wide ? undefined : 'Project library'} onClick={() => onPage('Project library')}>
          <LibraryBig aria-hidden="true" />{wide && <span>Project library</span>}
        </button>}
        {pack && <button type="button" className={'rail-tool ' + (page === 'Runbooks' ? 'selected' : '')}
          aria-label="Runbooks" aria-current={page === 'Runbooks' ? 'page' : undefined}
          data-tip={wide ? undefined : 'Runbooks'} onClick={() => onPage('Runbooks')}>
          <ScrollText aria-hidden="true" />{wide && <span>Runbooks</span>}
        </button>}
        {pack && <button type="button" className={'rail-tool ' + (page === 'Watering Hole' ? 'selected' : '')}
          aria-label="Watering Hole" aria-current={page === 'Watering Hole' ? 'page' : undefined}
          data-tip={wide ? undefined : 'Watering Hole'} onClick={() => onPage('Watering Hole')}>
          <Droplets aria-hidden="true" />{wide && <span>Watering Hole</span>}
        </button>}
        {hasIssueRemote && <button type="button" className={'rail-tool' + (page === 'Issues' ? ' selected' : '')}
          aria-label="Issues" aria-current={page === 'Issues' ? 'page' : undefined}
          data-tip={wide ? undefined : 'Issues'} onClick={()=>onPage('Issues')}>
          <Ticket aria-hidden="true" />{wide && <span>Issues</span>}
        </button>}
      </div>
      <div className="rail-bottom">
        {pack && (
          <button
            type="button"
            className="rail-tool rail-width-toggle"
            aria-label="Wide sidebar"
            aria-pressed={wide}
            title={wide ? 'Switch to compact sidebar' : 'Switch to wide sidebar'}
            onClick={() => setWide((current) => !current)}
          >
            {wide ? <PanelLeftClose aria-hidden="true" /> : <PanelLeftOpen aria-hidden="true" />}
            {wide && <span>Wide sidebar</span>}
          </button>
        )}
        {menu && (!menu.id || subject) && (
          <ActionMenu
            anchor={menu}
            label={
              subject
                ? menu.colors
                  ? 'Agent color'
                  : menu.patterns
                    ? 'Agent pattern'
                    : menu.moveToDen
                      ? 'Move to Den'
                      : subject.name
                : 'Sidebar actions'
            }
            close={() => setMenu(null)}
          >
            {subject ? (
              menu.colors ? (
                agentColors.map((color) => (
                  <button
                    key={color}
                    role="menuitemradio"
                    aria-checked={coatColor(subject) === color}
                    onClick={() => choose(() => setColor(subject, color))}
                  >
                    <i
                      className="paint-dot"
                      style={{ background: wolfColors[color][0] }}
                    />
                    {color[0].toUpperCase() + color.slice(1)}
                    {coatColor(subject) === color && (
                      <Check className="menu-check" />
                    )}
                  </button>
                ))
              ) : menu.patterns ? (
                agentPatterns.map((pattern) => (
                  <button
                    role="menuitemradio"
                    key={pattern}
                    aria-checked={(subject.pattern ?? 'solid') === pattern}
                    onClick={() => choose(() => setPattern(subject, pattern))}
                  >
                    <img
                      width="22"
                      height="22"
                      alt=""
                      src={wolfStill('scout', coatColor(subject), pattern, subject.glasses)}
                    />
                    {pattern[0].toUpperCase() + pattern.slice(1)}
                  </button>
                ))
              ) : menu.moveToDen ? (
                layout.dens.filter((den) => den.id !== denOf(subject.id)).map((den) => (
                  <button key={den.id} role="menuitem" onClick={() => choose(() => placeWolf(subject.id, den.id))}>
                    <DenIcon size={15} /> {den.name}
                  </button>
                ))
              ) : (
                <>
                  <button
                    role="menuitem"
                    onClick={() => choose(() => inspect(subject))}
                  >
                    <PanelRightOpen /> Agent details
                  </button>
                  {toggleWolfPin && (
                    <button role="menuitem" onClick={() => choose(() => toggleWolfPin(subject.id))}>
                      {wolfPins.includes(subject.id) ? (
                        <><PinOff /> {pinsInSidebar ? 'Unpin from sidebar' : 'Unpin from corner'}</>
                      ) : (
                        <><Pin /> {pinsInSidebar ? 'Pin to sidebar' : 'Pin to corner'}</>
                      )}
                    </button>
                  )}
                  <button
                    role="menuitem"
                    disabled={!layout.dens.some((den) => den.id !== denOf(subject.id))}
                    onClick={() => setMenu({ ...menu, moveToDen: true })}
                  >
                    <DenIcon size={15} /> Move to Den
                  </button>
                  {denOf(subject.id) !== null && (
                    <button role="menuitem" onClick={() => choose(() => placeWolf(subject.id, null))}>
                      <FolderOpen /> Take out of Den
                    </button>
                  )}
                  <button
                    role="menuitem"
                    onClick={() => setMenu({ ...menu, colors: true })}
                  >
                    <Palette /> Change color
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => setMenu({ ...menu, patterns: true })}
                  >
                    <ScanLine /> Change pattern
                  </button>
                  <button
                    role="menuitem"
                    className="danger"
                    onClick={() => choose(() => onRemove(subject))}
                  >
                    <Trash2 /> Delete…
                  </button>
                </>
              )
            ) : (
              <>
                <button
                  role="menuitem"
                  disabled={!pack}
                  onClick={() => choose(() => modal('Add agent'))}
                >
                  <UserRoundPlus /> Add agent
                </button>
                <button
                  role="menuitem"
                  disabled={agents.length < 2}
                  onClick={() => choose(() => modal('Create group'))}
                >
                  <UsersRound /> Create group
                </button>
                <button
                  role="menuitem"
                  disabled={agents.length < 2}
                  onClick={() => choose(() => modal('Create council'))}
                >
                  <Landmark /> Create council
                </button>
                <button
                  role="menuitem"
                  onClick={() => choose(() => modal('Start a Pack'))}
                >
                  <Layers /> New Pack
                </button>
                <button
                  role="menuitem"
                  disabled={!pack}
                  onClick={() => choose(() => onPage('Settings'))}
                >
                  <Settings2 /> Settings
                </button>
              </>
            )}
          </ActionMenu>
        )}
        <button
          className="rail-tool"
          aria-label={wide ? 'Search & commands' : 'Open command palette'}
          title="Search & commands · ⌘K"
          onClick={commands}
        >
          <Search aria-hidden="true" />{wide && <span>Search &amp; commands</span>}
        </button>
        <button
          id="workspace-toggle"
          className={'rail-tool ' + (toolsOpen ? 'selected' : '')}
          aria-label="Workspace tools"
          aria-expanded={toolsOpen}
          aria-controls={toolsOpen ? 'workspace-tools' : undefined}
          title="Workspace tools"
          disabled={!pack}
          onClick={toggleTools}
        >
          <Boxes aria-hidden="true" />{wide && <span>Workspace tools</span>}
        </button>
      </div>
      {denName !== null && (
        <Dialog label="Add Den" close={() => setDenName(null)}>
          <form className="modal" onSubmit={(e) => {
            e.preventDefault()
            if (!denName.trim()) return
            updateDen(addSidebarDen(layout, denName))
            setDenName(null)
          }}>
            <h2>Add Den</h2>
            <p>This organizes your sidebar on this device. To create a shared Den, ask the Pack Alpha in chat.</p>
            <label>
              Den name
              <input autoFocus required value={denName} onChange={(e) => setDenName(e.target.value)} />
            </label>
            <footer>
              <Button type="button" onClick={() => setDenName(null)}>Cancel</Button>
              <Button type="submit" variant="default" disabled={!denName.trim()}>Add Den</Button>
            </footer>
          </form>
        </Dialog>
      )}
    </aside>
  )
}
export function Dialog({
  children,
  label,
  close,
  className = '',
}: React.PropsWithChildren<{
  label: string
  close: () => void
  className?: string
}>) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    const trigger =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    dialog.showModal()
    return () => {
      dialog.close()
      if (trigger?.isConnected) {
        const closedMenu = trigger.closest('details:not([open])')
        const target = closedMenu?.querySelector('summary') ?? trigger
        target.focus({ preventScroll: true })
      }
    }
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={label}
      className={'native-dialog ' + className}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
      onContextMenu={(e) => e.stopPropagation()}
    >
      {children}
    </dialog>
  )
}
