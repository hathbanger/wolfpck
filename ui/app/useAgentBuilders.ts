import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BuilderPhase } from '../NewAgent'
import type { ModelSelection } from '../ModelPicker'
import type { ShellState } from './useShell'

export type AgentBuilderSession = {
  packName: string
  homebase: string
  initial: ModelSelection
  portraitIndex: number
  returnTo: { page: string; section: string }
  phase: BuilderPhase
  name: string
}

export const starterModel = { provider: 'ollama', model: 'llama3.2:3b' }

export function lastNewModel(): ModelSelection {
  try {
    const saved = JSON.parse(localStorage.getItem('last-new-agent-model') || 'null')
    if (typeof saved?.provider === 'string' && typeof saved.model === 'string') return saved
  } catch {}
  return starterModel
}

export function useAgentBuilders({ shell }: { shell: ShellState }) {
  const { page, data, pack } = shell
  const [agentBuilders, setAgentBuilders] = useState<Record<string, AgentBuilderSession>>({})
  const builderOrigin = useRef({ pack: '', page: 'Chats', section: '' })
  const builderOnScreen = useRef('')
  useLayoutEffect(() => {
    builderOnScreen.current = page === 'Add agent' && data ? pack : ''
  }, [page, pack, !!data])
  useEffect(() => {
    if (page !== 'Add agent' || !pack || !data || agentBuilders[pack]) return
    const origin = builderOrigin.current
    setAgentBuilders((all) =>
      all[pack]
        ? all
        : {
            ...all,
            [pack]: {
              packName: data.pack.name,
              homebase: data.pack.workspace.homebase,
              initial: data.lastAgentModel ?? lastNewModel(),
              portraitIndex: data.nextPortraitIndex,
              returnTo:
                origin.pack === pack ? { page: origin.page, section: origin.section } : { page: 'Chats', section: '' },
              phase: 'empty',
              name: '',
            },
          },
    )
  }, [page, pack, data, agentBuilders[pack]])
  const builderProgress = useCallback((id: string, phase: BuilderPhase, name: string) => {
    setAgentBuilders((all) => {
      const session = all[id]
      if (!session || (session.phase === phase && session.name === name)) return all
      return { ...all, [id]: { ...session, phase, name } }
    })
  }, [])
  function removeBuilder(id: string) {
    setAgentBuilders((all) => {
      const next = { ...all }
      delete next[id]
      return next
    })
  }
  return { builderOrigin, agentBuilders, builderProgress, removeBuilder, builderOnScreen }
}

export type AgentBuildersState = ReturnType<typeof useAgentBuilders>
