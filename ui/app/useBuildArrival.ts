import { useEffect } from 'react'
import type { DesktopNavigation } from '../api'
import type { SetupState } from './useFirstRun'
import type { PackDirectoryState } from './usePackDirectory'
import type { NavigationState } from './useNavigation'

export function useBuildArrival({
  setup,
  navigation,
  packList,
}: {
  setup: SetupState
  navigation: NavigationState
  packList: PackDirectoryState
}) {
  const { setOnboardTarget, onboardTarget } = setup
  const { selectPack } = navigation
  const { directory } = packList
  useEffect(() => {
    if (!onboardTarget) return
    setOnboardTarget(undefined)
    void directory().then(() =>
      selectPack(onboardTarget.pack, undefined, {
        page: 'Chats',
        thread: onboardTarget.thread ?? '',
      } as DesktopNavigation),
    )
  }, [onboardTarget])
}
