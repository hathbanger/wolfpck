import { AppLauncher } from '../agent-apps/AppsWorkspace'
import { DropHint } from '../FileUploads'
import { pastedMessage } from '../pasted-message'
import { Button } from '../Button'
import { ArrowUp } from 'lucide-react'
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
import { DraftLinkPreview } from '../LinkPreview'
import { DraftTray } from './DraftTray'
import { AttachMenu } from './AttachMenu'
import { MentionPicker } from './MentionPicker'
import { useMentionPicker } from './useMentionPicker'
import { SlashPicker, useSlashPicker } from './SlashPicker'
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
  const { draftScope, setReplyDraft, setDraft, replyDraft, draft } = compose
  const { filesLoading, fileReadError, fileStageErrors, setFileStageErrors, pendingFile, fileChanging, fileBatch } =
    attachments
  const { groupRoom, groupSetting } = room
  const { sendingKey } = talk
  const { apps, manageApps } = agentApps
  const { messageActions } = forwarding
  const { droppingToChat, editRejectedAttachment, composerValue } = drafting
  const { submit } = sender
  const picker = useMentionPicker({ shell, view, compose, readOnly: !!pendingFile })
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
  const send = () => {
    if (fileBatch || !slash.browse(draft)) void submit()
  }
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
          pack={shell.pack}
          thread={thread}
          version={shell.data}
          typing={() => !!draft && document.activeElement === composer.current}
          open={openSide}
        />
      )}
      {!ch?.peer && !group && <AppLauncher apps={apps} browse={manageApps} />}
      {ch.surface === 'slack' ? (
        <div className="work-status">Continue this conversation in Slack.</div>
      ) : (
        <div className={'composer' + (council ? ' council-composer' : '') + (droppingToChat ? ' drop-target' : '')}>
          {droppingToChat && <DropHint inline />}
          {filesLoading && (
            <div role="status">
              {fileReadError
                ? 'Could not load the saved attachment draft. Switch chats and return before sending. ' + fileReadError
                : 'Checking saved attachments…'}
            </div>
          )}
          {fileStageErrors[draftScope] && (
            <div role="status">
              Could not save your attachment selection. {fileStageErrors[draftScope]} Select the files again or{' '}
              <button type="button" onClick={() => setFileStageErrors((errors) => ({ ...errors, [draftScope]: '' }))}>
                Keep previous draft
              </button>
              .
            </div>
          )}
          {pendingFile &&
            (pendingFile.rejected ? (
              <div role="status">
                Wolfpack didn’t send this attachment. Your caption and files are still saved.{' '}
                <button
                  type="button"
                  disabled={!!sendingKey || fileChanging.includes(draftScope)}
                  onClick={() => void editRejectedAttachment()}
                >
                  Edit unsent attachment
                </button>
              </div>
            ) : (
              <div role="status">
                This attachment send is unconfirmed. Send checks its receipt first and can only retry the original
                caption, files, task settings and selected item.
              </div>
            ))}
          <DraftTray
            shell={shell}
            view={view}
            compose={compose}
            attachments={attachments}
            lineup={lineup}
            agentApps={agentApps}
          />
          <MentionPicker picker={picker} />
          {compose.draftLink && !pendingFile && (
            <DraftLinkPreview
              url={compose.draftLink}
              pack={shell.pack}
              hidden={compose.suppressLinkPreview}
              onHide={compose.hidePreview}
              onError={shell.E}
            />
          )}
          <SlashPicker slash={slash} />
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
          <textarea
            onPaste={(event) => {
              const copiedQuote = pastedMessage(event.clipboardData)
              if (!copiedQuote) return
              event.preventDefault()
              setReplyDraft({ copiedQuote, body: { text: copiedQuote.text } })
            }}
            ref={composer}
            data-thread={thread}
            onFocus={messageActions.clear}
            aria-label="Message"
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-controls={picker.open ? picker.list : undefined}
            aria-activedescendant={picker.open ? picker.list + '-' + picker.index : undefined}
            value={composerValue}
            readOnly={!!pendingFile}
            placeholder={
              council
                ? 'Message the council, @name a member, or paste a GitHub issue link…'
                : groupRoom
                  ? 'Message ' + groupRoom.title + '…'
                  : 'Message ' + agent.name + '…'
            }
            onChange={(e) => {
              setDraft(e.target.value)
              picker.track(e.target)
            }}
            onSelect={(e) => picker.track(e.currentTarget)}
            onBlur={picker.close}
            onKeyDown={(e) => {
              if (slash.keyDown(e) || picker.keyDown(e)) return
              if (e.key === 'Escape' && replyDraft && !e.nativeEvent.isComposing) {
                e.preventDefault()
                setReplyDraft()
                return
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send()
              }
            }}
          />
          <div className="send">
            <Button
              variant="default"
              onClick={() => send()}
              disabled={
                (!draft.trim() && !fileBatch) ||
                !!pendingFile?.rejected ||
                !!sendingKey ||
                filesLoading ||
                !!fileStageErrors[draftScope] ||
                fileChanging.includes(draftScope)
              }
            >
              <ArrowUp size={16} aria-hidden="true" />
              <span>Send</span>
            </Button>
          </div>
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
        </div>
      )}
    </div>
  )
}
