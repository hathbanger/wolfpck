import { useCallback, useEffect, useRef } from 'react'
import { type Row, api } from '../cards'
import { type DesktopNavigation, browser, serverUnreachableMessage } from '../api'
import { commandCenterPack } from '../../runtime/command-center-id'
import { chiefAccessFeedback } from '../command-center-access'
import { startBackoffPoll } from '../backoff'
import { startVisibleInterval } from '../visible-interval'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { PackSnapshotState } from './usePackSnapshot'

export function usePackDirectory({
  shell,
  feed,
  navigation,
}: {
  shell: ShellState
  feed: PackSnapshotState
  navigation: NavigationState
}) {
  const {
    setPacks,
    active,
    localSetup,
    route,
    Page,
    currentCenterAccess,
    H,
    pack,
    centerAccess,
    packs,
    lastOrdinaryPack,
    P,
    D,
    T,
    E,
    page,
    chatNavigation,
  } = shell
  const { lastRev, transcript, refresh, request, maintenance } = feed
  const { selectPack } = navigation
  const packDirectoryReads = useRef({ started: 0, applied: 0, signature: '' })
  const applyPackDirectory = useCallback((read: number, rows: Row[]) => {
    const directory = packDirectoryReads.current
    if (read < directory.applied) return
    directory.applied = read
    const signature = JSON.stringify(rows)
    if (signature === directory.signature) return
    directory.signature = signature
    setPacks(rows)
  }, [])
  const refreshPackRail = useCallback(async () => {
    const read = ++packDirectoryReads.current.started
    const rail = await api.command('packNotificationCounts', { includeDirectory: true })
    if (Array.isArray(rail.packs)) {
      applyPackDirectory(read, rail.packs)
      return { ...rail.counts, workshop: rail.workshopAttention ?? 0 } as Record<string, number>
    }
    // Older daemons still return just the notification counts.
    return rail as Record<string, number>
  }, [applyPackDirectory])
  const initialDirectory = useRef(true)
  async function directory() {
    const navigated = chatNavigation.current
    const canRestore = () =>
      !active.current &&
      chatNavigation.current === navigated &&
      (initialDirectory.current || route.current.page !== 'Command Center')
    try {
      const read = ++packDirectoryReads.current.started
      const ps = await api.command('packs')
      applyPackDirectory(read, ps)
      if (!canRestore()) return
      const system = await api.command('workshopInfo').catch(() => null)
      if (!canRestore()) return
      const resume: DesktopNavigation | undefined = api.maintenanceStorage?.('readNavigation')
      const lastPack = resume?.pack || localStorage.getItem('pack')
      const firstOpen = initialDirectory.current
      initialDirectory.current = false
      if (
        firstOpen &&
        localSetup &&
        !lastPack &&
        !ps.length &&
        !system?.id &&
        route.current.page === 'Command Center'
      ) {
        Page('Chats')
        return
      }
      if (currentCenterAccess.current.home && (resume?.page ?? route.current.page) === 'Command Center') {
        Page('Command Center')
        return
      }
      if (lastPack === commandCenterPack) {
        if (api.connectionStatus && !browser && !currentCenterAccess.current.chief) {
          // Do not mistake an unverified paired role for a confirmed downgrade.
          const status = await api.connectionStatus?.()
          if (status?.state === 'connected' && (!status.role || status.role === 'admin')) return
          if (status?.state === 'connecting' || status?.state === 'offline') return
        }
        if (currentCenterAccess.current.chief) {
          // A transient read failure must not replace the saved Chief destination.
          const center = await api.command('commandCenter')
          if (
            center?.chief &&
            !active.current &&
            chatNavigation.current === navigated &&
            currentCenterAccess.current.chief
          ) {
            selectPack(center.chief.pack, 'initial', resume?.pack === center.chief.pack ? resume : undefined)
            return
          }
        }
      }
      const initialPack =
        system?.id === lastPack ? system.id : (ps.find((p: Row) => p.id === lastPack)?.id ?? ps[0]?.id ?? system?.id)
      if (initialPack && !active.current && chatNavigation.current === navigated) {
        const allowed =
          resume &&
          resume.pack === initialPack &&
          ['Chats', 'Dashboard', 'Pack notifications', 'Issues'].includes(resume.page)
        selectPack(initialPack, 'initial', allowed ? resume : undefined)
      }
    } finally {
      H(false)
    }
  }
  useEffect(() => {
    if (pack === commandCenterPack && !centerAccess.chief) {
      const fallback = packs.find((p) => p.id === lastOrdinaryPack.current) ?? packs[0]
      if (fallback) selectPack(fallback.id)
      else {
        active.current = ''
        lastRev.current = undefined
        transcript.current = undefined
        P('')
        D(null)
        T('')
        Page('Chats')
        localStorage.removeItem('pack')
        void directory().catch(() => {})
      }
      E(centerAccess.feedback || chiefAccessFeedback)
    } else if (page === 'Command Center' && !centerAccess.home) {
      Page('Chats')
      E(centerAccess.feedback)
    }
  }, [pack, page, centerAccess.home, centerAccess.chief, centerAccess.feedback])
  useEffect(() => {
    let live = true
    let reading = false
    let dirty = false
    const push = !!api.onChanged
    const tick = async () => {
      if (!live || document.hidden) return
      if (reading) {
        if (push) dirty = true
        return
      }
      reading = true
      do {
        dirty = false
        try {
          await (active.current ? refresh(push, true) : directory())
          if (live)
            E((previous) =>
              previous === serverUnreachableMessage || /Runtime (?:unavailable|restarted|disconnected)/.test(previous)
                ? ''
                : previous,
            )
        } catch (error) {
          if (live) E((error as Error).message)
        }
      } while (dirty && live && !document.hidden)
      reading = false
    }
    const unsubscribe = api.onChanged?.((change) => {
      if ('data' in change) return
      if ('resync' in change) {
        // The replacement daemon can reuse a revision number.
        lastRev.current = undefined
        transcript.current = undefined
        request.current++
        void tick()
      } else if (change.pack === active.current && change.rev !== lastRev.current) {
        void tick()
      }
    })
    void tick()
    const stopMaintenance = maintenance ? startBackoffPoll(tick, 1500, 15_000) : undefined
    const stopPolling = maintenance
      ? undefined
      : startVisibleInterval(tick, push ? 10_000 : 1500, { refreshOnWake: true })
    return () => {
      live = false
      unsubscribe?.()
      stopMaintenance?.()
      stopPolling?.()
    }
  }, [maintenance])
  return { directory, refreshPackRail }
}

export type PackDirectoryState = ReturnType<typeof usePackDirectory>
