import { Button } from '../Button'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { UpcomingWorkState } from './upcomingWork'
import type { ConversationLinksState } from './useConversationLinks'
import type { ChatRoundsState } from './chatRounds'
import type { ActionsState } from './useActions'
import type { ComposerDraftState } from './useComposerDraft'
import type { TranscriptViewState } from './useTranscriptView'
import type { CouncilRoomState } from './useCouncilRoom'
import type { OverlaysState } from './useOverlays'
import type { ChatTimelineEntriesState } from './chatTimeline'
import type { TranscriptHistoryState } from './useTranscriptHistory'
import type { HistoryWindowState } from './historyWindow'
import type { FoldHandoffsState } from './foldHandoffs'
import type { OperatorLanesState } from './operatorLanes'
import type { ChatEventsState } from './chatEvents'
import type { ChatStatusState } from './chatStatus'
import type { ForwardingState } from './useForwarding'
import type { ChatAppsState } from './useChatApps'
import type { SendMessageState } from './useSendMessage'
import type { DecisionCardsState } from './decisionCards'
import type { CenterGateState } from './useCenterGate'
import type { RelayRecoveryState } from './relayRecovery'
import type { ComposerState } from './useComposer'
import type { FileDraftsState } from './useFileDrafts'
import type { GroupRoomStateState } from './groupRoom'
import type { PointSelectionState } from './usePointSelection'
import type { IssueSourceState } from './useIssueSource'
import { UpNext } from '../Orchestration'
import { IssueQueue } from '../PackOperations'
import { LiveBabysitter } from '../LiveBabysitter'
import { CouncilSide, CouncilStage } from './CouncilStage'
import { Transcript } from './Transcript'
import { ComposerDock } from './ComposerDock'

export function ChatPage({
  shell,
  gate,
  issues,
  overlays,
  view,
  compose,
  navigation,
  links,
  pointing,
  attachments,
  actions,
  sittings,
  room,
  talk,
  work,
  lineup,
  folding,
  lanes,
  pages,
  upcoming,
  agentApps,
  forwarding,
  paging,
  drafting,
  sender,
  progress,
  decisions,
  relays,
  data,
}: {
  shell: ShellState
  gate: CenterGateState
  issues: IssueSourceState
  overlays: OverlaysState
  view: TranscriptViewState
  compose: ComposerDraftState
  navigation: NavigationState
  links: ConversationLinksState
  pointing: PointSelectionState
  attachments: FileDraftsState
  actions: ActionsState
  sittings: CouncilRoomState
  room: GroupRoomStateState
  talk: ChatEventsState
  work: ChatRoundsState
  lineup: ChatTimelineEntriesState
  folding: FoldHandoffsState
  lanes: OperatorLanesState
  pages: HistoryWindowState
  upcoming: UpcomingWorkState
  agentApps: ChatAppsState
  forwarding: ForwardingState
  paging: TranscriptHistoryState
  drafting: ComposerState
  sender: SendMessageState
  progress: ChatStatusState
  decisions: DecisionCardsState
  relays: RelayRecoveryState
  data: NonNullable<ShellState['data']>
}) {
  const { agent, ch } = shell
  const { goWorkspace, M } = navigation
  return (
    <>
      {!agent || !ch ? (
        <section className="empty first-agent">
          <h2>Add your first agent</h2>
          <div className="actions">
            {data?.pack.workspace.homebase && (
              <Button variant="default" onClick={() => goWorkspace('Team')}>
                Open Pack builder
              </Button>
            )}
            <Button variant={data?.pack.workspace.homebase ? 'outline' : 'default'} onClick={() => M('Add agent')}>
              Add agent
            </Button>
          </div>
        </section>
      ) : (
        <ChatRoom
          shell={shell}
          gate={gate}
          issues={issues}
          overlays={overlays}
          view={view}
          compose={compose}
          navigation={navigation}
          links={links}
          pointing={pointing}
          attachments={attachments}
          actions={actions}
          sittings={sittings}
          room={room}
          talk={talk}
          work={work}
          lineup={lineup}
          folding={folding}
          lanes={lanes}
          pages={pages}
          upcoming={upcoming}
          agentApps={agentApps}
          forwarding={forwarding}
          paging={paging}
          drafting={drafting}
          sender={sender}
          progress={progress}
          decisions={decisions}
          relays={relays}
          data={data}
          agent={agent}
          ch={ch}
        />
      )}
    </>
  )
}

export function ChatRoom({
  shell,
  gate,
  issues,
  overlays,
  view,
  compose,
  navigation,
  links,
  pointing,
  attachments,
  actions,
  sittings,
  room,
  talk,
  work,
  lineup,
  folding,
  lanes,
  pages,
  upcoming,
  agentApps,
  forwarding,
  paging,
  drafting,
  sender,
  progress,
  decisions,
  relays,
  data,
  agent,
  ch,
}: {
  shell: ShellState
  gate: CenterGateState
  issues: IssueSourceState
  overlays: OverlaysState
  view: TranscriptViewState
  compose: ComposerDraftState
  navigation: NavigationState
  links: ConversationLinksState
  pointing: PointSelectionState
  attachments: FileDraftsState
  actions: ActionsState
  sittings: CouncilRoomState
  room: GroupRoomStateState
  talk: ChatEventsState
  work: ChatRoundsState
  lineup: ChatTimelineEntriesState
  folding: FoldHandoffsState
  lanes: OperatorLanesState
  pages: HistoryWindowState
  upcoming: UpcomingWorkState
  agentApps: ChatAppsState
  forwarding: ForwardingState
  paging: TranscriptHistoryState
  drafting: ComposerState
  sender: SendMessageState
  progress: ChatStatusState
  decisions: DecisionCardsState
  relays: RelayRecoveryState
  data: NonNullable<ShellState['data']>
  agent: NonNullable<ShellState['agent']>
  ch: NonNullable<ShellState['ch']>
}) {
  const { thread, pack, E, council } = shell
  const { composer, setTranscriptReport } = view
  const { draft, addPreviewToDraft } = compose
  const { openReceipt } = links
  const { act } = actions
  const { councilHasResults, showCouncilResults } = sittings
  const { queueItems, queueBatch } = work
  const { upNext } = upcoming
  return (
    <>
      {upNext && <UpNext next={upNext} open={openReceipt} paused={!!data.pack.paused} />}
      {!!queueItems.length && (
        <IssueQueue
          key={queueBatch}
          items={queueItems}
          act={act}
          agent={agent.name}
          ask={(question) => (draft.endsWith(question) ? composer.current?.focus() : addPreviewToDraft(question))}
        />
      )}
      {!data?.githubActivityVersion && !!data?.chatMergeStatuses?.[thread]?.length && (
        <LiveBabysitter key={'babysitter:' + thread} rows={data.chatMergeStatuses[thread]} pack={pack} onError={E} />
      )}
      <CouncilStage
        shell={shell}
        overlays={overlays}
        view={view}
        actions={actions}
        sittings={sittings}
        lineup={lineup}
      />
      <div className={council ? 'council-stage' : 'chat-stage'}>
        <CouncilSide shell={shell} sittings={sittings} />
        <Transcript
          shell={shell}
          gate={gate}
          overlays={overlays}
          view={view}
          compose={compose}
          navigation={navigation}
          links={links}
          actions={actions}
          sittings={sittings}
          talk={talk}
          work={work}
          lineup={lineup}
          folding={folding}
          lanes={lanes}
          pages={pages}
          agentApps={agentApps}
          forwarding={forwarding}
          paging={paging}
          sender={sender}
          progress={progress}
          decisions={decisions}
          relays={relays}
          agent={agent}
          data={data}
          ch={ch}
        />
      </div>
      {councilHasResults && !showCouncilResults && (
        <div className="actions">
          <Button onClick={() => setTranscriptReport('')}>Show results</Button>
        </div>
      )}
      <ComposerDock
        shell={shell}
        issues={issues}
        view={view}
        compose={compose}
        navigation={navigation}
        pointing={pointing}
        attachments={attachments}
        actions={actions}
        room={room}
        talk={talk}
        lineup={lineup}
        agentApps={agentApps}
        forwarding={forwarding}
        paging={paging}
        drafting={drafting}
        sender={sender}
        progress={progress}
        ch={ch}
        agent={agent}
      />
    </>
  )
}
