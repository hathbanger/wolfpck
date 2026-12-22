import { Popover } from '../Chrome'
import {
  AppWindow,
  FilePenLine,
  Flag,
  Folder,
  ImagePlus,
  Images,
  KeyRound,
  MessageCircle,
  MousePointer2,
  PanelRight,
  Paperclip,
} from 'lucide-react'
import { Button } from '../Button'
import { type Row, api } from '../cards'
import { setOwnerInput } from '../owner-inputs'
import { designFiles } from '../FileUploads'
import type { ShellState } from './useShell'
import type { ComposerDraftState } from './useComposerDraft'
import type { TranscriptViewState } from './useTranscriptView'
import type { ChatAppsState } from './useChatApps'
import type { ActionsState } from './useActions'
import type { PointSelectionState } from './usePointSelection'
import type { NavigationState } from './useNavigation'
import type { FileDraftsState } from './useFileDrafts'
import type { IssueSourceState } from './useIssueSource'

export function AttachMenu({
  shell,
  issues,
  view,
  compose,
  navigation,
  pointing,
  attachments,
  actions,
  agentApps,
  ch,
}: {
  shell: ShellState
  issues: IssueSourceState
  view: TranscriptViewState
  compose: ComposerDraftState
  navigation: NavigationState
  pointing: PointSelectionState
  attachments: FileDraftsState
  actions: ActionsState
  agentApps: ChatAppsState
  ch: NonNullable<ShellState['ch']>
}) {
  const { localSetup, thread, data, pack, E, group, agents } = shell
  const { issueSource } = issues
  const { composer } = view
  const { draft, S, draftScope, fresh, F } = compose
  const { M } = navigation
  const { pick } = pointing
  const { filesLoading, pendingFile, fileChanging, filePicker } = attachments
  const { act, askTeammate } = actions
  const { manageApps } = agentApps
  return (
    <Popover
      className="attachments"
      label="Attach and chat actions"
      trigger={
        <>
          <Paperclip size={15} aria-hidden="true" />
          <span>Attach</span>
        </>
      }
    >
      {localSetup && !!thread && data?.workshop?.alpha === thread && (
        <Button
          onClick={() =>
            void (async () => {
              const folder = (await api.command('pickHomebase')) as string | null
              if (!folder) return
              const text = ('Existing project at ' + folder + '. ' + draft).trim() + ' '
              S(text)
              setOwnerInput(pack, 'draft:' + thread, text)
              composer.current?.focus()
            })().catch((e) => E((e as Error).message))
          }
        >
          <Folder /> Project folder…
        </Button>
      )}
      {!ch?.peer && !group && (
        <Button onClick={manageApps}>
          <PanelRight />
          Agent apps
        </Button>
      )}
      <Button onClick={() => act('form', { thread, kind: 'choice' })}>
        <Images />
        Review variants
      </Button>
      {api.onPointSelection && (
        <>
          <Button onClick={() => pick('pointChat')}>
            <MousePointer2 /> Point &amp; Chat
          </Button>
          <Button onClick={() => pick('selectScreenRegion')}>
            <Images /> Select Screen Region…
          </Button>
        </>
      )}
      {api.macWindowControls && !ch?.peer && !group && !ch?.surface && (
        <Button onClick={() => M('Use a Mac window')}>
          <AppWindow /> Use a Mac window…
        </Button>
      )}
      <Button
        disabled={filesLoading || !!pendingFile || fileChanging.includes(draftScope)}
        onClick={() => filePicker.current?.click()}
      >
        <Paperclip /> Attach files…
      </Button>
      <label className="upload">
        <ImagePlus />
        Import designs
        <input
          type="file"
          accept="image/png"
          multiple
          aria-label="Import PNG design variants"
          onChange={async (e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            try {
              const uploads = await designFiles(files)
              await act('importDesigns', {
                thread,
                files: uploads,
              })
            } catch (e) {
              E((e as Error).message)
            }
          }}
        />
      </label>
      <Button onClick={() => M('Request credential')}>
        <KeyRound />
        Secrets
      </Button>
      {!ch.peer && !group && agents.length > 1 && (
        <Button
          onClick={() => {
            const text = '/goal ' + draft.replace(/^\/goal(?:\s+|$)/i, '')
            S(text)
            setOwnerInput(pack, 'draft:' + thread, text)
            composer.current?.focus()
          }}
        >
          <Flag />
          Assign a goal
        </Button>
      )}
      {!ch.peer && !group && issueSource.remote?.releaseGoals && (
        <Button
          onClick={() => {
            const text = '/goal release: help'
            S(text)
            setOwnerInput(pack, 'draft:' + thread, text)
            composer.current?.focus()
          }}
        >
          <Flag />
          Release goal commands
        </Button>
      )}
      {!ch.peer && !group && agents.length > 1 && (
        <Button onClick={() => askTeammate()}>
          <MessageCircle />
          Ask a teammate
        </Button>
      )}
      {!ch.peer && !group && (
        <Button
          onClick={() => {
            const text = '/note ' + draft.replace(/^\/note(?:\s+|$)/i, '')
            S(text)
            setOwnerInput(pack, 'draft:' + thread, text)
            composer.current?.focus()
          }}
        >
          <FilePenLine />
          Update working note
        </Button>
      )}
      <Button onClick={() => M('Propose note')}>
        <FilePenLine />
        Propose note
      </Button>
      {ch.root && !data?.conversationWork?.some((task: Row) => task.root === ch.root) && (
        <Button onClick={() => act('cancel', { root: ch.root })}>Cancel current task</Button>
      )}
      {!ch.peer && (
        <label className="radio new-root">
          <input
            type="checkbox"
            checked={pendingFile?.fresh ?? fresh}
            disabled={!!pendingFile}
            onChange={(e) => F(e.target.checked)}
          />
          Start a new task
        </label>
      )}
    </Popover>
  )
}
