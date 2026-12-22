import { useEffect, useState } from 'react'
import { api } from '../cards'
import type { DesktopNavigation } from '../api'
import type { ShellState } from './useShell'
import type { SetupState } from './useFirstRun'
import type { PackDirectoryState } from './usePackDirectory'
import type { NavigationState } from './useNavigation'

export function useBuildArrival({
  shell,
  setup,
  navigation,
  packList,
}: {
  shell: ShellState
  setup: SetupState
  navigation: NavigationState
  packList: PackDirectoryState
}) {
  const { closeTools, setInspected } = shell
  const { setOnboardTarget, onboardTarget } = setup
  const { selectPack } = navigation
  const { directory } = packList
  const [masonSince, setMasonSince] = useState(0)
  async function newPackWithMason() {
    closeTools()
    setInspected('')
    const started = (await api.command('workshopNewPack')) as { pack: string; thread: string; since: number }
    setMasonSince(started.since)
    setOnboardTarget({ pack: started.pack, thread: started.thread })
  }
  useEffect(() => {
    if (!masonSince) return
    let live = true
    const timer = setInterval(() => {
      void (api.command('workshopLatestBuild') as Promise<{ pack: string; thread: string; at: number } | null>).then(
        (build) => {
          if (!live || !build || build.at < masonSince) return
          setMasonSince(0)
          setOnboardTarget({ pack: build.pack, thread: build.thread })
        },
        () => {},
      )
    }, 4000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [masonSince])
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
  return { newPackWithMason }
}

export type BuildArrivalState = ReturnType<typeof useBuildArrival>
