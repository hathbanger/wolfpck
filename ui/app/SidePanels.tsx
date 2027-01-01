import { AgentDetails } from '../AgentDetails'
import { SidePanel } from '../SideSessions'
import { useTuningPanel } from './useTuningPanel'
import type { Row } from '../cards'
import { GroupRoomDetails } from '../GroupRoom'
import { CouncilDetails } from '../CouncilDetails'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { ActionsState } from './useActions'
import type { ChatAppsState } from './useChatApps'
import type { DecisionCardsState } from './decisionCards'
import type { AppRootState } from './useAppRoot'
import type { GroupRoomStateState } from './groupRoom'
import type { ConversationModelState } from './useConversationModel'
import type { TranscriptViewState } from './useTranscriptView'
import type { CouncilRoomState } from './useCouncilRoom'
import type { ComposerDraftState } from './useComposerDraft'
import type { OverlaysState } from './useOverlays'
import type { PackSnapshotState } from './usePackSnapshot'
import type { ConversationLinksState } from './useConversationLinks'

export function SidePanels({
  shell,
  root,
  overlays,
  feed,
  view,
  compose,
  navigation,
  links,
  actions,
  sittings,
  room,
  agentApps,
  models,
  decisions,
}: {
  shell: ShellState
  root: AppRootState
  overlays: OverlaysState
  feed: PackSnapshotState
  view: TranscriptViewState
  compose: ComposerDraftState
  navigation: NavigationState
  links: ConversationLinksState
  actions: ActionsState
  sittings: CouncilRoomState
  room: GroupRoomStateState
  agentApps: ChatAppsState
  models: ConversationModelState
  decisions: DecisionCardsState
}) {
  const { details, data, pack, thread, connection, setInspected, ch, agent, err, council, agents } = shell
  const { appRoot } = root
  const { councilDetailsTab, setCouncilDetailsTab } = overlays
  const { selectInspection, composer } = view
  const { draft } = compose
  const { nav, goWorkspace, M } = navigation
  const { openReceipt } = links
  const { askTeammate, act } = actions
  const {
    councilPanelOpen,
    currentCouncilSettings,
    councilMembers,
    currentCouncilOutput,
    councilSession,
    councilPanelKey,
  } = sittings
  const { groupPanelOpen, groupRoom, groupPanelKey, groupAppearance, groupSetting } = room
  const { apps, manageApps } = agentApps
  const { bind } = models
  const tuning = useTuningPanel(shell, selectInspection, !!apps.current)
  return (
    <>
      {shell.sidePanel && (
        <SidePanel
          key={pack + ':' + thread}
          pack={pack}
          thread={thread}
          id={shell.inspected.slice('side:'.length)}
          agent={agent?.name ?? ''}
          version={data}
          host={{ shell, overlays, feed, navigation }}
          editable={connection.role !== 'viewer'}
          open={shell.openSide}
          card={(event) => decisions.decisionContent(event)}
          close={() => {
            selectInspection('')
            composer.current?.focus({ preventScroll: true })
          }}
        />
      )}
      {details && data && (
        <AgentDetails
          key={pack + ':' + details.id}
          pack={pack}
          openChat={nav}
          openRoutine={(id) => goWorkspace('Routines', id)}
          suggest={(source, recipient, question) => {
            if (!data.agents.some((a: Row) => a.id === recipient)) return
            if (source !== thread) nav(source)
            askTeammate({ body: { draft: { recipient, question } } })
          }}
          apps={manageApps}
          agent={details}
          tuning={tuning.of(details.id)}
          closeTuning={tuning.close}
          canConfigureRecovery={!connection.role || connection.role === 'admin'}
          data={data}
          act={act}
          close={() => {
            setInspected('')
            appRoot.current?.querySelector<HTMLButtonElement>('.rail-agent.selected')?.focus()
          }}
        />
      )}
      {groupPanelOpen && groupRoom && (
        <GroupRoomDetails
          key={groupPanelKey}
          title={groupRoom.title}
          members={groupRoom.members}
          coordinator={ch?.owner}
          thread={thread}
          act={act}
          appearance={groupAppearance}
          model={agent ? bind.model : undefined}
          changeModel={
            agent && connection.role !== 'viewer' && connection.role !== 'member'
              ? () => M('Conversation binding')
              : undefined
          }
          editable={connection.role !== 'viewer'}
          canInvite={connection.role !== 'viewer' && connection.role !== 'member'}
          format={groupSetting?.format ?? 'open'}
          hint={groupSetting?.hint}
          formats={data?.groupFormats}
          guests={(data?.groupGuests ?? []).filter((guest: Row) => guest.thread === thread && guest.state !== 'closed')}
          error={err}
          remove={
            connection.role !== 'viewer' && connection.role !== 'member'
              ? async () => {
                  const removed = thread
                  if (!(await act('groupSetArchived', { thread: removed, archived: true }))) return false
                  const next =
                    data?.threads.find(
                      (t: Row) =>
                        t.owner === ch?.owner && !t.peer && !t.surface && !data.groups.some((g: Row) => g.id === t.id),
                    ) ??
                    data?.threads.find(
                      (t: Row) =>
                        t.id !== removed && !t.peer && !t.surface && !data.groups.some((g: Row) => g.id === t.id),
                    )
                  selectInspection('')
                  if (next) nav(next.id)
                  return true
                }
              : undefined
          }
          close={() => {
            selectInspection('')
            document.getElementById('group-details-trigger')?.focus({ preventScroll: true })
          }}
        />
      )}
      {councilPanelOpen && council && (
        <CouncilDetails
          key={pack + ':' + council.series}
          council={council}
          settings={currentCouncilSettings}
          members={councilMembers}
          agents={agents}
          output={currentCouncilOutput}
          proposal={draft}
          initialTab={councilDetailsTab}
          running={['assessing', 'debating', 'reporting'].includes(councilSession?.phase)}
          editable={connection.role !== 'viewer' && connection.role !== 'member'}
          error={err}
          act={act}
          openLink={(url) => openReceipt({ kind: 'external', id: url })}
          openSitting={(id) => {
            nav(id)
            setInspected(councilPanelKey!)
            setCouncilDetailsTab('Issue output')
          }}
          close={() => {
            selectInspection('')
            document.getElementById('council-settings-trigger')?.focus()
          }}
        />
      )}
    </>
  )
}
