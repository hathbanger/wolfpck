import { useConnection, useRecheckConnection } from '../ServerConnection'
import { commandCenterAccess } from '../command-center-access'
import { useCallback, useRef, useState } from 'react'
import type { Row } from '../cards'
import type { PackSnapshotView } from '../../runtime/pack-snapshot'
import { browser } from '../api'

export type Location = {
  pack: string
  page: string
  thread: string
  drawer: 'pack' | 'tools' | null
  inspected: string
  focus: HTMLElement | null
}

export function useShell() {
  const connection = useConnection()
  const recheckConnection = useRecheckConnection()
  const centerAccess = commandCenterAccess(connection, !!recheckConnection)
  const currentCenterAccess = useRef(centerAccess)
  currentCenterAccess.current = centerAccess
  const lastOrdinaryPack = useRef('')
  // Paired clients report their device role; the server still authorizes creation.
  // The computer that runs the server connects without a role.
  const canAdminister = !connection.role || connection.role === 'admin'
  const canCreatePack = canAdminister || connection.role === 'operator'
  const [drawer, setDrawer] = useState<'pack' | 'tools' | null>(null)
  const [destination, setDestination] = useState({ page: '', section: '', key: 0 })
  const closeTools = useCallback(() => setDrawer(null), [])
  const [inspected, setInspected] = useState('')
  const [packs, setPacks] = useState<Row[]>([])
  const [pack, P] = useState('')
  const [data, D] = useState<PackSnapshotView | null>(null)
  const [thread, T] = useState('')
  const [page, Page] = useState(() => (centerAccess.home ? 'Command Center' : 'Chats'))
  const [modal, setModal] = useState('')
  const [err, E] = useState('')
  const previous = useRef<Location[]>([])
  const active = useRef('')
  const [loading, H] = useState(true)
  const localSetup = !browser && (connection.state === 'embedded' || connection.state === 'managed')
  const chatNavigation = useRef(0)
  const route = useRef({ pack, page, thread })
  route.current = { pack, page, thread }
  const personalThreads: Row[] =
    data?.threads.filter((h: Row) => !h.peer && !h.surface && !data.groups.some((g: Row) => g.id === h.id)) ?? []
  const ch = data?.threads.find((t: Row) => t.id === thread)
  const agents: Row[] = data?.agents ?? []
  const member = (id: string) => agents.find((a) => a.id === id)
  const agent = ch && member(ch.owner)
  const other = ch && member(ch.peer!)
  const group = data?.groups.find((g: Row) => g.id === thread)
  const council = (data?.councils ?? []).find((c: Row) => c.id === thread)
  const details = page === 'Chats' && member(inspected)
  const sidePanel = page === 'Chats' && inspected.startsWith('side:')
  const openSide = (id = '') => {
    closeTools()
    setInspected('side:' + id)
  }
  const origin =
    ch?.peer &&
    data?.threads.find(
      (x: Row) => x.owner === ch.peer && !x.peer && !x.surface && !data.groups.some((g: Row) => g.id === x.id),
    )
  return {
    currentCenterAccess,
    recheckConnection,
    E,
    pack,
    page,
    thread,
    route,
    data,
    chatNavigation,
    closeTools,
    setInspected,
    active,
    D,
    T,
    localSetup,
    destination,
    ch,
    group,
    previous,
    origin,
    setDestination,
    Page,
    modal,
    setModal,
    lastOrdinaryPack,
    P,
    centerAccess,
    drawer,
    inspected,
    personalThreads,
    agents,
    setPacks,
    H,
    packs,
    council,
    other,
    agent,
    member,
    details,
    sidePanel,
    openSide,
    loading,
    setDrawer,
    connection,
    canCreatePack,
    canAdminister,
    err,
  }
}

export type ShellState = ReturnType<typeof useShell>
