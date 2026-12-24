import { newPackModal } from '../PackSetup'
import { PacksColumn } from '../PacksColumn'
import type { DesktopNavigation } from '../api'
import { commandCenterPack } from '../../runtime/command-center-id'
import { api } from '../cards'
import type { ShellState } from './useShell'
import type { PackDirectoryState } from './usePackDirectory'
import type { MenusState } from './useMenus'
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
}: {
  shell: ShellState
  gate: CenterGateState
  menus: MenusState
  navigation: NavigationState
  links: ConversationLinksState
  packList: PackDirectoryState
}) {
  const { packs, pack, loading, canCreatePack, page, closeTools, setInspected, E, data, Page, lastOrdinaryPack } = shell
  const { enterCenter } = gate
  const { leftMenus } = menus
  const { M, goWorkspace, openCenterHome, selectPack } = navigation
  const { openWorkshop } = links
  const { refreshPackRail } = packList
  function openSettings() {
    if (!pack) {
      const last = lastOrdinaryPack.current || localStorage.getItem('pack')
      const id = (packs.find((p) => p.id === last) ?? packs[0]).id
      selectPack(id, undefined, { pack: id, page: 'Settings', thread: '', maintenance: false })
      return
    }
    closeTools()
    setInspected('')
    goWorkspace('Settings')
  }
  return (
    <PacksColumn
      packs={packs}
      pack={pack}
      loading={loading}
      refresh={refreshPackRail}
      resize={leftMenus.packs}
      create={canCreatePack ? () => M(newPackModal) : undefined}
      commandCenterOpen={page === 'Command Center'}
      openCommandCenter={() => void enterCenter(openCenterHome)}
      settingsOpen={page === 'Settings'}
      workshop={() => void openWorkshop().catch((e) => E(e.message))}
      workshopOpen={!!data?.workshop}
      workshopNews={data?.workshopNews ?? 0}
      openSettings={pack || packs.length ? openSettings : undefined}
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
