import { CouncilAssessments, CouncilStreams } from '../Council'
import type { Row } from '../cards'
import { Face } from '../Chrome'
import { ConversationTask } from '../ConversationTask'
import type { ChatAppsState } from './useChatApps'
import type { ShellState } from './useShell'
import type { CouncilRoomState } from './useCouncilRoom'
import type { OperatorLanesState } from './operatorLanes'
import type { ChatTimelineEntriesState } from './chatTimeline'
import type { ChatStatusState } from './chatStatus'
import type { TranscriptViewState } from './useTranscriptView'
import type { FoldHandoffsState } from './foldHandoffs'
import type { ActionsState } from './useActions'
import type { ChatEventsState } from './chatEvents'
import type { NavigationState } from './useNavigation'

export function TranscriptTail({
  shell,
  view,
  navigation,
  actions,
  sittings,
  talk,
  lineup,
  folding,
  lanes,
  agentApps,
  progress,
}: {
  shell: ShellState
  view: TranscriptViewState
  navigation: NavigationState
  actions: ActionsState
  sittings: CouncilRoomState
  talk: ChatEventsState
  lineup: ChatTimelineEntriesState
  folding: FoldHandoffsState
  lanes: OperatorLanesState
  agentApps: ChatAppsState
  progress: ChatStatusState
}) {
  const { council, agents, data, thread, member, pack } = shell
  const { activityExpansion } = view
  const { goWorkspace, nav } = navigation
  const { act } = actions
  const { councilSession, councilMembers, councilMurmurs, councilTemperatures } = sittings
  const { visibleEvents } = talk
  const { ownerChat } = lineup
  const { tasksById } = folding
  const { dockedWork } = lanes
  const { apps, appView } = agentApps
  const { directWork, directRuntimeReply, pendingReplyProgress } = progress
  return (
    <>
      {apps.current?.placement === 'inline' && appView}
      {council && councilSession?.phase === 'assessing' && (
        <article className="entry entry-council_assessments">
          <CouncilAssessments
            live
            docked
            agents={agents}
            members={councilMembers}
            murmurs={councilMurmurs}
            streams={(data?.councilStreams ?? []).filter((x: Row) => x.thread === thread)}
            temperatures={councilTemperatures}
            assessments={(data?.councilAssessments ?? []).filter((a: Row) => a.session === councilSession.id)}
          />
        </article>
      )}
      {council && councilSession?.phase !== 'assessing' && (
        <CouncilStreams
          agents={agents}
          members={councilMembers}
          streams={(data?.councilStreams ?? []).filter((s: Row) => s.thread === thread)}
        />
      )}
      {dockedWork.map(
        ({ slot, task }) =>
          (!ownerChat || directWork?.slot.id === slot.id) && (
            <article key={slot.id} id={slot.id} className="entry entry-live_message entry-docked">
              <div className="by">
                {member(slot.author) && <Face agent={member(slot.author)} />}
                {member(slot.author)?.name ?? 'Wolfpack'}
              </div>
              <ConversationTask
                key={task.id}
                pack={pack}
                task={task}
                {...activityExpansion(task.id)}
                checkpoint={slot.checkpointText}
                execution={tasksById.get(task.id)}
                act={act}
                paused={!!data?.pack.paused}
                liveReply={ownerChat}
                error={visibleEvents.get(task.errorEvent)?.body.text}
                details={() => goWorkspace('Tasks', task.id)}
                jump={(id) => nav(thread, id)}
              />
            </article>
          ),
      )}
      {directRuntimeReply && (
        <div className="entry entry-docked">
          <ConversationTask
            key={directRuntimeReply.id}
            pack={pack}
            task={directRuntimeReply}
            {...activityExpansion(directRuntimeReply.id)}
            execution={directRuntimeReply}
            act={act}
            liveReply
            details={() => goWorkspace('Tasks', directRuntimeReply.id)}
            jump={(id) => nav(thread, id)}
          />
        </div>
      )}
      {ownerChat && !directWork && pendingReplyProgress}
    </>
  )
}
