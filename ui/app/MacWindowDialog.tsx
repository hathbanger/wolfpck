import { Dialog } from '../Chrome'
import { Button } from '../Button'
import { setOwnerInput } from '../owner-inputs'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { ComposerDraftState } from './useComposerDraft'
import type { TranscriptViewState } from './useTranscriptView'

export function MacWindowDialog({
  shell,
  view,
  compose,
  navigation,
}: {
  shell: ShellState
  view: TranscriptViewState
  compose: ComposerDraftState
  navigation: NavigationState
}) {
  const { modal, pack, thread } = shell
  const { composer } = view
  const { draft, S } = compose
  const { M } = navigation
  return (
    modal === 'Use a Mac window' && (
      <Dialog label={modal} close={() => M('')}>
        <div className="modal">
          <h2>Use a Mac window</h2>
          <p>
            Finish your request in chat, then bring the app you want to share to the front. Review window access and
            input on this Mac.
          </p>
          <div className="actions">
            {['Mac window', 'Calculator', 'TextEdit'].map((name) => (
              <Button
                key={name}
                onClick={() => {
                  const prefix = name === 'Mac window' ? 'Use a Mac window to ' : 'Use ' + name + ' in a Mac window to '
                  const text =
                    prefix + draft.replace(/^(?:Use (?:Calculator|TextEdit) in a Mac window|Use a Mac window) to /, '')
                  S(text)
                  setOwnerInput(pack, 'draft:' + thread, text)
                  M('')
                  requestAnimationFrame(() => {
                    composer.current?.focus()
                    composer.current?.setSelectionRange(text.length, text.length)
                  })
                }}
              >
                {name === 'Mac window' ? 'Use the frontmost app' : name}
              </Button>
            ))}
            <Button onClick={() => M('')}>Cancel</Button>
          </div>
        </div>
      </Dialog>
    )
  )
}
