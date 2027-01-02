import { ReportQuest } from './ChatTools'
import { voice } from '../Council'
import { Face, Popover } from '../Chrome'
import { operatorLaneLabel } from '../operator-lane'
import { Bookmark, PanelRight } from 'lucide-react'
import { shortTime } from '../side-lines'
import { displayTime } from '../display-time'
import { ActivityPhrase, ConversationTask, DeliveryStatus, SentCheck } from '../ConversationTask'
import { IssueBatchCard } from '../PackOperations'
import { LiveMessage } from '../LiveMessage'
import { Button } from '../Button'
import type { ForwardingState } from './useForwarding'
import type { TranscriptHistoryState } from './useTranscriptHistory'
import type { ShellState } from './useShell'
import type { FoldHandoffsState } from './foldHandoffs'
import type { NavigationState } from './useNavigation'
import type { ActionsState } from './useActions'
import type { ChatStatusState } from './chatStatus'
import type { ChatEventsState } from './chatEvents'
import type { TranscriptViewState } from './useTranscriptView'
import type { ChatAppsState } from './useChatApps'
import type { ChatRoundsState } from './chatRounds'
import type { Row } from '../cards'

export function entryFrame({
  personal,
  shell,
  view,
  navigation,
  actions,
  talk,
  work,
  folding,
  agentApps,
  forwarding,
  paging,
  progress,
  content,
  live,
  batchItems,
  appSource,
  retryStopped,
  retryConversation,
  slot,
  e,
  agent,
  received,
  inlineResult,
  liveTask,
  supervisor,
  taskId,
  followUp,
}: {
  personal: boolean
  shell: ShellState
  view: TranscriptViewState
  navigation: NavigationState
  actions: ActionsState
  talk: ChatEventsState
  work: ChatRoundsState
  folding: FoldHandoffsState
  agentApps: ChatAppsState
  forwarding: ForwardingState
  paging: TranscriptHistoryState
  progress: ChatStatusState
  content: React.ReactNode
  live: Row | undefined
  batchItems: Row[]
  appSource: any
  retryStopped: boolean
  retryConversation: boolean
  slot: Row
  e: Row
  agent: NonNullable<ShellState['agent']>
  received: boolean
  inlineResult: Row | undefined
  liveTask: Row | undefined
  supervisor: boolean
  taskId: any
  followUp: Row | undefined
}) {
  const { thread, council, member, data, pack, E } = shell
  const { activityExpansion } = view
  const { goWorkspace, M, nav } = navigation
  const { act } = actions
  const { conversationTurns, visibleEvents } = talk
  const { batchDetails } = work
  const { tasksById } = folding
  const { apps } = agentApps
  const { messageActions } = forwarding
  const { previousTimeline } = paging
  const { pendingReply } = progress

  const completedReply = personal && !!liveTask && !!inlineResult && e.kind === 'text'
  const timestamp = displayTime(e.at)
  const operator = operatorLaneLabel(e)
  const ownerBubble = e.author === 'owner' && !operator && ['text', 'upload'].includes(e.kind)
  if (!content && !live && !batchItems.length && !appSource && !retryStopped && !retryConversation) return null
  return (
    <article
      id={slot.id}
      data-owner-bubble={ownerBubble || undefined}
      title={ownerBubble ? timestamp : undefined}
      data-completed-reply={completedReply || undefined}
      key={personal ? e.id : slot.id}
      {...(e.kind === 'live_message' ? {} : messageActions.props(e))}
      className={
        'entry ' +
        (previousTimeline.current.thread === thread && !previousTimeline.current.ids.has(slot.id) ? 'arriving ' : '') +
        (e.author === 'owner' ? 'mine ' : '') +
        (e.body.sending ? 'sending ' : '') +
        (council && e.kind === 'text' && member(e.author) ? 'council-voice ' : '') +
        'entry-' +
        e.kind
      }
      style={council && member(e.author) ? voice(member(e.author)) : undefined}
    >
      <div className="by">
        {(!live || live.source) && member(e.author) && <Face agent={member(e.author)} />}
        {live && !live.source
          ? live.app
          : e.author === 'owner'
            ? (operator ?? <span className="owner-name">You</span>)
            : (member(e.author)?.name ?? e.body.guest ?? 'Wolfpack')}
        {e.body.routine && (
          <>
            {' · '}
            <button
              className="chat-routine-link"
              title="View in Routines"
              onClick={() =>
                goWorkspace(
                  'Routines',
                  e.body.routineId ??
                    data?.routineChat?.notices[e.task]?.routine ??
                    (e.task ? 'delivery/' + e.task : ''),
                )
              }
            >
              {String(e.body.routine).replace(/^Scheduled reply (\d+(?: of \d+)?)$/, 'Routine · $1')}
            </button>
          </>
        )}{' '}
        {(e.teammate_topic || e.profile_field) && (
          <Popover
            className="remembered"
            label={e.profile_field ? 'Pack profile detail' : 'Remembered instruction'}
            trigger=<Bookmark size={13} />
          >
            <p>
              {e.profile_field
                ? `Saved to ${agent.name}’s Pack profile · ${e.profile_field}`
                : `${agent.name} uses this instruction when a teammate asks about ${e.teammate_topic}.`}
            </p>
            <button onClick={() => act('unshareRelay', { thread, id: e.id })}>
              {e.profile_field ? 'Remove from profile' : 'Forget instruction'}
            </button>
          </Popover>
        )}
        <time title={timestamp}>{personal && timestamp.startsWith('Today at ') ? shortTime(e.at) : timestamp}</time>
        {member(e.author) && forwarding.replyFeedback(e)}
        {received && <SentCheck />}
        {e.author === 'owner' && e.id !== pendingReply?.id && conversationTurns.get(e.id)?.state === 'queued' && (
          <span role="status">Queued</span>
        )}
      </div>
      {inlineResult && <span id={inlineResult.id} aria-hidden="true" />}
      {!liveTask && e.kind === 'text' && e.author !== 'owner' && <DeliveryStatus task={e.body} />}
      {liveTask && (
        <ConversationTask
          key={liveTask.id}
          pack={pack}
          task={liveTask}
          {...activityExpansion(liveTask.id)}
          replyComplete={!!inlineResult}
          compact={completedReply}
          checkpoint={slot.checkpointText}
          onReadHistory={() => {
            if (view.scroll.current && view.scroll.current.scrollHeight > view.scroll.current.clientHeight) {
              view.setTranscriptFollow(false)
              paging.pinHistory()
            }
          }}
          execution={tasksById.get(liveTask.id)}
          act={act}
          paused={!!data?.pack.paused}
          error={visibleEvents.get(liveTask.errorEvent)?.body.text}
          switchModel={
            visibleEvents.get(liveTask.errorEvent)?.body.providerLimit === 'antigravity'
              ? () => M('Conversation binding')
              : undefined
          }
          details={() => goWorkspace('Tasks', liveTask.id)}
          jump={(id) => nav(thread, id)}
        />
      )}
      {!!batchItems.length && (
        <IssueBatchCard
          supervisor={supervisor}
          openBuilders={
            supervisor ? () => apps.open({ app: 'wolfpack.builders', title: 'Builders', placement: 'side' }) : undefined
          }
          items={batchItems}
          events={batchDetails.filter(
            (event) =>
              event.task === taskId ||
              batchItems.some(
                (item) =>
                  item.worker === event.task || item.reviewTask === event.task || item.quietTasks?.includes(event.task),
              ),
          )}
          pack={pack}
          member={agent.id}
          act={act}
          error={E}
          openChat={nav}
          openTask={(id) => goWorkspace('Tasks', id)}
        />
      )}
      {live && !liveTask && !batchItems.length && (
        <LiveMessage message={live} pack={pack} act={act} openChat={nav} fail={E} />
      )}
      {e.body.appContext?.title && (
        <small className="app-event-source">
          <PanelRight size={13} /> {e.body.appContext.title}
        </small>
      )}
      {e.body.appAction && (
        <small className="app-event-source">
          <PanelRight size={13} /> {apps.list?.apps.find((a) => a.id === e.body.app)?.title ?? 'Agent app'}
        </small>
      )}
      {content}
      {personal &&
        shell.connection.role !== 'viewer' &&
        e.author === agent.id &&
        e.kind === 'text' &&
        e.task &&
        e.body.routine &&
        e.body.text &&
        !e.body.forwardedFrom &&
        !e.body.heldReceipt &&
        !e.body.draft &&
        data?.routineChat?.notices[e.task]?.outcome !== 'failed' && (
          <ReportQuest
            key={e.id}
            act={act}
            pack={pack}
            thread={thread}
            event={e.id}
            task={e.task}
            report={e.body.text}
            time={timestamp}
            name={agent.name}
            open={(id) => view.selectInspection('side:' + id)}
          />
        )}
      {personal &&
        shell.connection.role !== 'viewer' &&
        e.kind === 'text' &&
        e.body.routinePageReport?.sourceTask &&
        e.body.routinePageReport.sourcePack && (
          <ReportQuest
            key={e.id}
            copy
            act={act}
            pack={e.body.routinePageReport.sourcePack}
            thread={thread}
            event={e.id}
            task={e.body.routinePageReport.sourceTask}
            report={e.body.text}
            time={timestamp}
            name={agent.name}
            open={(id, sourceThread) => {
              const sourcePack = e.body.routinePageReport.sourcePack
              if (sourcePack === pack) nav(sourceThread, undefined, false)
              else
                navigation.selectPack(sourcePack, undefined, {
                  pack: sourcePack,
                  thread: sourceThread,
                  page: 'Chats',
                  maintenance: false,
                })
              view.selectInspection('side:' + id)
            }}
          />
        )}
      {followUp && (
        <div className="work-status chat-reply-progress task-follow-up">
          <ActivityPhrase activity={followUp.state} />
          {followUp.revision > followUp.appliedRevision && <small>Update saved</small>}
        </div>
      )}
      {e.kind === 'text' && messageActions.reaction(e.id)}
      {retryStopped && (
        <Button onClick={() => act('conversationRetry', { thread, id: e.id })}>Retry stopped reply</Button>
      )}
      {retryConversation && (
        <Button onClick={() => act('conversationRetry', { thread, id: e.body.conversationTurn })}>
          Retry conversation
        </Button>
      )}
    </article>
  )
}
