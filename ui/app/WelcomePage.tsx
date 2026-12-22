import { Face } from '../Chrome'
import { FirstRunChecklist } from '../FirstRunChecklist'
import { api } from '../cards'
import { Button } from '../Button'
import { ArrowUpRight } from 'lucide-react'
import { ServerConnection } from '../ServerConnection'
import type { ShellState } from './useShell'
import type { SetupState } from './useFirstRun'
import type { NavigationState } from './useNavigation'
import type { ActionsState } from './useActions'

export function WelcomePage({
  shell,
  setup,
  navigation,
  actions,
}: {
  shell: ShellState
  setup: SetupState
  navigation: NavigationState
  actions: ActionsState
}) {
  const { loading, localSetup, connection, packs } = shell
  const { firstRunHomebase, setFirstRunHomebase } = setup
  const { M } = navigation
  const { openVault } = actions
  return (
    <section className="empty welcome">
      <div className="pack-faces" aria-hidden="true">
        <Face brand />
        <Face agent={{ name: 'Keeper', avatar: 'K' }} />
      </div>
      <h2>{loading ? 'Opening Wolfpack…' : 'Start your first Pack'}</h2>
      <p>
        A space for your project and the agents
        <br />
        you bring into it.
      </p>
      {!loading && localSetup && (
        <FirstRunChecklist
          homebase={firstRunHomebase}
          chooseHomebase={async () => {
            const folder = await api.command('pickHomebase')
            if (folder) setFirstRunHomebase(folder)
          }}
        />
      )}
      <Button variant="default" onClick={() => M('New Pack')}>
        Create Pack <ArrowUpRight />
      </Button>
      {!loading && connection.state !== 'connected' && (
        <Button onClick={() => void openVault('global')}>Open global secrets</Button>
      )}
      {localSetup && packs.length === 0 ? (
        <details className="first-run-server-connection">
          <summary>Connect to another server</summary>
          <ServerConnection />
        </details>
      ) : (
        <ServerConnection />
      )}
    </section>
  )
}
