import { Rail } from '../Chrome'
import type { MenusState } from './useMenus'
import type { FileDraftsState } from './useFileDrafts'
import type { IssueSourceState } from './useIssueSource'
import type { ActionsState } from './useActions'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { TranscriptHistoryState } from './useTranscriptHistory'
import type { CommandShortcutState } from './useCommandShortcut'
import type { OverlaysState } from './useOverlays'
import type { WolfChatState } from './useWolfChat'
import type { PinsState } from './usePins'

export function PackRail({
  shell,
  pins,
  issues,
  overlays,
  menus,
  navigation,
  wolfChat,
  attachments,
  commands,
  actions,
  paging,
}: {
  shell: ShellState
  pins: PinsState
  issues: IssueSourceState
  overlays: OverlaysState
  menus: MenusState
  navigation: NavigationState
  wolfChat: WolfChatState
  attachments: FileDraftsState
  commands: CommandShortcutState
  actions: ActionsState
  paging: TranscriptHistoryState
}) {
  const { drawer, setInspected, setDrawer, E, pack, packs, agents, data, thread, page, closeTools } = shell
  const { wolfPins, canPinWolves, togglePin } = pins
  const { issueSource } = issues
  const { setRemoving } = overlays
  const { leftMenus } = menus
  const { inspect, goWorkspace, M, nav } = navigation
  const { openWolfChat } = wolfChat
  const { fileTarget } = attachments
  const { showCommands } = commands
  const { act } = actions
  const { jumpToLatest } = paging
  return (
    <Rail
      resize={leftMenus.chat}
      fileTarget={fileTarget}
      hasIssueRemote={!!issueSource.remote}
      reorder={(order) => void act('agentOrder', { order })}
      toolsOpen={drawer === 'tools'}
      toggleTools={() => {
        setInspected('')
        setDrawer((open) => (open === 'tools' ? null : 'tools'))
      }}
      inspect={inspect}
      jumpToLatest={jumpToLatest}
      commands={showCommands}
      setPattern={(a, pattern) => void act('agentPattern', { id: a.id, pattern })}
      setColor={(a, color) => void act('agentColor', { id: a.id, color })}
      onRemove={(a) => {
        E('')
        setRemoving({ ...a, pack })
      }}
      packs={packs}
      pack={pack}
      agents={agents}
      data={data}
      thread={thread}
      page={page}
      onPage={(page) => {
        closeTools()
        setInspected('')
        goWorkspace(page)
      }}
      openArchive={() => {
        closeTools()
        setInspected('')
        goWorkspace('Settings', 'Archived')
      }}
      packOpen={drawer === 'pack'}
      togglePack={() => {
        setInspected('')
        if (drawer === 'pack' && page === 'Dashboard') {
          closeTools()
          return
        }
        if (pack) goWorkspace('Dashboard')
        setDrawer('pack')
      }}
      modal={M}
      nav={nav}
      openWolfChat={openWolfChat}
      wolfPins={wolfPins}
      toggleWolfPin={canPinWolves ? togglePin : undefined}
    />
  )
}
