import { ArrowDown } from 'lucide-react'
import { Face } from '../Chrome'
import { ActivityPhrase } from '../ConversationTask'
import { PackResidentPanel } from '../PackOperations'
import type { TranscriptViewState } from './useTranscriptView'
import type { ChatTimelineEntriesState } from './chatTimeline'
import type { TranscriptHistoryState } from './useTranscriptHistory'
import type { ChatStatusState } from './chatStatus'
import type { ShellState } from './useShell'
import type { ActionsState } from './useActions'
import type { ChatEventsState } from './chatEvents'
import type { FileDraftsState } from './useFileDrafts'
import type { NavigationState } from './useNavigation'
import type { ForwardingState } from './useForwarding'

export function ComposerStatus({
  shell,
  view,
  navigation,
  attachments,
  actions,
  talk,
  lineup,
  forwarding,
  paging,
  progress,
  ch,
  agent,
}: {
  shell: ShellState
  view: TranscriptViewState
  navigation: NavigationState
  attachments: FileDraftsState
  actions: ActionsState
  talk: ChatEventsState
  lineup: ChatTimelineEntriesState
  forwarding: ForwardingState
  paging: TranscriptHistoryState
  progress: ChatStatusState
  ch: NonNullable<ShellState['ch']>
  agent: NonNullable<ShellState['agent']>
}) {
  const { data, member, thread } = shell
  const { followingLatest, jumpingToLatest, composer } = view
  const { nav, goWorkspace } = navigation
  const { fileBatch } = attachments
  const { act } = actions
  const { waitingForReceipt } = talk
  const { timeline, ownerChat } = lineup
  const { messageActions } = forwarding
  const { jumpToLatest } = paging
  const { status, directRuntimeReply, directWork, pendingReply, teamWaiting, currentTask, pendingReplyProgress } =
    progress
  return (
    <div className="chat-footer-rows">
      {(!followingLatest || jumpingToLatest) && timeline.length > 0 && ch.surface !== 'slack' && (
        <button
          type="button"
          className="chat-jump-latest"
          aria-label="Jump to latest"
          title="Jump to latest"
          onClick={() => {
            jumpToLatest()
            composer.current?.focus({ preventScroll: true })
          }}
        >
          <ArrowDown size={16} aria-hidden="true" />
        </button>
      )}
      {status &&
        !directRuntimeReply &&
        !(directWork && (status === 'Working' || status === 'Pack paused')) &&
        (!pendingReply || teamWaiting || data?.pack.paused) && (
          <div className="work-status">
            <Face
              agent={member(currentTask?.owner) ?? agent}
              busy={!data?.pack.paused && currentTask?.state === 'running'}
            />
            {status === 'Working' ? <ActivityPhrase activity="running" /> : <span role="status">{status}</span>}
            {teamWaiting && !data?.pack.paused && (
              <button
                className="followup-action"
                onClick={() => act('finishWithReplies', { id: currentTask!.id, thread })}
              >
                Finish with available replies
              </button>
            )}
          </div>
        )}
      {waitingForReceipt && (
        <div className="work-status" role="status">
          {fileBatch ? 'Uploading…' : 'Sending…'}
        </div>
      )}
      {!ownerChat && pendingReplyProgress}
      {data?.resident?.thread === thread && (
        <PackResidentPanel
          state={data.resident}
          paused={!!data.pack.paused}
          act={act}
          openChat={nav}
          openProcedure={(id) => goWorkspace('Knowledge', id)}
        />
      )}
      {messageActions.undo}
    </div>
  )
}
