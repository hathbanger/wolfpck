import { useRef } from 'react'
import { chiefAccessFeedback, commandCenterAccess } from '../command-center-access'
import type { ShellState } from './useShell'

export function useCenterGate({ shell }: { shell: ShellState }) {
  const { currentCenterAccess, recheckConnection, E, pack, page, thread, route } = shell
  const checkingCenter = useRef(false)
  async function checkCenterAccess(chief = false) {
    let access = currentCenterAccess.current
    if (recheckConnection) {
      try {
        access = commandCenterAccess(await recheckConnection(), true)
      } catch {
        access = commandCenterAccess({ state: 'connected' }, true)
      }
    }
    if (!access.home || (chief && !access.chief)) {
      E(access.feedback || chiefAccessFeedback)
      return false
    }
    return true
  }
  async function enterCenter(enter: () => void, chief = false) {
    if (checkingCenter.current) return
    checkingCenter.current = true
    const origin = { pack, page, thread }
    try {
      if (
        (await checkCenterAccess(chief)) &&
        route.current.pack === origin.pack &&
        route.current.page === origin.page &&
        route.current.thread === origin.thread
      ) {
        E('')
        enter()
      }
    } finally {
      checkingCenter.current = false
    }
  }
  return { enterCenter, checkCenterAccess }
}

export type CenterGateState = ReturnType<typeof useCenterGate>
