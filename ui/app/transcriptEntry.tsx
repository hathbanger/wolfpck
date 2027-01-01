import { GithubActivity } from '../GithubActivity'
import { CouncilSearchActivity } from '../CouncilSearchActivity'
import { ReceiptGroup, ReceiptLine } from '../Orchestration'
import React from 'react'
import type { HistoryWindowState } from './historyWindow'
import type { ShellState } from './useShell'
import type { ConversationLinksState } from './useConversationLinks'
import type { FoldHandoffsState } from './foldHandoffs'
import type { ChatEventsState } from './chatEvents'
import type { ChatRoundsState } from './chatRounds'
import type { OperatorLanesState } from './operatorLanes'
import type { ChatStatusState } from './chatStatus'
import type { ComposerDraftState } from './useComposerDraft'
import type { ChatTimelineEntriesState } from './chatTimeline'
import type { ActionsState } from './useActions'
import type { NavigationState } from './useNavigation'
import type { ForwardingState } from './useForwarding'
import type { TranscriptHistoryState } from './useTranscriptHistory'
import type { TranscriptViewState } from './useTranscriptView'
import type { ChatAppsState } from './useChatApps'
import type { CouncilRoomState } from './useCouncilRoom'
import type { OverlaysState } from './useOverlays'
import type { SendMessageState } from './useSendMessage'
import type { DecisionCardsState } from './decisionCards'
import type { CenterGateState } from './useCenterGate'
import type { RelayRecoveryState } from './relayRecovery'
import type { Row } from '../cards'
import { handoffEntry } from './handoffEntry'
import { entryFrame } from './entryFrame'
import { entryContent } from './entryContent'
import { QuestEntry } from './QuestEntry'
import { questPhase } from '../side-lines'

export type TranscriptProps = {
  shell: ShellState
  gate: CenterGateState
  overlays: OverlaysState
  view: TranscriptViewState
  compose: ComposerDraftState
  navigation: NavigationState
  links: ConversationLinksState
  actions: ActionsState
  sittings: CouncilRoomState
  talk: ChatEventsState
  work: ChatRoundsState
  lineup: ChatTimelineEntriesState
  folding: FoldHandoffsState
  lanes: OperatorLanesState
  pages: HistoryWindowState
  agentApps: ChatAppsState
  forwarding: ForwardingState
  paging: TranscriptHistoryState
  sender: SendMessageState
  progress: ChatStatusState
  decisions: DecisionCardsState
  relays: RelayRecoveryState
  agent: NonNullable<ShellState['agent']>
  data: NonNullable<ShellState['data']>
  ch: NonNullable<ShellState['ch']>
}

export function transcriptEntry({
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
}: TranscriptProps & { visibleIndex: number; slot: Row }) {
  const { member, pack } = shell
  const { sentMessages } = compose
  const { openReceipt } = links
  const { liveMessages, liveWork, visibleEvents, sendingKey, conversationTurns } = talk
  const { serialIssues, buildBatch } = work
  const { timeline } = lineup
  const { councilSearches, handoffBatches, receiptGroups } = folding
  const { dockedTask } = lanes
  const { visibleStart } = pages
  const { followUps } = progress

  const index = visibleStart + visibleIndex
  if (slot.kind === 'github_activity')
    return (
      <GithubActivity
        key={slot.id}
        id={slot.id}
        body={slot.body}
        author={member(slot.author)?.name ?? 'Wolfpack'}
        open={(url) => openReceipt({ kind: 'external', id: url })}
      />
    )
  const searches = councilSearches.get(slot.id)
  if (searches) return <CouncilSearchActivity key={slot.id} pack={pack} searches={searches} member={member} />
  const handoff = handoffBatches.get(slot.id)
  if (handoff) {
    return handoffEntry({ shell, navigation, actions, talk, work, folding, handoff, slot })
  }
  if (slot.kind === 'orchestration_receipt') {
    const receipts = receiptGroups.get(slot.id)
    return receipts ? (
      <ReceiptGroup key={slot.id} receipts={receipts} open={openReceipt} />
    ) : (
      <ReceiptLine key={slot.id} receipt={slot.body} open={openReceipt} />
    )
  }
  const live = slot.kind === 'live_message' ? liveMessages.get(slot.id) : undefined
  const taskId = live?.source?.startsWith('task/') ? live.source.slice(5) : undefined
  const supervisor = !!live && live.source === 'build-pool/' + agent.id
  const batchItems =
    taskId || supervisor ? serialIssues.filter((item) => item.batch === (supervisor ? buildBatch : taskId)) : []
  const liveTask = taskId && !batchItems.length ? liveWork.get(taskId) : undefined
  const inlineResult = liveTask?.result ? visibleEvents.get(liveTask.result) : undefined
  if (liveTask && !inlineResult && dockedTask(liveTask)) return null
  const e = inlineResult ?? slot
  if (questPhase(e)) return <QuestEntry key={slot.id} shell={shell} event={e} actions={forwarding.messageActions} />
  const messageKey = e.body.requestKey ?? e.id
  const followUp = followUps.get(e.id)
  const received = e.author === 'owner' && (sentMessages.has(messageKey) || sendingKey === messageKey)
  const nextEvent = timeline[index + 1]
  if (
    liveTask?.state === 'waiting_for_user' &&
    liveTask.pendingInput === nextEvent?.id &&
    nextEvent?.kind === 'card' &&
    nextEvent.body.ownerQuestion
  )
    return null
  const appSource = e.body.appContext?.title || e.body.appAction
  const retryStopped = conversationTurns.get(e.id)?.state === 'stopped'
  const retryConversation = e.kind === 'error' && conversationTurns.get(e.body.conversationTurn)?.state === 'failed'
  const renderEntry = (content: React.ReactNode) => {
    let prior = index - 1
    // Assignments render in the drawer and don't break a run of your messages.
    if (e.author === 'owner' && !lanes.watering.byEvent.has(slot.id)) {
      while (prior >= visibleStart && lanes.watering.byEvent.has(folding.chatTimeline[prior].id)) prior--
    }
    return entryFrame({
      personal: lineup.ownerChat,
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
      previous: prior >= visibleStart ? folding.chatTimeline[prior] : undefined,
      agent,
      received,
      inlineResult,
      liveTask,
      supervisor,
      taskId,
      followUp,
    })
  }
  return renderEntry(
    entryContent({
      shell,
      gate,
      overlays,
      compose,
      navigation,
      links,
      actions,
      sittings,
      talk,
      work,
      agentApps,
      forwarding,
      sender,
      progress,
      decisions,
      relays,
      e,
      data,
      agent,
      liveTask,
      ch,
    }),
  )
}
