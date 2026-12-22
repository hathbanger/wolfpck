import type { Row } from '../cards'
import { Button } from '../Button'
import { deploymentDrainMessage } from '../../runtime/deployment-maintenance'
import { commandCenterPack } from '../../runtime/command-center-id'
import { FirstRunChecklist } from '../FirstRunChecklist'
import type { ShellState } from './useShell'
import type { ActionsState } from './useActions'
import type { PackSnapshotState } from './usePackSnapshot'
import type { PackPresentationState } from './packPresentation'
import type { ComposerDraftState } from './useComposerDraft'
import type { SendMessageState } from './useSendMessage'
import type { NavigationState } from './useNavigation'

export function PackNotices({
  shell,
  compose,
  feed,
  navigation,
  actions,
  sender,
  presentation,
}: {
  shell: ShellState
  compose: ComposerDraftState
  feed: PackSnapshotState
  navigation: NavigationState
  actions: ActionsState
  sender: SendMessageState
  presentation: PackPresentationState
}) {
  const { data, thread, err, ch, modal, E, localSetup, page, pack } = shell
  const { draft } = compose
  const { maintenance } = feed
  const { goWorkspace } = navigation
  const { act } = actions
  const { submit } = sender
  const { openingFailure } = presentation
  return (
    <>
      {data?.switches.some((s: Row) => s.thread === thread) && (
        <div className="actions">
          Switch pending after this run <Button onClick={() => act('cancelSwitch', { thread })}>Cancel switch</Button>
        </div>
      )}
      {maintenance && data && (
        <div className="maintenance-notice" role="status">
          Planned server maintenance. This is the last loaded view; it will refresh automatically when the server is
          ready.
        </div>
      )}
      {err && err !== openingFailure && !(maintenance && err === deploymentDrainMessage) && (
        <div className="error" role="alert">
          {err}
          {err.startsWith('This job has used its ') && draft.trim() && ch && !ch.peer && !modal && (
            <button onClick={() => void submit(true)}>Send as a new task</button>
          )}
          <button onClick={() => E('')} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      {localSetup && page === 'Settings' && pack && pack !== commandCenterPack && data && (
        <FirstRunChecklist
          key={pack}
          pack={pack}
          homebase={data.pack.workspace.homebase ?? ''}
          compact={page !== 'Settings'}
          chooseHomebase={() => goWorkspace('Edit Pack')}
        />
      )}
    </>
  )
}
