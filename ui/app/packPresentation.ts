import type { Row } from '../cards'
import { groupChatIdentity } from '../sidebar-group-chats'
import { sidebarCouncils } from '../sidebar-councils'
import { councilTitle } from '../../runtime/council-title.ts'
import { browser } from '../api'
import { commandCenterPack } from '../../runtime/command-center-id'
import type { ShellState } from './useShell'
import type { PackSnapshotState } from './usePackSnapshot'
import type { SetupState } from './useFirstRun'

export function packPresentation({
  shell,
  feed,
  setup,
}: {
  shell: ShellState
  feed: PackSnapshotState
  setup: SetupState
}) {
  const { connection, data, agents, pack, page, localSetup, packs, agent } = shell
  const { packFailure } = feed
  const { onboard } = setup
  const archivedRows = {
    canRestore: connection.role !== 'viewer' && connection.role !== 'member',
    groups: (data?.archivedGroups ?? []).map((room: Row) => {
      const identity = groupChatIdentity(room, agents)
      return {
        id: room.id,
        open: room.id,
        title: identity.title === 'Group chat' && room.names ? room.names : identity.title,
        detail: 'Removed ' + new Date(room.archivedAt).toLocaleDateString(),
      }
    }),
    councils: sidebarCouncils(data?.archivedCouncils ?? []).map(({ id, latest, count }) => ({
      id,
      open: latest.id,
      title: councilTitle(latest.name, latest.subtitle).fullName,
      detail: count + (count === 1 ? ' session' : ' sessions'),
    })),
  }
  const openingFailure = !data && packFailure?.pack === pack ? packFailure.message : undefined
  const desktopNotifications = !browser && page === 'Pack notifications' && !!data
  const connecting = localSetup && (!onboard || onboard.stage === 'connect')
  const packColor = data?.pack?.id === pack ? data.pack.colorTheme : packs.find((p) => p.id === pack)?.colorTheme
  const packChat =
    !browser &&
    !connecting &&
    (!onboard || onboard.stage === 'done') &&
    page === 'Chats' &&
    pack !== commandCenterPack &&
    !!data?.pack &&
    data.pack.id === pack &&
    !data.workshop &&
    !!agent
  return { desktopNotifications, openingFailure, archivedRows, connecting, packChat, packColor }
}

export type PackPresentationState = ReturnType<typeof packPresentation>
