import { Dialog, Face } from '../Chrome'
import { Card } from '../cards'
import { Button } from '../Button'
import { ModelPicker } from '../ModelPicker'
import { CreateGroup } from '../CreateGroup'
import { CreateCouncil } from '../Council'
import { SeatInterviews } from '../SeatInterviews'
import type { ShellState } from './useShell'
import type { ChatAppsState } from './useChatApps'
import type { OverlaysState } from './useOverlays'
import type { ActionsState } from './useActions'
import type { ConversationModelState } from './useConversationModel'
import type { NavigationState } from './useNavigation'

export function WorkspaceDialogs({
  shell,
  overlays,
  navigation,
  actions,
  agentApps,
  models,
}: {
  shell: ShellState
  overlays: OverlaysState
  navigation: NavigationState
  actions: ActionsState
  agentApps: ChatAppsState
  models: ConversationModelState
}) {
  const { data, pack, agent, E, err, modal, thread, agents, connection } = shell
  const { setDecisionId } = overlays
  const { M, nav } = navigation
  const { act } = actions
  const { decision } = agentApps
  const { bind, intent, applyModel, connectModel } = models
  return (
    <>
      {data && decision && (
        <Dialog label="Babysitting decision" close={() => setDecisionId('')}>
          <div className="modal">
            <Card
              key={decision.id}
              card={decision}
              pack={pack}
              packName={data.pack.name}
              agent={agent?.name ?? ''}
              act={async (op, args) => {
                const result = await act(op, args)
                if (result) setDecisionId('')
                return result
              }}
              fail={E}
            />
            {err && <p role="alert">{err}</p>}
            <Button onClick={() => setDecisionId('')}>Close</Button>
          </div>
        </Dialog>
      )}
      {modal === 'Conversation binding' && agent && (
        <ModelPicker
          key={thread}
          pack={pack}
          active={bind}
          initial={intent}
          agent={agent}
          grants={data?.grants ?? []}
          close={() => M('')}
          apply={applyModel}
          connect={connectModel}
        />
      )}
      <RemoveMemberDialog shell={shell} overlays={overlays} actions={actions} />
      {modal === 'Create group' && (
        <CreateGroup
          agents={agents}
          close={() => M('')}
          error={err}
          create={async (members) => {
            const result = await act('group', { members })
            if (result) {
              M('')
              nav(result)
            }
          }}
        />
      )}
      {modal === 'Create council' && (
        <CreateCouncil
          agents={agents}
          close={() => M('')}
          error={err}
          create={async (council) => {
            const result = await act('council', council)
            if (result) {
              M('')
              nav(result)
            }
          }}
        />
      )}
      {modal === 'Seat interviews' && <SeatInterviews close={() => M('')} canCreate={connection.role !== 'viewer'} />}
    </>
  )
}

export function RemoveMemberDialog({
  shell,
  overlays,
  actions,
}: {
  shell: ShellState
  overlays: OverlaysState
  actions: ActionsState
}) {
  const { pack, err } = shell
  const { removing, confirmingRemoval, setRemoving, setConfirmingRemoval } = overlays
  const { act } = actions
  return (
    removing &&
    removing.pack === pack && (
      <Dialog
        label={'Delete ' + removing.name + '?'}
        close={() => {
          if (!confirmingRemoval) setRemoving(null)
        }}
      >
        <div className="modal delete-member">
          <Face agent={removing} />
          <h2>Delete {removing.name}?</h2>
          <p>
            This removes {removing.name} from the roster, hides their chats and stops work in those conversations.
            Wolfpack keeps their history and files. You can restore them in Settings.
          </p>
          {err && <p className="failure">{err}</p>}
          <div className="actions">
            <Button autoFocus disabled={confirmingRemoval} onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button
              className="delete-action"
              disabled={confirmingRemoval}
              onClick={async () => {
                setConfirmingRemoval(true)
                if (await act('removeMember', { id: removing.id })) setRemoving(null)
                setConfirmingRemoval(false)
              }}
            >
              Delete {removing.name}
            </Button>
          </div>
        </div>
      </Dialog>
    )
  )
}
