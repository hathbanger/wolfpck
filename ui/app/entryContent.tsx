import { CouncilAssessments, CouncilPosition, CouncilReport, CouncilSitting, CouncilTimeline } from '../Council'
import type { Row } from '../cards'
import { CouncilAnswer, CouncilDocket, CouncilHearingNote, CouncilRuling } from '../CouncilHearing'
import { CodingResult } from '../CodingTools'
import { ChatAttachments } from '../FileUploads'
import { commandCenterPack } from '../../runtime/command-center-id'
import { ChatReply } from '../ChatReply'
import { useChatSides } from '../SideSessions'
import { Face } from '../Chrome'
import { ArrowUpRight, CircleCheck } from 'lucide-react'
import { DossierUpdate } from '../DossierUpdate'
import { TaughtNote } from '../TaughtNote'
import { TuningNote } from '../LiveProfile'
import { showTuning } from './useTuningPanel'
import { RoutineNotice } from '../RoutineNotice'
import type { ShellState } from './useShell'
import type { CouncilRoomState } from './useCouncilRoom'
import type { OverlaysState } from './useOverlays'
import type { ActionsState } from './useActions'
import type { SendMessageState } from './useSendMessage'
import type { ForwardingState } from './useForwarding'
import type { ComposerDraftState } from './useComposerDraft'
import type { DecisionCardsState } from './decisionCards'
import type { CenterGateState } from './useCenterGate'
import type { ConversationLinksState } from './useConversationLinks'
import type { ChatEventsState } from './chatEvents'
import type { NavigationState } from './useNavigation'
import type { ChatRoundsState } from './chatRounds'
import type { ChatStatusState } from './chatStatus'
import type { ChatAppsState } from './useChatApps'
import type { RelayRecoveryState } from './relayRecovery'
import { contactContent } from './contactContent'
import { textContent } from './textContent'
import { noticeContent } from './noticeContent'

function QuestResult({ shell, event }: { shell: ShellState; event: Row }) {
  const side = useChatSides()?.sides.find((item) => item.id === event.body.side)
  const result = side?.chatReturn
  const open = (
    <button type="button" className="side-record-link" onClick={() => shell.openSide(event.body.side)}>
      Open record
    </button>
  )
  if (!result || result.id !== event.body.sideReturn)
    return (
      <p className="message">
        {event.body.text} {open}
      </p>
    )
  return (
    <>
      <div className="quest-result">
        <CircleCheck size={15} aria-hidden />
        <strong>{side?.title}</strong>
        <span>Done</span>
        {open}
      </div>
      <ChatReply
        text={result.text}
        pack={shell.pack}
        before={null}
        initiallyExpanded
        agentReply
        linkPreviews={false}
        sharedOnly={false}
        onError={shell.E}
      />
    </>
  )
}

export function entryContent({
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
}: {
  shell: ShellState
  gate: CenterGateState
  overlays: OverlaysState
  compose: ComposerDraftState
  navigation: NavigationState
  links: ConversationLinksState
  actions: ActionsState
  sittings: CouncilRoomState
  talk: ChatEventsState
  work: ChatRoundsState
  agentApps: ChatAppsState
  forwarding: ForwardingState
  sender: SendMessageState
  progress: ChatStatusState
  decisions: DecisionCardsState
  relays: RelayRecoveryState
  e: Row
  data: NonNullable<ShellState['data']>
  agent: NonNullable<ShellState['agent']>
  liveTask: Row | undefined
  ch: NonNullable<ShellState['ch']>
}) {
  const { agents, pack, E, thread, centerAccess, member } = shell
  const { enterCenter } = gate
  const { setVerdict } = overlays
  const { addPreviewToDraft } = compose
  const { nav, goWorkspace } = navigation
  const { openCenterChat } = links
  const { act, draftInvestigation } = actions
  const { councilMembers, councilSession } = sittings
  const { tasks } = talk
  const { setIntakeLink } = forwarding
  const { followAfterSend } = sender
  const { decisionContent } = decisions
  // The quest strip shows automatic recovery. The instruction to the parent
  // agent is internal. Keep actual questions and replies in the conversation.
  if (e.kind === 'text' && e.author === 'system' && e.body.sideHelp === 1) return null
  return e.kind === 'live_message' ? null : e.kind === 'council_assessments' ? (
    <CouncilAssessments
      agents={agents}
      members={councilMembers}
      docked={e.body.session === councilSession?.id}
      assessments={(data?.councilAssessments ?? []).filter((a: Row) => a.session === e.body.session)}
      positions={(data?.councilPositions ?? []).filter((x: Row) => x.session === e.body.session)}
      temperatures={(data?.councilTemperatures ?? []).filter((x: Row) => x.session === e.body.session)}
    />
  ) : e.kind === 'council_timeline' ? (
    <CouncilTimeline
      agents={agents}
      members={councilMembers}
      posts={(data?.councilPosts ?? []).filter((x: Row) => x.session === e.body.session)}
      temperatures={(data?.councilTemperatures ?? []).filter((x: Row) => x.session === e.body.session)}
    />
  ) : e.kind === 'council_position' ? (
    <CouncilPosition body={e.body} members={councilMembers} />
  ) : e.kind === 'council_answer' ? (
    <CouncilAnswer body={e.body} />
  ) : e.kind === 'council_ruling' ? (
    <CouncilRuling body={e.body} />
  ) : e.kind === 'council_hearing' ? (
    <>
      <CouncilHearingNote body={e.body} />
      {e.body.state === 'open' && (
        <div className="council-docket-inline">
          <CouncilDocket
            hearing={(data?.councilHearings ?? []).find((x: Row) => x.id === e.body.hearing) ?? e.body}
            docket={(data?.councilDocket ?? []).filter((x: Row) => x.hearing === e.body.hearing)}
            members={councilMembers}
          />
        </div>
      )}
    </>
  ) : e.kind === 'council_sitting' ? (
    <CouncilSitting number={e.body.number} title={e.body.title} />
  ) : e.kind === 'council_report' ? (
    (data?.councilReports ?? [])
      .filter((r: Row) => r.id === e.body.report)
      .map((r: Row) => (
        <CouncilReport
          key={r.id}
          report={r}
          pack={pack}
          fail={E}
          verdict={r.session === councilSession?.id ? () => setVerdict(thread) : undefined}
        />
      ))
  ) : e.kind === 'coding_tool' ? (
    <CodingResult pack={pack} member={e.author} id={e.body.id} label={e.body.summary} />
  ) : e.kind === 'upload' ? (
    <ChatAttachments
      event={e}
      pack={pack}
      sendStored={async () => {
        if (await act('sendStoredAttachment', { thread: e.thread, event: e.id })) followAfterSend(e.thread)
      }}
      sendToChief={
        centerAccess.chief && pack !== commandCenterPack && e.author === 'owner'
          ? () =>
              setIntakeLink({
                pack,
                thread: e.thread,
                event: e.id,
                sender: 'You',
                kind: 'upload',
                text: e.body.files.map((file: Row) => file.name).join(', '),
              })
          : undefined
      }
      addText={addPreviewToDraft}
    />
  ) : ['card', 'approval', 'report'].includes(e.kind) ? (
    decisionContent(e, true)
  ) : e.kind === 'contact' ? (
    contactContent({ shell, navigation, actions, talk, work, progress, e, data })
  ) : e.kind === 'text' && (e.body.chiefReceipt || e.body.chiefReleaseGoal) ? (
    <div className="agent-msg">
      <ChatReply
        text={e.body.text}
        before={null}
        initiallyExpanded
        sharedOnly={false}
        agentReply
        pack={pack}
        member={agent?.id}
        onError={E}
      />
      <button
        className="followup-action"
        onClick={() => {
          const target = e.body.chiefReleaseGoal || e.body.chiefReceipt
          if (target.pack === commandCenterPack) void enterCenter(() => openCenterChat(target), true)
          else openCenterChat(target)
        }}
      >
        {e.body.chiefReleaseGoal
          ? 'Open release watcher'
          : e.body.chiefReceipt.council && e.body.chiefReceipt.verified
            ? 'Open Council report'
            : e.body.chiefReceipt.verified
              ? 'Open verification'
              : 'Open destination task'}
      </button>
    </div>
  ) : e.kind === 'outcome' && e.body.sideReturn && e.body.side ? (
    <QuestResult shell={shell} event={e} />
  ) : e.kind === 'outcome' && e.body.pair && e.body.artifact ? (
    (() => {
      const teammate = member(e.body.from ?? tasks.find((t) => t.id === e.task)?.owner)
      const report = data?.reports.find(
        (r: Row) => r.id === e.body.artifact.id && r.version === e.body.artifact.version,
      )
      return (
        <button className="peer-reply" onClick={() => nav(e.body.pair)}>
          <span>
            <Face agent={teammate} />
            {teammate?.name ?? 'Teammate'} replied <ArrowUpRight size={13} />
          </span>
          {report && !e.body.workReport && <span className="reply-excerpt">{report.content}</span>}
        </button>
      )
    })()
  ) : e.kind === 'taught_catch' ? (
    <TaughtNote
      pack={pack}
      id={e.body.catch}
      text={e.body.text}
      name={member(e.author)?.name ?? 'Your wolf'}
      onError={E}
    />
  ) : e.kind === 'profile_tuning' ? (
    <TuningNote
      pack={pack}
      id={e.body.tuning}
      name={member(e.author)?.name ?? 'Your wolf'}
      version={data}
      open={() => showTuning(e.author, e.body.tuning)}
    />
  ) : e.kind === 'dossier' ? (
    <DossierUpdate body={e.body} />
  ) : e.kind === 'text' && e.body.routine && data?.routineChat?.notices[e.task!] ? (
    <RoutineNotice
      receipts={data.githubTriage}
      navigate={nav}
      agents={agents}
      draftInvestigation={draftInvestigation}
      event={e}
      notice={data.routineChat.notices[e.task]}
      dashboard={data.routineChat.dashboard}
      pack={pack}
      history={() => goWorkspace('Routines', data.routineChat.notices[e.task].routine)}
      onError={E}
    />
  ) : e.kind === 'text' ? (
    textContent({ shell, compose, navigation, links, actions, talk, agentApps, relays, e, liveTask, ch })
  ) : (
    noticeContent({ shell, navigation, actions, talk, progress, e })
  )
}
