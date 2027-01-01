import { commandCenterPack } from '../../runtime/command-center-id'
import { knownChief } from '../command-center-access'
import { isProjectShelf } from '../ChiefProjectPicker'
import { type Row, api } from '../cards'
import type { DesktopNavigation } from '../api'
import { useLayoutEffect } from 'react'
import { captureReadingPosition } from '../transcript-scroll'
import type { ShellState } from './useShell'
import type { ProjectChoiceState } from './useProjectChoice'
import type { AgentBuildersState } from './useAgentBuilders'
import type { TranscriptViewState } from './useTranscriptView'
import type { PackSnapshotState } from './usePackSnapshot'
import type { OverlaysState } from './useOverlays'
import type { ComposerDraftState } from './useComposerDraft'

export function useNavigation({
  shell,
  builders,
  overlays,
  view,
  compose,
  feed,
  project,
}: {
  shell: ShellState
  builders: AgentBuildersState
  overlays: OverlaysState
  view: TranscriptViewState
  compose: ComposerDraftState
  feed: PackSnapshotState
  project: ProjectChoiceState
}) {
  const {
    pack,
    packs,
    currentCenterAccess,
    thread,
    page,
    destination,
    ch,
    group,
    T,
    data,
    previous,
    origin,
    setDestination,
    Page,
    modal,
    E,
    setModal,
    closeTools,
    chatNavigation,
    lastOrdinaryPack,
    active,
    D,
    P,
    setInspected,
    centerAccess,
    drawer,
    inspected,
    route,
    loading,
  } = shell
  const { builderOrigin } = builders
  const { setReviewTask, setPickerPack, setUploads } = overlays
  const { setChatJump, scroll, follow, positions, displayed, composer } = view
  const { F } = compose
  const {
    recoveringMaintenance,
    setMaintenance,
    snapshotError,
    setPackFailure,
    lastRev,
    transcript,
    rawSnapshot,
    histories,
    refresh,
    maintenance,
  } = feed
  const { activeProjectChoice, setProjectChoice, closeProjectChoice, setChiefReturn } = project
  function goWorkspace(next: string, section = '') {
    if (next === 'Command Center') {
      openCenterHome()
      return
    }
    if (pack === commandCenterPack && isProjectShelf(next)) {
      if (!currentCenterAccess.current.chief || !thread) return
      const choice = { page: next, section, thread, from: page }
      activeProjectChoice.current = choice
      setProjectChoice(choice)
      return
    }
    if (next === 'Add agent' && page !== 'Add agent') {
      builderOrigin.current = { pack, page, section: destination.page === page ? destination.section : '' }
    }
    if (next === 'Apps' && (!thread || ch?.peer || group))
      T(data?.threads.find((t: Row) => !t.peer && !t.surface && !data.groups.some((g: Row) => g.id === t.id))?.id ?? '')
    if (next === 'Chats' && ch?.peer) {
      const personal = previous.current.findLast(
        (location) =>
          location.pack === pack && data?.threads.some((t: Row) => t.id === location.thread && !t.peer && !t.surface),
      )
      T(
        personal?.thread ??
          (origin || undefined)?.id ??
          data?.threads.find((t: Row) => !t.peer && !t.surface)?.id ??
          '',
      )
    }
    previous.current = []
    setDestination((d) => ({ page: next, section, key: d.key + 1 }))
    Page(next)
  }
  function M(name: string, section = '') {
    if (name === 'Register executable' || modal === 'Register executable') E('')
    if (name === 'Add agent') {
      if (page === 'Add agent') return
      setModal('')
      closeTools()
      goWorkspace('Add agent', section)
    } else setModal(name)
  }
  function resetPackNavigation(id: string, resume?: DesktopNavigation & { section?: string }) {
    chatNavigation.current++
    setChatJump(undefined)
    closeProjectChoice()
    setChiefReturn(undefined)
    if (resume?.maintenance) {
      recoveringMaintenance.current = true
      setMaintenance(true)
    }
    if (id && id !== commandCenterPack) lastOrdinaryPack.current = id
    snapshotError.current = ''
    previous.current = []
    setModal('')
    setReviewTask('')
    E('')
    setPackFailure(undefined)
    setPickerPack('')
    setDestination({ page: resume?.page ?? '', section: resume?.section ?? '', key: 0 })
    active.current = id
    lastRev.current = undefined
    transcript.current = undefined
    rawSnapshot.current = undefined
    histories.current.delete(id)
    D(null)
    setUploads(null)
    P(id)
    T(resume?.thread ?? '')
    setInspected('')
  }
  function selectPack(id: string, from?: 'switcher' | 'initial', resume?: DesktopNavigation & { section?: string }) {
    if (!from) closeTools()
    resetPackNavigation(id, resume)
    Page(resume?.page ?? (from === 'switcher' ? 'Dashboard' : 'Chats'))
    localStorage.setItem('pack', id)
    void refresh(false, true)
  }
  function openCenterHome() {
    const chief = currentCenterAccess.current.chief && knownChief()
    if (chief) {
      selectPack(chief.pack)
      T(chief.thread)
      return
    }
    closeTools()
    resetPackNavigation('')
    Page('Command Center')
  }
  useLayoutEffect(() => {
    if (pack !== active.current || (pack === commandCenterPack && !centerAccess.chief)) return
    if (!pack && (page !== 'Command Center' || loading || !centerAccess.home)) return
    // Commit before painting. Chromium may lose recent localStorage writes
    // when Desktop is killed without a close event.
    try {
      const restorable = ['Chats', 'Dashboard', 'Pack notifications', 'Command Center', 'Issues'].includes(page)
      const rememberPack =
        pack !== commandCenterPack &&
        restorable &&
        data?.pack.id === pack &&
        (!thread || data.threads.some((candidate: Row) => candidate.id === thread))
      api.maintenanceStorage?.('saveNavigation', {
        pack,
        thread,
        maintenance,
        page: restorable ? page : 'Chats',
        rememberPack,
      })
    } catch (error) {
      E((error as Error).message)
    }
  }, [pack, page, thread, maintenance, loading, centerAccess.home, centerAccess.chief, data?.pack.id])
  function nav(id: string, event?: string, focus = true) {
    const navigation = ++chatNavigation.current
    if (data?.threads.some((t: Row) => t.id === id && t.peer)) {
      if (page !== 'Chats' || id !== thread)
        previous.current.push({ pack, page, thread, drawer, inspected, focus: document.activeElement as HTMLElement })
    } else previous.current = []

    closeTools()
    E('')
    F(false)
    if (scroll.current) {
      const el = scroll.current
      const key = pack + ':' + thread
      if (follow.current) delete positions.current[key]
      else positions.current[key] = { ...captureReadingPosition(el), leftAt: Date.now() }
    }
    setInspected('')
    Page('Chats')
    T(id)
    setChatJump(event ? { key: pack + ':' + id, event } : undefined)
    if (event || !focus) return
    requestAnimationFrame(() => {
      if (
        chatNavigation.current !== navigation ||
        active.current !== pack ||
        route.current.page !== 'Chats' ||
        displayed.current !== id ||
        document.querySelector('dialog[open], #right-sidebar')
      )
        return
      composer.current?.focus({ preventScroll: true })
    })
  }
  function inspect(a: Row) {
    const personal = data?.threads.find(
      (t: Row) => t.owner === a.id && !t.peer && !data.groups.some((g: Row) => g.id === t.id),
    )
    if (personal) {
      nav(personal.id)
      setInspected(a.id)
    }
  }
  function openSettings() {
    if (!pack) {
      const last = lastOrdinaryPack.current || localStorage.getItem('pack')
      const id = (packs.find((p) => p.id === last) ?? packs[0])?.id
      if (id) selectPack(id, undefined, { pack: id, page: 'Settings', thread: '', maintenance: false })
      return
    }
    closeTools()
    setInspected('')
    goWorkspace('Settings')
  }
  return {
    nav,
    selectPack,
    openCenterHome,
    goWorkspace,
    M,
    inspect,
    openSettings: pack || packs.length ? openSettings : undefined,
  }
}

export type NavigationState = ReturnType<typeof useNavigation>
