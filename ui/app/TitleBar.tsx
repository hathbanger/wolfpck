import { ArrowLeft, ChevronDown, Cpu, Folder, LayoutGrid, Landmark, Menu, PanelRight, Wrench } from 'lucide-react'
import { GroupChatIcon } from '../GroupChatIcon'
import { Face } from '../Chrome'
import { Button } from '../Button'
import { ChatFinder } from './ChatFinder'
import { BrowserSession } from '../BrowserSession'
import { sourceName } from '../ModelPicker'
import type { PackPresentationState } from './packPresentation'
import type { ConversationLinksState } from './useConversationLinks'
import type { GroupRoomStateState } from './groupRoom'
import type { ShellState } from './useShell'
import type { CouncilRoomState } from './useCouncilRoom'
import type { TranscriptViewState } from './useTranscriptView'
import type { VisitsState } from './useVisits'
import type { ConversationModelState } from './useConversationModel'
import type { NavigationState } from './useNavigation'

export function TitleBar({
  shell,
  view,
  navigation,
  links,
  sittings,
  room,
  visiting,
  models,
  manageApps,
  presentation,
  phoneMenu,
}: {
  shell: ShellState
  view: TranscriptViewState
  navigation: NavigationState
  links: ConversationLinksState
  sittings: CouncilRoomState
  room: GroupRoomStateState
  visiting: VisitsState
  models: ConversationModelState
  manageApps: () => void
  presentation: PackPresentationState
  phoneMenu: { open: boolean; toggle: () => void }
}) {
  const { agent, page, data, council, inspected, ch, pack, group, thread } = shell
  const { selectInspection } = view
  const { M } = navigation
  const { returnToChief } = links
  const { name, councilPanelOpen, showCouncilPanel } = sittings
  const { groupRoom, groupPanelOpen, groupPanelKey, groupAppearance } = room
  const { closePair } = visiting
  const { bind } = models
  const backup = data?.activeBackups?.[thread]
  const running = backup && backup.until > Date.now() ? backup : undefined
  const { desktopNotifications } = presentation
  return (
    (!desktopNotifications || returnToChief) && (
      <header className="titlebar">
        <button
          type="button"
          className="mobile-nav-trigger"
          aria-label={phoneMenu.open ? 'Close Packs and wolves' : 'Open Packs and wolves'}
          aria-expanded={phoneMenu.open}
          onClick={phoneMenu.toggle}
        >
          <Menu size={18} aria-hidden="true" />
        </button>
        {(groupRoom || agent) && page === 'Chats' && <h1 className="sr-only">{groupRoom?.title ?? name}</h1>}
        {!desktopNotifications && (
          <div className={data?.workshop ? 'pack-title workshop-title' : 'pack-title'}>
            {data?.workshop ? <Wrench size={16} /> : <Folder size={14} />}
            {data?.workshop ? 'Workshop' : (data?.pack.name ?? 'Wolfpack')}
          </div>
        )}
        {(groupRoom || agent) && page === 'Chats' ? (
          <button
            type="button"
            className={groupRoom ? 'identity group-chat-identity' : 'identity'}
            id={groupRoom ? 'group-details-trigger' : council ? 'council-settings-trigger' : undefined}
            aria-label={
              groupRoom
                ? 'Group details for ' + groupRoom.title
                : (council ? 'Council settings for ' : 'Agent details for ') + name
            }
            aria-expanded={groupRoom ? groupPanelOpen : council ? councilPanelOpen : inspected === agent?.id}
            aria-controls={
              (groupRoom ? groupPanelOpen : council ? councilPanelOpen : inspected === agent?.id)
                ? 'right-sidebar'
                : undefined
            }
            onClick={() => {
              if (groupRoom) selectInspection(groupPanelOpen ? '' : groupPanelKey)
              else if (council) {
                if (councilPanelOpen) selectInspection('')
                else showCouncilPanel('Setup')
              } else if (agent) selectInspection(inspected === agent.id ? '' : agent.id)
            }}
          >
            {groupRoom ? (
              <GroupChatIcon appearance={groupAppearance} />
            ) : council ? (
              <span className="council-identity-icon">
                <Landmark size={17} aria-hidden="true" />
              </span>
            ) : (
              <Face agent={agent} />
            )}
            <strong>{groupRoom?.title ?? name}</strong>
            {!groupRoom && agent && !ch?.peer && (
              <span className="identity-role">
                · {ch?.surface === 'slack' ? 'Slack' : council ? 'Council' : agent.description || agent.role}
              </span>
            )}
            <PanelRight size={12} aria-hidden="true" />
          </button>
        ) : !desktopNotifications && pack && page !== 'Settings' && page !== 'Edit Pack' ? (
          <h1 className="page-title">{page}</h1>
        ) : null}
        <div className="header-right">
          {returnToChief && (
            <Button variant="ghost" onClick={returnToChief}>
              <ArrowLeft aria-hidden="true" /> Return to Chief
            </Button>
          )}
          {page === 'Chats' && agent && ch && !ch.peer && !ch.surface && !group && !council && (
            <>
              <button
                className="chat-app-manage"
                type="button"
                aria-label="Manage apps"
                title="Manage apps"
                onClick={manageApps}
              >
                <LayoutGrid size={15} aria-hidden="true" />
                <span>Manage apps</span>
              </button>
              <ChatFinder
                key={'find:' + pack + ':' + thread}
                pack={pack}
                thread={thread}
                agent={agent}
                jump={view.jumpToChatMessage}
              />
            </>
          )}
          {window.wolfpack && page === 'Chats' && ch && !ch.peer && !group && !council && (
            <BrowserSession key={pack + ':' + thread} pack={pack} thread={thread} />
          )}
          {ch?.peer && page === 'Chats' && (
            <Button variant="ghost" aria-label="Close chat" onClick={closePair}>
              <ArrowLeft />
              <span>Close chat</span>
            </Button>
          )}
          {agent && !groupRoom && page === 'Chats' && (
            <button
              className="engine-picker"
              aria-label={
                running ? running.provider + ' · ' + running.model + ' (backup)' : bind.provider + ' · ' + bind.model
              }
              title={
                running
                  ? sourceName(bind.provider) +
                    ' · ' +
                    bind.model +
                    ' is over its plan limit or signed out. Next retry ' +
                    new Date(running.until).toLocaleString() +
                    '. Using ' +
                    sourceName(running.provider) +
                    ' meanwhile.'
                  : 'Choose a model · ' + sourceName(bind.provider)
              }
              onClick={() => M('Conversation binding')}
            >
              <Cpu size={14} />
              <span>{running ? running.model + ' · backup' : bind.model}</span>
              <ChevronDown size={12} />
            </button>
          )}
        </div>
      </header>
    )
  )
}
