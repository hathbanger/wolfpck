import { groupChatIdentity } from '../sidebar-group-chats'
import type { Row } from '../cards'
import type { ShellState } from './useShell'

export function groupRoomState({ shell }: { shell: ShellState }) {
  const { page, group, council, agents, data, thread, pack, inspected } = shell
  const groupRoom = page === 'Chats' && group && !council ? groupChatIdentity(group, agents) : null
  const groupSetting: Row | undefined = groupRoom
    ? data?.groupSettings?.find((setting: Row) => setting.thread === thread)
    : undefined
  const groupAppearance = groupRoom ? data?.groupAppearance?.[thread] : undefined
  const groupPanelKey = 'group:' + pack + ':' + thread
  const groupPanelOpen = !!groupRoom && inspected === groupPanelKey
  return { groupRoom, groupPanelOpen, groupPanelKey, groupAppearance, groupSetting }
}

export type GroupRoomStateState = ReturnType<typeof groupRoomState>
