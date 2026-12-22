import type { Row } from '../cards'
import { relayPermission } from '../../runtime/relay-memory'
import type { ShellState } from './useShell'
import type { ActionsState } from './useActions'

export function relayRecovery({ shell, actions }: { shell: ShellState; actions: ActionsState }) {
  const { agent, group, ch, agents, thread } = shell
  const { act } = actions
  function recoverableMessage(e: Row) {
    if (!agent || group || ch!.peer || e.author !== 'owner' || e.relay_recorded || e.relay_label) return
    const entry = relayPermission(e.body.text, agent.name)
    if (!entry?.namedOnly) return
    const recipient = agents.find((a) => a.name.toLowerCase() === entry.audience?.toLowerCase())
    if (!recipient || recipient.id === agent.id) return
    return (
      <div className="relay-permission">
        <button onClick={() => act('recoverRelay', { thread, id: e.id, audience: recipient.id })}>
          Hold for {recipient.name}
        </button>
      </div>
    )
  }
  return { recoverableMessage }
}

export type RelayRecoveryState = ReturnType<typeof relayRecovery>
