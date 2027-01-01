import { useEffect, useLayoutEffect, useState } from 'react'
import { visitDirection, visitHistory } from '../visit-history'
import type { Row } from '../cards'
import { commandCenterPack } from '../../runtime/command-center-id'
import type { Location, ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { CenterGateState } from './useCenterGate'
import type { TranscriptViewState } from './useTranscriptView'
import type { ChatAppsState } from './useChatApps'

export type Visit = Pick<Location, 'pack' | 'page' | 'thread'> & { section: string; parents: Location[] }

export function useVisits({
  shell,
  gate,
  view,
  navigation,
  agentApps,
}: {
  shell: ShellState
  gate: CenterGateState
  view: TranscriptViewState
  navigation: NavigationState
  agentApps: ChatAppsState
}) {
  const {
    destination,
    page,
    data,
    pack,
    ch,
    thread,
    previous,
    closeTools,
    setInspected,
    T,
    Page,
    setDestination,
    origin,
    setDrawer,
    drawer,
    details,
    centerAccess,
  } = shell
  const { enterCenter } = gate
  const { composer } = view
  const { selectPack, openCenterHome, nav, goWorkspace } = navigation
  const { apps } = agentApps
  const [visits] = useState(() =>
    visitHistory<Visit>(
      (a, b) =>
        a.pack === b.pack &&
        a.page === b.page &&
        a.section === b.section &&
        ((a.page !== 'Chats' && a.page !== 'Apps') || a.thread === b.thread),
    ),
  )
  const section = destination.page === page ? destination.section : ''
  const ready = !!data
  useLayoutEffect(() => {
    // With a Chief, this page only hands over to that chat, so going back must not stop at it.
    if ((page === 'Command Center' && !centerAccess.chief) || (pack && ready && (page !== 'Chats' || ch)))
      visits.visit({ pack, page, thread, section, parents: previous.current.slice() })
  }, [visits, pack, ready, page, thread, section, !!ch])
  useEffect(() => {
    function travel(event: KeyboardEvent) {
      const direction = visitDirection(event)
      if (
        !direction ||
        (!data && page !== 'Command Center') ||
        document.querySelector('dialog[open], [aria-modal="true"], [role="menu"], .popover[open]')
      )
        return
      event.preventDefault()
      const target = visits.move(
        direction,
        (entry) =>
          entry.pack !== pack || entry.page !== 'Chats' || !!data?.threads.some((t: Row) => t.id === entry.thread),
      )
      if (!target) return
      const restore = () => {
        if (target.page === 'Command Center') {
          openCenterHome()
          return
        }
        if (target.pack !== pack) selectPack(target.pack)
        if (target.page === 'Chats') nav(target.thread)
        else {
          closeTools()
          setInspected('')
          T(target.thread)
          Page(target.page)
        }
        previous.current = target.parents.slice()
        setDestination((d) => ({ page: target.page, section: target.section, key: d.key + 1 }))
      }
      if (target.page === 'Command Center' || target.pack === commandCenterPack)
        void enterCenter(restore, target.pack === commandCenterPack)
      else restore()
    }
    window.addEventListener('keydown', travel)
    return () => window.removeEventListener('keydown', travel)
  })
  function closePair() {
    const back = previous.current.pop()
    if (!back || back.pack !== pack) {
      if (origin) nav(origin.id)
      else goWorkspace('Dashboard')
      return
    }
    T(back.thread)
    Page(back.page)
    setDrawer(back.drawer)
    setInspected(back.inspected)
    requestAnimationFrame(() => {
      const target = back.focus?.isConnected ? back.focus : back.page === 'Chats' ? composer.current : null
      target?.focus({ preventScroll: true })
    })
  }
  useEffect(() => {
    if (page !== 'Chats' || !ch?.peer) return
    const escape = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        drawer ||
        details ||
        apps.current ||
        document.querySelector('dialog[open], [role="menu"], .popover[open]')
      )
        return
      e.preventDefault()
      closePair()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  })
  const workspacePage = page === 'Chats' && ch?.peer ? previous.current.findLast((l) => l.page !== 'Chats')?.page : page
  return { workspacePage, closePair }
}

export type VisitsState = ReturnType<typeof useVisits>
