import { PanelRight, Reply, X } from 'lucide-react'
import { quoteSnippet } from '../reply-preview'
import { DraftAttachments } from '../FileUploads'
import type { ComposerApps } from './useChatApps'
import type { ComposerDraftState } from './useComposerDraft'
import type { FileDraftsState } from './useFileDrafts'
import type { TranscriptViewState } from './useTranscriptView'
import type { ShellState } from './useShell'
import type { ChatTimelineEntriesState } from './chatTimeline'

export function DraftTray({
  shell,
  view,
  compose,
  attachments,
  lineup,
  agentApps,
}: {
  shell: ShellState
  view: Pick<TranscriptViewState, 'composer' | 'jumpToChatMessage'>
  compose: ComposerDraftState
  attachments: FileDraftsState
  lineup: Pick<ChatTimelineEntriesState, 'timeline'>
  agentApps: ComposerApps
}) {
  const { member } = shell
  const { composer, jumpToChatMessage } = view
  const { replyDraft, setReplyDraft, draftScope } = compose
  const { fileBatch, pendingFile, fileChanging, sendingFiles, removeFile } = attachments
  const { timeline } = lineup
  const { apps } = agentApps
  return (
    (apps.attachment || replyDraft || fileBatch) && (
      <div className="composer-draft-tray" role="group" aria-label="Draft context">
        {apps.attachment && (
          <div className="app-draft-chip">
            <PanelRight size={15} aria-hidden="true" />
            <div
              className="draft-record-title"
              tabIndex={0}
              title={`${apps.attachment.source} · ${apps.attachment.title}`}
            >
              <small>{apps.attachment.source}</small>
              <strong>{apps.attachment.title}</strong>
            </div>
            <button
              type="button"
              onClick={() => {
                apps.detach()
                composer.current?.focus({ preventScroll: true })
              }}
              title="Remove selected item from message"
              aria-label="Remove selected item from message"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {replyDraft &&
          (() => {
            const copied = replyDraft.copiedQuote
            const sender =
              copied?.sender ??
              (replyDraft.author === 'owner' ? 'You' : (member(replyDraft.author)?.name ?? 'Wolfpack'))
            const label = copied ? `Quote from ${sender}` : `Reply to ${sender}`
            const snippet = quoteSnippet(String(replyDraft.body.text ?? ''))
            const canJump = !copied && timeline.some((event) => event.kind === 'text' && event.id === replyDraft.id)
            const quote = (
              <>
                <strong title={label}>{label}</strong>
                <span title={snippet}>{snippet}</span>
              </>
            )
            return (
              <div className="composer-reply" role="group" aria-label={copied ? 'Quoted message' : 'Reply preview'}>
                <Reply className="composer-reply-icon" size={18} aria-hidden="true" />
                {canJump ? (
                  <button
                    type="button"
                    className="message-quote"
                    title="Jump to original message"
                    onClick={() => jumpToChatMessage(replyDraft.id)}
                  >
                    {quote}
                  </button>
                ) : (
                  <div className="message-quote" tabIndex={0}>
                    {quote}
                  </div>
                )}
                <button
                  type="button"
                  className="composer-reply-close"
                  aria-label={copied ? 'Remove quote' : 'Cancel reply'}
                  title={copied ? 'Remove quote (Esc)' : 'Cancel reply (Esc)'}
                  onClick={() => {
                    setReplyDraft()
                    composer.current?.focus({ preventScroll: true })
                  }}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            )
          })()}
        {fileBatch && (
          <DraftAttachments
            files={fileBatch.files}
            busy={!!pendingFile || fileChanging.includes(draftScope) || sendingFiles.includes(draftScope)}
            remove={removeFile}
          />
        )}
      </div>
    )
  )
}
