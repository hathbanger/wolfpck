import { AppLauncher } from '../agent-apps/AppsWorkspace'
import type { ShellState } from './useShell'
import type { ChatAppsState } from './useChatApps'
import type { ComposerState } from './useComposer'
import type { FileDraftsState } from './useFileDrafts'
import type { ComposerDraftState } from './useComposerDraft'
import type { ChatEventsState } from './chatEvents'
import type { TranscriptViewState } from './useTranscriptView'
import type { ForwardingState } from './useForwarding'
import type { GroupRoomStateState } from './groupRoom'
import type { SendMessageState } from './useSendMessage'
import type { ChatTimelineEntriesState } from './chatTimeline'
import type { TranscriptHistoryState } from './useTranscriptHistory'
import type { ChatStatusState } from './chatStatus'
import type { ActionsState } from './useActions'
import type { NavigationState } from './useNavigation'
import type { PointSelectionState } from './usePointSelection'
import type { IssueSourceState } from './useIssueSource'
import { ComposerStatus } from './ComposerStatus'
import { ComposerBox } from './ComposerBox'
import { AttachMenu } from './AttachMenu'
import { useSlashPicker } from './SlashPicker'
import { ChatQuestions } from './ChatTools'
import { SideStrip } from '../SideSessions'

export function ComposerDock({
  shell,
  issues,
  view,
  compose,
  navigation,
  pointing,
  attachments,
  actions,
  room,
  talk,
  lineup,
  agentApps,
  forwarding,
  paging,
  drafting,
  sender,
  progress,
  ch,
  agent,
}: {
  shell: ShellState
  issues: IssueSourceState
  view: TranscriptViewState
  compose: ComposerDraftState
  navigation: NavigationState
  pointing: PointSelectionState
  attachments: FileDraftsState
  actions: ActionsState
  room: GroupRoomStateState
  talk: ChatEventsState
  lineup: ChatTimelineEntriesState
  agentApps: ChatAppsState
  forwarding: ForwardingState
  paging: TranscriptHistoryState
  drafting: ComposerState
  sender: SendMessageState
  progress: ChatStatusState
  ch: NonNullable<ShellState['ch']>
  agent: NonNullable<ShellState['agent']>
}) {
  const { group, council, thread } = shell
  const { composer } = view
  const { setDraft, draft } = compose
  const { pendingFile } = attachments
  const { groupRoom, groupSetting } = room
  const { sendingKey } = talk
  const { apps, manageApps } = agentApps
  const { messageActions } = forwarding
  const ownChat = !ch.peer && !ch.surface && !group && !council
  const openSide = (id?: string) => view.selectInspection('side:' + (id ?? ''))
  const slash = useSlashPicker({
    pack: shell.pack,
    thread,
    draft,
    setDraft,
    readOnly: !!pendingFile,
    openSides: ownChat ? () => openSide() : undefined,
  })
  return (
    <div className="chat-composer-dock">
      <ComposerStatus
        shell={shell}
        view={view}
        navigation={navigation}
        attachments={attachments}
        actions={actions}
        talk={talk}
        lineup={lineup}
        forwarding={forwarding}
        paging={paging}
        progress={progress}
        ch={ch}
        agent={agent}
      />
      {ownChat && (
        <SideStrip
          key={shell.pack + ':' + thread}
          typing={() => !!draft && document.activeElement === composer.current}
          open={openSide}
        />
      )}
      {ownChat && shell.connection.role !== 'viewer' && !pendingFile && !draft.trimStart().startsWith('/') && (
        <ChatQuestions
          agent={agent}
          disabled={!!sendingKey}
          ask={(text) => (draft.endsWith(text) ? composer.current?.focus() : compose.addPreviewToDraft(text))}
        />
      )}
      {!ch?.peer && !group && <AppLauncher apps={apps} browse={manageApps} />}
      {ch.surface === 'slack' ? (
        <div className="work-status">Continue this conversation in Slack.</div>
      ) : (
        <ComposerBox
          shell={shell}
          view={view}
          compose={compose}
          attachments={attachments}
          lineup={lineup}
          agentApps={agentApps}
          drafting={drafting}
          sender={sender}
          sendingKey={sendingKey}
          slash={slash}
          messageActions={messageActions}
          placeholder={
            council
              ? 'Message the council, @name a member, or paste a GitHub issue link…'
              : groupRoom
                ? 'Message ' + groupRoom.title + '…'
                : 'Message ' + agent.name + '…'
          }
          attach={
            <AttachMenu
              shell={shell}
              issues={issues}
              view={view}
              compose={compose}
              navigation={navigation}
              pointing={pointing}
              attachments={attachments}
              actions={actions}
              agentApps={agentApps}
              ch={ch}
            />
          }
        >
          {groupSetting?.progress ? (
            <p className="group-composer-hint group-build-progress" role="status">
              <span
                aria-hidden="true"
                className={groupSetting.progress === 'Build complete' ? 'build-dot done' : 'build-dot'}
              />
              {groupSetting.progress}
            </p>
          ) : (
            groupSetting?.hint && <p className="group-composer-hint">{groupSetting.hint}</p>
          )}
        </ComposerBox>
      )}
    </div>
  )
}
