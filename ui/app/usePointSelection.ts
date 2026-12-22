import { useEffect, useState } from 'react'
import type { PointSelection } from '../QuickAgent'
import { api } from '../cards'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'

export function usePointSelection({ shell, navigation }: { shell: ShellState; navigation: NavigationState }) {
  const { active, T, pack, personalThreads, thread, agents, E } = shell
  const { selectPack } = navigation
  const [pointSelection, setPointSelection] = useState<PointSelection>()
  useEffect(
    () =>
      api.onPointSelection?.((result) => {
        // The picker carries the Pack and personal thread from its launch, not its completion.
        if (active.current !== result.pack) {
          selectPack(result.pack)
          if (result.thread) T(result.thread)
        }
        setPointSelection(result)
      }),
    [],
  )
  const point = pointSelection?.pack === pack ? pointSelection : undefined
  const pick = (action: 'pointChat' | 'selectScreenRegion') =>
    void api
      .command(action, {
        pack,
        thread: personalThreads.some((row) => row.id === thread && agents.some((a) => a.id === row.owner))
          ? thread
          : undefined,
      })
      .catch((error) => E(error.message))
  return { pick, point, setPointSelection }
}

export type PointSelectionState = ReturnType<typeof usePointSelection>
