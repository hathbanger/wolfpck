import { ChiefForward } from '../ChiefForward'
import { QuickAgent } from '../QuickAgent'
import { commandCenterPack } from '../../runtime/command-center-id'
import type { ForwardingState } from './useForwarding'
import type { ConversationLinksState } from './useConversationLinks'
import type { ProjectChoiceState } from './useProjectChoice'
import type { ShellState } from './useShell'
import type { OverlaysState } from './useOverlays'
import type { PinsState } from './usePins'
import type { WolfChatState } from './useWolfChat'
import type { PointSelectionState } from './usePointSelection'
import type { NavigationState } from './useNavigation'
import type { PackSnapshotState } from './usePackSnapshot'

export function QuickAgents({
  shell,
  pins,
  overlays,
  feed,
  project,
  navigation,
  wolfChat,
  links,
  pointing,
  forwarding,
}: {
  shell: ShellState
  pins: PinsState
  overlays: OverlaysState
  feed: PackSnapshotState
  project: ProjectChoiceState
  navigation: NavigationState
  wolfChat: WolfChatState
  links: ConversationLinksState
  pointing: PointSelectionState
  forwarding: ForwardingState
}) {
  const { thread, data, modal, pack, agents, personalThreads, page, centerAccess } = shell
  const { pinnedWolves } = pins
  const { palette, removing, uploads } = overlays
  const { refresh } = feed
  const { setChiefReturn } = project
  const { nav } = navigation
  const { openWolfChat } = wolfChat
  const { openCenterChat } = links
  const { point, setPointSelection } = pointing
  const { chiefForwardHere, chiefForward, setChiefForward, intakeLink, setIntakeLink } = forwarding
  return (
    <>
      {chiefForwardHere && chiefForward && (
        <ChiefForward
          key={chiefForward.event}
          link={chiefForward}
          close={() => setChiefForward(undefined)}
          openChat={(receipt) => {
            setChiefForward(undefined)
            openCenterChat(receipt)
            setChiefReturn({ pack: receipt.pack, thread })
          }}
        />
      )}
      {data && (
        <>
          {/* Stays mounted behind dialogs, so typed text survives opening one. */}
          <QuickAgent
            key={pack}
            pack={pack}
            agents={agents}
            threads={personalThreads}
            events={data.events}
            pinnedWolves={pinnedWolves}
            openPinnedChat={openWolfChat}
            chat={page === 'Chats'}
            link={intakeLink?.pack === pack ? intakeLink : undefined}
            suspended={!!point || !!modal || !!palette || !!removing || !!uploads}
            discardLink={() => setIntakeLink(undefined)}
            jump={nav}
            sent={() => void refresh()}
            openChief={centerAccess.chief && pack !== commandCenterPack ? openCenterChat : undefined}
          />
          {point && !modal && !palette && !removing && !uploads && (
            <QuickAgent
              key={point.id}
              pack={pack}
              agents={agents}
              threads={personalThreads}
              events={data.events}
              chat={page === 'Chats'}
              point={point}
              discardPoint={() => setPointSelection((current) => (current?.id === point.id ? undefined : current))}
              jump={nav}
              sent={() => void refresh()}
              openChief={centerAccess.chief && pack !== commandCenterPack ? openCenterChat : undefined}
            />
          )}
        </>
      )}
    </>
  )
}
