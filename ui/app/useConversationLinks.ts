import { commandCenterPack } from '../../runtime/command-center-id'
import { api } from '../cards'
import { useEffect, useRef } from 'react'
import type { ReceiptTarget } from '../../runtime/orchestration-receipts'
import type { ProjectChoiceState } from './useProjectChoice'
import type { ShellState } from './useShell'
import type { CenterGateState } from './useCenterGate'
import type { NavigationState } from './useNavigation'
import type { TranscriptViewState } from './useTranscriptView'
import type { OverlaysState } from './useOverlays'

export function useConversationLinks({
  shell,
  gate,
  overlays,
  view,
  project,
  navigation,
}: {
  shell: ShellState
  gate: CenterGateState
  overlays: OverlaysState
  view: TranscriptViewState
  project: ProjectChoiceState
  navigation: NavigationState
}) {
  const {
    pack,
    centerAccess,
    active,
    route,
    T,
    chatNavigation,
    E,
    closeTools,
    setInspected,
    Page,
    page,
    modal,
    thread,
  } = shell
  const { enterCenter, checkCenterAccess } = gate
  const { setPalette, palette, reviewTask } = overlays
  const { setChatJump } = view
  const { chiefReturn, activeProjectChoice, setChiefReturn } = project
  const { selectPack, nav, goWorkspace, openCenterHome } = navigation
  const openCommandCenter = useRef(() => {})
  openCommandCenter.current = () => void enterCenter(openCenterHome)
  const returnToChief =
    chiefReturn?.pack === pack && centerAccess.chief
      ? () => {
          void enterCenter(() => openCenterChat({ pack: commandCenterPack, thread: chiefReturn.thread }), true)
        }
      : undefined
  async function openChiefProject(id: string) {
    const choice = activeProjectChoice.current
    if (!choice || id === commandCenterPack || !(await checkCenterAccess(true))) return
    if (
      activeProjectChoice.current !== choice ||
      active.current !== commandCenterPack ||
      route.current.page !== choice.from ||
      route.current.thread !== choice.thread
    )
      return
    selectPack(id, undefined, { pack: id, page: choice.page, section: choice.section, thread: '', maintenance: false })
    setChiefReturn({ pack: id, thread: choice.thread })
  }
  function openCenterChat(target: { pack: string; thread: string; event?: string }) {
    if (target.pack === pack) {
      nav(target.thread, target.event)
      return
    }
    selectPack(target.pack)
    T(target.thread)
    setChatJump(target.event ? { key: target.pack + ':' + target.thread, event: target.event } : undefined)
  }
  async function openChiefIntakeSource(event: string) {
    const origin = chatNavigation.current
    try {
      const target = await api.command('chiefIntakeSource', { event })
      if (chatNavigation.current === origin) openCenterChat(target)
    } catch (error) {
      if (chatNavigation.current === origin) E((error as Error).message)
    }
  }
  async function openWorkshop(chat = false) {
    closeTools()
    setInspected('')
    const info = await api.command('workshopInfo')
    if (info.id) {
      if (chat) {
        selectPack(info.id)
        T(info.thread)
      } else
        selectPack(info.id, undefined, { pack: info.id, page: 'Dashboard', thread: info.thread, maintenance: false })
    } else Page('Workshop setup')
  }
  useEffect(() => {
    if (!api.onOpenConversation) return
    async function openNotice() {
      const target = await api.command('takeNotificationTarget')
      if (!target) return
      setPalette(false)
      if (target.page === 'Command Center') return openCommandCenter.current()
      selectPack(target.pack)
      T(target.thread)
    }
    const open = () => {
      void openNotice().catch((e) => E(e.message))
    }
    const unsubscribe = api.onOpenConversation(open)
    open()
    return unsubscribe
  }, [])
  useEffect(() => {
    if (!api.onOpenConversation) return
    const visible = page === 'Chats' && !modal && !palette && !reviewTask
    void api.command('visibleChat', visible ? { pack, thread } : { pack }).catch((e) => E(e.message))
  }, [pack, thread, page, modal, palette, reviewTask])
  function openReceipt(target: ReceiptTarget) {
    if (target.kind === 'routine') goWorkspace('Routines', target.id)
    else if (target.kind === 'event' && target.thread) nav(target.thread, target.id || undefined)
    else if (target.kind === 'external')
      void api.command('openEvidenceLink', { url: target.id }).catch((error) => E(error.message))
  }
  return { openWorkshop, returnToChief, openReceipt, openCenterChat, openChiefIntakeSource, openChiefProject }
}

export type ConversationLinksState = ReturnType<typeof useConversationLinks>
