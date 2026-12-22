import { PacksColumn } from '../PacksColumn'
import type { DesktopNavigation } from '../api'
import { commandCenterPack } from '../../runtime/command-center-id'
import { api } from '../cards'
import type { ShellState } from './useShell'
import type { PackDirectoryState } from './usePackDirectory'
import type { MenusState } from './useMenus'
import type { BuildArrivalState } from './useBuildArrival'
import type { NavigationState } from './useNavigation'
import type { CenterGateState } from './useCenterGate'
import type { ConversationLinksState } from './useConversationLinks'

export function PackSwitcher({
  shell,
  gate,
  menus,
  navigation,
  links,
  packList,
  arrival,
}: {
  shell: ShellState
  gate: CenterGateState
  menus: MenusState
  navigation: NavigationState
  links: ConversationLinksState
  packList: PackDirectoryState
  arrival: BuildArrivalState
}) {
  const { packs, pack, loading, canCreatePack, page, closeTools, setInspected, E, data, Page } = shell
  const { enterCenter } = gate
  const { leftMenus } = menus
  const { M, goWorkspace, selectPack } = navigation
  const { openWorkshop } = links
  const { refreshPackRail } = packList
  const { newPackWithMason } = arrival
  return (
    <PacksColumn
      packs={packs}
      pack={pack}
      loading={loading}
      refresh={refreshPackRail}
      resize={leftMenus.packs}
      create={canCreatePack ? () => void newPackWithMason().catch(() => M('New Pack')) : undefined}
      commandCenterOpen={page === 'Command Center'}
      openCommandCenter={() =>
        void enterCenter(() => {
          closeTools()
          setInspected('')
          goWorkspace('Command Center')
        })
      }
      settingsOpen={page === 'Settings'}
      workshop={() => void openWorkshop().catch((e) => E(e.message))}
      workshopOpen={!!data?.workshop}
      workshopNews={data?.workshopNews ?? 0}
      openSettings={() => {
        closeTools()
        setInspected('')
        goWorkspace('Settings')
      }}
      select={(id, notifications) => {
        if (id !== pack) {
          let resume: DesktopNavigation | undefined
          if (!notifications && id !== commandCenterPack) {
            try {
              resume = api.maintenanceStorage?.('readPackNavigation', { pack: id })
            } catch (error) {
              E((error as Error).message)
            }
          }
          selectPack(id, 'switcher', resume)
        }
        if (notifications) {
          closeTools()
          setInspected('')
          Page('Pack notifications')
        }
      }}
    />
  )
}
