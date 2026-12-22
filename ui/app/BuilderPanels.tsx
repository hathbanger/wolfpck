import { NewAgent } from '../NewAgent'
import { api } from '../cards'
import { Button } from '../Button'
import type { AgentBuildersState } from './useAgentBuilders'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { PackSnapshotState } from './usePackSnapshot'

export const builderStatus = {
  empty: '',
  draft: 'Profile draft in progress',
  working: 'Designing an agent',
  saving: 'Adding agent to Pack',
  ready: 'Agent profile ready to review',
  error: 'Agent builder needs attention',
}

export function BuilderPanels({
  shell,
  builders,
  feed,
  navigation,
}: {
  shell: ShellState
  builders: AgentBuildersState
  feed: PackSnapshotState
  navigation: NavigationState
}) {
  const { pack, data, page, active, E, packs, setModal, closeTools } = shell
  const { agentBuilders, builderProgress, removeBuilder, builderOnScreen } = builders
  const { refresh } = feed
  const { goWorkspace, nav, selectPack } = navigation
  return (
    <>
      {Object.entries(agentBuilders).map(([id, session]) => {
        const visible = id === pack && !!data && page === 'Add agent'
        const background = () => goWorkspace(session.returnTo.page, session.returnTo.section)
        return (
          <div className="panel" key={id} hidden={!visible}>
            <NewAgent
              pack={id}
              visible={visible}
              onProgress={builderProgress}
              homebase={id === pack ? (data?.pack.workspace.homebase ?? session.homebase) : session.homebase}
              initial={session.initial}
              portraitIndex={session.portraitIndex}
              background={background}
              cancel={() => {
                removeBuilder(id)
                background()
              }}
              create={async (op, args) => {
                const result = await api.command(op, { ...args, pack: id })
                localStorage.setItem('last-new-agent-model', JSON.stringify(args.binding))
                if (active.current === id) {
                  await refresh().catch((error) => {
                    if (active.current === id) E(error.message)
                  })
                  if (active.current === id && builderOnScreen.current === id) nav(result)
                }
                removeBuilder(id)
              }}
            />
          </div>
        )
      })}
      <div className="builder-snackbars" data-chat={page === 'Chats'}>
        {Object.entries(agentBuilders).map(([id, session]) => {
          if (session.phase === 'empty' || (id === pack && page === 'Add agent')) return null
          const packName = packs.find((p) => p.id === id)?.name ?? session.packName
          return (
            <div className="builder-snackbar" key={id}>
              <div role="status">
                <strong>{builderStatus[session.phase]}</strong>
                <small>
                  {packName}
                  {session.name && ` · ${session.name}`}
                </small>
              </div>
              <Button
                aria-label={`Reopen agent builder for ${packName}`}
                onClick={() => {
                  if (id !== pack) selectPack(id)
                  setModal('')
                  closeTools()
                  goWorkspace('Add agent')
                }}
              >
                Reopen
              </Button>
            </div>
          )
        })}
      </div>
    </>
  )
}
