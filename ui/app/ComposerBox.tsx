import type { ReactNode } from 'react'
import { DropHint } from '../FileUploads'
import { pastedMessage } from '../pasted-message'
import { Button } from '../Button'
import { ArrowUp } from 'lucide-react'
import type { ShellState } from './useShell'
import type { ComposerApps } from './useChatApps'
import type { ComposerState } from './useComposer'
import type { FileDraftsState } from './useFileDrafts'
import type { ComposerDraftState } from './useComposerDraft'
import type { TranscriptViewState } from './useTranscriptView'
import type { ForwardingState } from './useForwarding'
import type { SendMessageState } from './useSendMessage'
import type { ChatTimelineEntriesState } from './chatTimeline'
import { DraftLinkPreview } from '../LinkPreview'
import { DraftTray } from './DraftTray'
import { MentionPicker } from './MentionPicker'
import { useMentionPicker } from './useMentionPicker'
import { SlashPicker, type useSlashPicker } from './SlashPicker'

/** The box you write in: draft, files, reply, tags and Send. A chat and a side session both use it. */
export function ComposerBox({
  shell,
  view,
  compose,
  attachments,
  lineup,
  agentApps,
  drafting,
  sender,
  sendingKey,
  slash,
  messageActions,
  label = 'Message',
  placeholder,
  attach,
  children,
}: {
  shell: ShellState
  view: Pick<TranscriptViewState, 'composer' | 'jumpToChatMessage'>
  compose: ComposerDraftState
  attachments: FileDraftsState
  lineup: Pick<ChatTimelineEntriesState, 'timeline'>
  agentApps: ComposerApps
  drafting: ComposerState
  sender: Pick<SendMessageState, 'submit'>
  sendingKey: string | undefined
  slash?: ReturnType<typeof useSlashPicker>
  messageActions: Pick<ForwardingState['messageActions'], 'clear'>
  label?: string
  placeholder: string
  attach: ReactNode
  children?: ReactNode
}) {
  const { council, thread } = shell
  const { composer } = view
  const { draftScope, setReplyDraft, setDraft, replyDraft, draft } = compose
  const { filesLoading, fileReadError, fileStageErrors, setFileStageErrors, pendingFile, fileChanging, fileBatch } =
    attachments
  const { droppingToChat, editRejectedAttachment, composerValue } = drafting
  const { submit } = sender
  const picker = useMentionPicker({ shell, view, compose, readOnly: !!pendingFile })
  const send = () => {
    if (fileBatch || !slash?.browse(draft)) void submit()
  }
  return (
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
            This attachment send is unconfirmed. Send checks its receipt first and can only retry the original caption,
            files, task settings and selected item.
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
      {slash && <SlashPicker slash={slash} />}
      {attach}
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
        aria-label={label}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={picker.open ? picker.list : undefined}
        aria-activedescendant={picker.open ? picker.list + '-' + picker.index : undefined}
        value={composerValue}
        readOnly={!!pendingFile}
        placeholder={placeholder}
        onChange={(e) => {
          setDraft(e.target.value)
          picker.track(e.target)
        }}
        onSelect={(e) => picker.track(e.currentTarget)}
        onBlur={picker.close}
        onKeyDown={(e) => {
          if (slash?.keyDown(e) || picker.keyDown(e)) return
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
      {children}
    </div>
  )
}
