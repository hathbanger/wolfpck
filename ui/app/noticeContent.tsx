import { canRetryAccountError, legacyAccountError } from '../../runtime/account-errors'
import { displayTime } from '../display-time'
import { allowanceNotice } from '../chat-notices'
import { Button } from '../Button'
import type { ShellState } from './useShell'
import type { ChatEventsState } from './chatEvents'
import type { ChatStatusState } from './chatStatus'
import type { NavigationState } from './useNavigation'
import type { ActionsState } from './useActions'
import type { Row } from '../cards'

export function noticeContent({
  shell,
  navigation,
  actions,
  talk,
  progress,
  e,
}: {
  shell: ShellState
  navigation: NavigationState
  actions: ActionsState
  talk: ChatEventsState
  progress: ChatStatusState
  e: Row
}) {
  const { member, E, agent, thread } = shell
  const { goWorkspace, inspect, M } = navigation
  const { act } = actions
  const { tasks } = talk
  const { latestBlockedError, currentTask } = progress

  const allowance = allowanceNotice(e, tasks, talk.events, !!shell.group)
  const text =
    allowance?.text ??
    (e.body.text === legacyAccountError
      ? 'Codex stopped before returning a complete reply.'
      : (e.body.text ??
        (e.kind === 'switch'
          ? 'Conversation binding changed to ' + e.body.to.provider + ' / ' + e.body.to.model
          : e.kind === 'decision'
            ? 'Design decision saved'
            : '')))
  const repairAgent = e.body.repairAgent && member(e.body.repairAgent)
  const continueTask = allowance?.attempt !== undefined
  const recoverTask = latestBlockedError?.id === e.id
  if (
    !String(text).trim() &&
    !e.watch_action &&
    !repairAgent &&
    !e.body.repairWorkspace &&
    !continueTask &&
    !recoverTask
  )
    return null
  return (
    <p className={'message ' + (e.kind === 'error' ? 'failure' : '')}>
      {e.watch_action && (
        <span className="watch-task-error">
          <strong>{e.watch_action}</strong>
          <time>{displayTime(e.at)}</time>
          <button onClick={() => goWorkspace('Tasks', e.task)}>View task</button>
        </span>
      )}
      {repairAgent && <Button onClick={() => inspect(repairAgent)}>Agent details</Button>}
      {e.body.repairWorkspace && (
        <Button
          onClick={() => {
            E('')
            goWorkspace('Edit Pack')
          }}
        >
          Repair Pack
        </Button>
      )}
      {text}
      {typeof e.body.detail === 'string' && (
        <details>
          <summary>Details</summary>
          {e.body.detail}
        </details>
      )}
      {typeof e.body.side === 'string' && (
        <button type="button" className="side-record-link" onClick={() => shell.openSide(e.body.side)}>
          Open record
        </button>
      )}
      {continueTask && (
        <Button onClick={() => act('retry', { id: e.task, thread, attempt: allowance.attempt })}>
          {allowance.automatic ? 'Continue now' : 'Continue task'}
        </Button>
      )}
      {recoverTask && (
        <span className="chat-next-actions" role="group" aria-label="Task recovery">
          {e.body.providerLimit === 'antigravity' && agent && (
            <Button onClick={() => M('Conversation binding')}>Switch work model</Button>
          )}
          {(!allowance || (e.body.toolBudgetLimit && !continueTask)) && (
            <Button onClick={() => act('retry', { id: e.task, thread, attempt: currentTask?.epoch })}>
              {canRetryAccountError(e.body.text) ? 'Retry this message' : 'Retry task'}
            </Button>
          )}
          <Button onClick={() => goWorkspace('Tasks', e.task)}>View task</Button>
        </span>
      )}
    </p>
  )
}
