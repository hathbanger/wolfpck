import { Button } from '../Button'
import { type Row, api } from '../cards'
import { ConversationTaskHistory } from '../ConversationTask'
import { TaskThinking } from '../TaskThinking'
import type { ActionsState } from './useActions'
import type { TaskArchiveState } from './useTaskArchive'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { OverlaysState } from './useOverlays'
import type { ChatEventsState } from './chatEvents'

export function TasksPage({
  shell,
  overlays,
  navigation,
  actions,
  talk,
  archives,
  data,
}: {
  shell: ShellState
  overlays: OverlaysState
  navigation: NavigationState
  actions: ActionsState
  talk: ChatEventsState
  archives: TaskArchiveState
  data: NonNullable<ShellState['data']>
}) {
  const { destination, member, pack } = shell
  const { setReviewTask } = overlays
  const { nav } = navigation
  const { act } = actions
  const { consultations } = talk
  const { taskList, taskReplied, taskRoots } = archives
  return (
    <>
      <Button onClick={() => act('pause', { paused: !data?.pack.paused })}>
        {data?.pack.paused ? 'Resume Pack' : 'Pause Pack'}
      </Button>
      {!taskList.length && <p>No tasks yet.</p>}
      {[...taskList].reverse().map((t) => (
        <section
          className="card"
          id={'task-' + t.id}
          ref={(node) => {
            if (
              node &&
              destination.page === 'Tasks' &&
              destination.section === t.id &&
              node.dataset.opened !== String(destination.key)
            ) {
              node.dataset.opened = String(destination.key)
              node.scrollIntoView({ block: 'center' })
            }
          }}
          key={t.id}
        >
          <span className="eyebrow">
            {member(t.owner)?.name} ·{' '}
            {t.state === 'completed' && taskReplied.has(t.id + '/' + t.owner)
              ? 'Replied'
              : t.state.replaceAll('_', ' ')}{' '}
            ·{' '}
            {(() => {
              const root = taskRoots.get(t.root)
              if (!root) return null
              return (
                root.requests +
                (root.request_limit == null ? '' : '/' + root.request_limit * root.budget_windows) +
                ' model calls or native turns used'
              )
            })()}
          </span>
          <h3 className="task-card-title">{t.display_title ?? t.input}</h3>
          {t.display_title && t.display_title !== t.input && (
            <details className="task-original-brief">
              <summary>Assignment brief</summary>
              <p>{t.input}</p>
            </details>
          )}
          {destination.page === 'Tasks' &&
            destination.section === t.id &&
            data?.conversationWork?.some((task: Row) => task.id === t.id) && (
              <ConversationTaskHistory
                pack={pack}
                task={data.conversationWork.find((task: Row) => task.id === t.id)!}
              />
            )}
          {destination.page === 'Tasks' && destination.section === t.id && (
            <TaskThinking
              task={t.id}
              running={t.state === 'running'}
              act={(op, args) => api.command(op, { pack, ...args })}
            />
          )}
          {t.criteria !== 'Answer the owner’s instruction' && <p>{t.criteria}</p>}
          <Button onClick={() => nav(t.thread)}>Open chat</Button>{' '}
          {t.state === 'completed' && t.owner !== data.workshop?.dexter && taskReplied.has(t.id + '/' + t.owner) && (
            <Button onClick={() => setReviewTask(t.id)}>Review with Dexter</Button>
          )}
          {consultations.some((c) => c.child === t.id && c.answer && !c.continuation) &&
            !taskRoots.get(t.root)?.cancelled && (
              <Button
                onClick={() => {
                  const origin = taskList.find((x) => x.id === t.parent)
                  if (origin)
                    void act('finishConsultation', {
                      id: t.id,
                      thread: origin.thread,
                    })
                }}
              >
                Resume in owner chat
              </Button>
            )}
          {['blocked', 'interrupted'].includes(t.state) && (
            <Button onClick={() => act('retry', { id: t.id })}>Resume task</Button>
          )}{' '}
          {!['completed', 'cancelled'].includes(t.state) && (
            <Button onClick={() => act('cancel', { root: t.root })}>Cancel task</Button>
          )}
        </section>
      ))}
    </>
  )
}
