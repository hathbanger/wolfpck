import { Paperclip } from 'lucide-react'
import { ComposerBox } from './ComposerBox'
import { FilePicker } from './FilePicker'
import type { SideComposerState } from './useSideComposer'

export function SideComposer({ side, agent }: { side: SideComposerState; agent: string }) {
  const { shell, view, events, compose, attachments, drafting, sender, messageActions, agentApps } = side
  const { filesLoading, pendingFile, fileChanging, filePicker } = attachments
  return (
    <>
      <FilePicker attachments={attachments} label="Choose side session files" />
      <ComposerBox
        shell={shell}
        view={view}
        compose={compose}
        attachments={attachments}
        lineup={{ timeline: events }}
        agentApps={agentApps}
        drafting={drafting}
        sender={sender}
        sendingKey={compose.sendingMessages[compose.draftScope]}
        messageActions={messageActions}
        label="Message this side session"
        placeholder={'Message ' + agent + ' here…'}
        attach={
          <button
            type="button"
            className="side-attach"
            aria-label="Attach files"
            title="Attach files"
            disabled={filesLoading || !!pendingFile || fileChanging.includes(compose.draftScope)}
            onClick={() => filePicker.current?.click()}
          >
            <Paperclip size={15} aria-hidden="true" />
          </button>
        }
      />
    </>
  )
}
