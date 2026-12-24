import { Dialog } from '../Chrome'
import { WorkspaceFields } from '../PackWorkspace'
import { Button } from '../Button'
import { PackSetup, packSetupModal } from '../PackSetup'
import type { ShellState } from './useShell'
import type { ModalFormState } from './useModalForm'
import type { NavigationState } from './useNavigation'
import type { SetupState } from './useFirstRun'
import type { OverlaysState } from './useOverlays'

export function ModalForm({
  shell,
  overlays,
  setup,
  navigation,
  forms,
}: {
  shell: ShellState
  overlays: OverlaysState
  setup: SetupState
  navigation: NavigationState
  forms: ModalFormState
}) {
  const { modal, pack, agents, agent, err } = shell
  const { consultDraft } = overlays
  const { firstRunHomebase } = setup
  const { M } = navigation
  const { creatingPack, save, packPending } = forms
  if (modal === packSetupModal)
    return (
      <PackSetup
        close={() => M('')}
        openPack={(target) => {
          M('')
          setup.setOnboardTarget(target)
        }}
      />
    )
  return (
    !!modal &&
    modal !== 'Conversation binding' &&
    modal !== 'Create group' &&
    modal !== 'Create council' &&
    modal !== 'Seat interviews' &&
    modal !== 'Use a Mac window' && (
      <Dialog
        label={modal}
        close={() => {
          if (!creatingPack.current) M('')
        }}
      >
        <form aria-label={modal} className={'modal' + (modal === 'New Pack' ? ' pack-editor' : '')} onSubmit={save}>
          <h2>{modal}</h2>
          {modal === 'New Pack' && (
            <Button type="button" disabled={packPending} onClick={() => M(packSetupModal)}>
              Set up with my agent instead
            </Button>
          )}
          {modal === 'New Pack' && (
            <label>
              Name
              <input autoFocus name="name" required maxLength={80} />
            </label>
          )}
          {modal === 'New Pack' && (
            <WorkspaceFields
              creating
              key={modal + pack}
              initial={
                pack
                  ? undefined
                  : { homebase: firstRunHomebase, instructionMode: 'none', instructionText: '', instructionFile: '' }
              }
            />
          )}
          {modal === 'Register executable' && (
            <>
              <label>
                Display name
                <input name="name" required />
              </label>
              <label>
                Absolute executable path
                <input name="path" required />
              </label>
              <p>Registration only. Unattended execution is unavailable.</p>
            </>
          )}
          {modal === 'Request credential' && (
            <label>
              Permitted operation
              <select name="scope">
                {[
                  'connector.verify',
                  'toolkit.sentry',
                  'toolkit.context7',
                  'toolkit.railway',
                  'account.x.password',
                  'account.x.chat-pin',
                  'openai',
                  'anthropic',
                  'openrouter',
                  'vercel-token-pass',
                ].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
          )}
          {modal === 'Ask a teammate' && (
            <>
              <label>
                Teammate
                <select name="recipient" defaultValue={consultDraft?.recipient} required>
                  {agents
                    .filter((x) => x.id !== agent!.id)
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name} · {x.role}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Question
                <textarea name="question" defaultValue={consultDraft?.question} autoFocus required maxLength={4000} />
              </label>
            </>
          )}
          {modal === 'Propose note' && (
            <>
              <label>
                Title
                <input required name="title" />
              </label>
              <label>
                Markdown
                <textarea required name="text" />
              </label>
            </>
          )}
          {modal === 'Register executable' ? (
            <div role="alert" aria-atomic="true">
              {err && <p className="failure">{err}</p>}
            </div>
          ) : (
            err && <p className="failure">{err}</p>
          )}
          <div className="actions">
            <Button variant="default" disabled={modal === 'New Pack' && packPending}>
              {modal === 'New Pack'
                ? packPending
                  ? 'Creating Pack…'
                  : 'Create Pack'
                : modal === 'Ask a teammate'
                  ? 'Send question'
                  : 'Save'}
            </Button>
            <Button type="button" disabled={modal === 'New Pack' && packPending} onClick={() => M('')}>
              Cancel
            </Button>
          </div>
        </form>
      </Dialog>
    )
  )
}
