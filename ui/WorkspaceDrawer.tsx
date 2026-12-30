import { useLayoutEffect, useRef } from 'react'
import {
  Boxes,
  Droplets,
  AppWindow,
  CalendarClock,
  KeyRound,
  ListChecks,
  Inbox,
  Notebook,
  PanelLeftClose,
  UsersRound,
  FolderSearch,
  History,
  Network,
  Database,
  SlidersHorizontal,
  MessagesSquare,
  LayoutDashboard,
  Radio,
  ScrollText,
  LibraryBig,
  GitPullRequest,
  Orbit,
} from 'lucide-react'
import type { Row } from './cards'
import { CommandCenterIcon, PackIcon } from './PackIcon'

const destinations = [
  ['Command Center', 'Chief and routine outcomes across Packs', CommandCenterIcon],
  ['Dashboard', 'Pack activity and analytics', LayoutDashboard],
  ['Chats', 'Conversations in this Pack', MessagesSquare],
  ['Mind Room', 'Think with this Pack’s Oracle about where it goes', Orbit],
  ['Network', 'Peers, traffic and receipts', Radio],
  ['Toolkit', 'Tools and integrations', Boxes],
  ['Apps', 'Agent-built apps and chat panels', AppWindow],
  ['Pull requests', 'What needs you, what is being fixed and what is landing', GitPullRequest],
  ['Routines', 'Schedules, watches and triage', CalendarClock],
  ['Task inbox', 'Watch updates routed to active work', Inbox],
  ['Tasks', 'Jobs and progress', ListChecks],
  ['Project library', 'Browse documents or ask the Librarian', LibraryBig],
  ['Watering Hole', 'Talk with guests and other Packs', Droplets],
  ['Runbooks', 'Project procedures and run history', ScrollText],
  ['Knowledge', 'Project guide and shared notes', Notebook],
  ['Secrets', 'Credentials and access', KeyRound],
] as const

type Props = {
  mode: 'pack' | 'tools'
  page: string
  pack: string
  current?: Row
  /** This device can administer the server. Only such a device can open an Oracle. */
  admin: boolean
  select: (page: string, section?: string) => void
  close: () => void
}
export function WorkspaceDrawer({ mode, page, pack, current, admin, select, close }: Props) {
  const drawer = useRef<HTMLElement>(null),
    opener = mode === 'pack' ? 'pack-toggle' : 'workspace-toggle'
  useLayoutEffect(() => {
    const panel = drawer.current!
    panel
      .querySelector<HTMLElement>(
        mode === 'pack'
          ? '.pack-drawer-action, .workspace-link'
          : '[aria-current="page"], .workspace-link',
      )
      ?.focus({ preventScroll: true })
    function escape(e: KeyboardEvent) {
      if (
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        document.querySelector('dialog[open], [role="menu"], .popover[open]')
      )
        return
      e.preventDefault()
      close()
      document.getElementById(opener)?.focus()
    }
    function outside(e: PointerEvent) {
      if (
        matchMedia('(max-width: 980px)').matches &&
        !(e.target as Element).closest(
          '#workspace-tools,#workspace-toggle,#pack-toggle,.packs-column,dialog,[aria-modal=true]',
        )
      )
        close()
    }
    document.addEventListener('keydown', escape)
    document.addEventListener('pointerdown', outside)
    return () => {
      document.removeEventListener('keydown', escape)
      document.removeEventListener('pointerdown', outside)
    }
  }, [close, opener, mode])
  function go(where: string, section?: string) {
    select(where, section)
    if (matchMedia('(max-width: 980px)').matches) {
      close()
      document.getElementById(opener)?.focus()
    }
  }
  const quick = (
    label: string,
    Icon: typeof Boxes,
    onClick: () => void,
    detail?: string,
  ) => (
    <button
      className="pack-drawer-action"
      aria-current={label === page ? 'page' : undefined}
      onClick={onClick}
      title={detail}
    >
      <Icon size={16} />
      <span>{label}</span>
    </button>
  )
  const name = current?.name
  return (
    <nav
      ref={drawer}
      id="workspace-tools"
      className="workspace-drawer"
      aria-label={mode === 'pack' ? 'Pack management' : 'Workspace navigation'}
    >
      <header>
        <h2>{mode === 'pack' ? 'Pack' : 'Workspace'}</h2>
        <button
          aria-label="Close workspace drawer"
          onClick={() => {
            close()
            document.getElementById(opener)?.focus()
          }}
        >
          <PanelLeftClose />
        </button>
      </header>
      {mode === 'pack' && (
        <>
          {pack && <div className="pack-drawer-identity">
            <PackIcon name={current?.icon} size={30} />
            <strong>{name ?? 'Pack'}</strong>
          </div>}
          {name && (
            <>
              <h3 className="pack-drawer-heading">Manage Pack</h3>
              {quick('Pack settings', SlidersHorizontal, () =>
                go('Settings', 'General'),
              )}
              {quick('Agents', UsersRound, () => go('Settings', 'Agents'))}
              <h3 className="pack-drawer-heading">Workspace</h3>
            </>
          )}
        </>
      )}
      {pack &&
        destinations.filter(([name]) => admin || name !== 'Mind Room').map(([name, detail, Icon]) => (
          <button
            key={name}
            className="workspace-link"
            aria-label={name}
            title={detail}
            aria-current={page === name ? 'page' : undefined}
            onClick={() => go(name)}
          >
            <Icon aria-hidden="true" />
            <span>
              <strong>{name}</strong>
            </span>
          </button>
        ))}
      {mode === 'pack' && pack && (
        <>
          <h3 className="pack-drawer-heading">Toolkit shortcuts</h3>
          {quick('Knowledge graph', Network, () => go('Toolkit', 'Graph'))}
          {quick('Sources', FolderSearch, () => go('Toolkit', 'Sources'))}
          {quick('Memory', Database, () => go('Toolkit', 'Memory'))}
          {quick('Tool activity', History, () => go('Toolkit', 'Activity'))}
          {quick('Tool settings', SlidersHorizontal, () =>
            go('Toolkit', 'Settings'),
          )}
        </>
      )}
    </nav>
  )
}
