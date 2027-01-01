import './chat-reading.css'
import { atTranscriptEnd, followsAfterScroll } from '../transcript-scroll'
import { CouncilWelcome } from '../CouncilDetails'
import { AgentProfilePreview } from '../AgentProfilePreview'
import { WateringActivity } from '../WateringActivity'
import type { Row } from '../cards'
import { ArrowUpRight } from 'lucide-react'
import { Button } from '../Button'
import type { ShellState } from './useShell'
import type { TranscriptViewState } from './useTranscriptView'
import type { TranscriptHistoryState } from './useTranscriptHistory'
import type { ChatTimelineEntriesState } from './chatTimeline'
import type { CouncilRoomState } from './useCouncilRoom'
import type { HistoryWindowState } from './historyWindow'
import type { FoldHandoffsState } from './foldHandoffs'
import type { OperatorLanesState } from './operatorLanes'
import type { ConversationLinksState } from './useConversationLinks'
import type { ChatEventsState } from './chatEvents'
import type { ChatRoundsState } from './chatRounds'
import type { ChatStatusState } from './chatStatus'
import type { ComposerDraftState } from './useComposerDraft'
import type { ActionsState } from './useActions'
import type { NavigationState } from './useNavigation'
import type { ForwardingState } from './useForwarding'
import type { ChatAppsState } from './useChatApps'
import type { OverlaysState } from './useOverlays'
import type { SendMessageState } from './useSendMessage'
import type { DecisionCardsState } from './decisionCards'
import type { CenterGateState } from './useCenterGate'
import type { RelayRecoveryState } from './relayRecovery'
import { transcriptEntry, type TranscriptProps } from './transcriptEntry'
import { TranscriptTail } from './TranscriptTail'

export function Transcript({
  shell,
  gate,
  overlays,
  view,
  compose,
  navigation,
  links,
  actions,
  sittings,
  talk,
  work,
  lineup,
  folding,
  lanes,
  pages,
  agentApps,
  forwarding,
  paging,
  sender,
  progress,
  decisions,
  relays,
  agent,
  data,
  ch,
}: TranscriptProps) {
  const { thread, council } = shell
  const { scroll, followingLatest, follow, setTranscriptFollow, previousTop, composer } = view
  const { currentCouncilSettings, showCouncilPanel } = sittings
  const { timeline } = lineup
  const { chatTimeline } = folding
  const { operatorLaneSlot } = lanes
  const { visibleStart, olderHistory } = pages
  const { pinHistory, finishTranscriptJump, loadEarlierMessages, revealEarlierNearStart } = paging
  const render = (slot: Row, visibleIndex: number) =>
    transcriptEntry({
      shell,
      gate,
      overlays,
      view,
      compose,
      navigation,
      links,
      actions,
      sittings,
      talk,
      work,
      lineup,
      folding,
      lanes,
      pages,
      agentApps,
      forwarding,
      paging,
      sender,
      progress,
      decisions,
      relays,
      visibleIndex,
      slot,
      agent,
      data,
      ch,
    })
  return (
    <div
      key={thread}
      className="transcript"
      data-personal={lineup.ownerChat || undefined}
      ref={scroll}
      style={followingLatest ? { overflowAnchor: 'none' } : undefined}
      onWheel={(e) => {
        if (!e.ctrlKey && e.deltaY < 0 && e.currentTarget.scrollTop <= 0) revealEarlierNearStart(e.currentTarget)
        if (
          !e.ctrlKey &&
          e.deltaY < 0 &&
          follow.current &&
          e.currentTarget.scrollHeight > e.currentTarget.clientHeight
        ) {
          setTranscriptFollow(false)
          pinHistory()
        }
      }}
      onScroll={(e) => {
        const el = e.currentTarget
        const movingUp = el.scrollTop < previousTop.current
        const wasFollowing = follow.current
        const next = followsAfterScroll(el, previousTop.current, wasFollowing)
        if (next !== wasFollowing) {
          setTranscriptFollow(next)
          if (!next) pinHistory()
        }
        if (next && atTranscriptEnd(el)) finishTranscriptJump()
        previousTop.current = el.scrollTop
        if (movingUp) revealEarlierNearStart(el)
      }}
    >
      <WateringActivity
        groups={lanes.watering.groups}
        render={render}
        view={view}
        start={visibleStart}
        thread={thread}
      />
      {timeline.length === 0 &&
        (council ? (
          <CouncilWelcome
            name={council.name}
            subtitle={currentCouncilSettings.subtitle}
            description={currentCouncilSettings.description}
            rounds={currentCouncilSettings.rounds}
            open={() => showCouncilPanel('Setup')}
          />
        ) : (
          <AgentProfilePreview agent={agent} title={agent.name} label={'Chat with ' + agent.name}>
            <button className="start-chat" onClick={() => composer.current?.focus()}>
              Start a conversation <ArrowUpRight size={14} />
            </button>
          </AgentProfilePreview>
        ))}
      {(visibleStart > 0 || !!olderHistory) && (
        <Button className="transcript-earlier" variant="ghost" onClick={loadEarlierMessages}>
          Load earlier messages
        </Button>
      )}
      {chatTimeline
        .slice(visibleStart)
        .map((slot, visibleIndex) =>
          lanes.watering.byEvent.has(slot.id)
            ? null
            : operatorLaneSlot(slot, visibleIndex === 0, () => render(slot, visibleIndex)),
        )}
      <TranscriptTail
        shell={shell}
        view={view}
        navigation={navigation}
        actions={actions}
        sittings={sittings}
        talk={talk}
        lineup={lineup}
        folding={folding}
        lanes={lanes}
        agentApps={agentApps}
        progress={progress}
      />
      <div className="transcript-end" aria-hidden="true" />
    </div>
  )
}
