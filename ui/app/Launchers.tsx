import { attachmentTypes } from '../../runtime/upload-types'
import { commandCenterPack } from '../../runtime/command-center-id'
import { ChiefProjectPicker } from '../ChiefProjectPicker'
import { CommandPalette } from '../CommandPalette'
import { InviteTeammate } from '../InviteTeammate'
import { UploadSheet } from '../FileUploads'
import type { FileDraftsState } from './useFileDrafts'
import type { ProjectChoiceState } from './useProjectChoice'
import type { ShellState } from './useShell'
import type { ConversationLinksState } from './useConversationLinks'
import type { OverlaysState } from './useOverlays'
import type { IssueSourceState } from './useIssueSource'
import type { NavigationState } from './useNavigation'
import type { ActionsState } from './useActions'
import type { PackSnapshotState } from './usePackSnapshot'

export function Launchers({
  shell,
  issues,
  overlays,
  feed,
  project,
  navigation,
  links,
  attachments,
  actions,
}: {
  shell: ShellState
  issues: IssueSourceState
  overlays: OverlaysState
  feed: PackSnapshotState
  project: ProjectChoiceState
  navigation: NavigationState
  links: ConversationLinksState
  attachments: FileDraftsState
  actions: ActionsState
}) {
  const { pack, centerAccess, page, thread, packs, data, agent, ch, group, setInspected } = shell
  const { issueSource } = issues
  const { palette, setPalette, setInviting, inviting, uploads, setUploads, setRemoving } = overlays
  const { refresh } = feed
  const { projectChoice, closeProjectChoice } = project
  const { nav, inspect, goWorkspace, M, selectPack } = navigation
  const { openChiefProject } = links
  const { filePicker, receiveFiles } = attachments
  const { askTeammate } = actions
  return (
    <>
      <input
        hidden
        ref={filePicker}
        type="file"
        multiple
        aria-label="Choose chat attachments"
        accept={Object.keys(attachmentTypes)
          .map((ext) => '.' + ext)
          .join(',')}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          if (files.length) receiveFiles(files)
        }}
      />
      {projectChoice &&
        pack === commandCenterPack &&
        centerAccess.chief &&
        page === projectChoice.from &&
        thread === projectChoice.thread && (
          <ChiefProjectPicker page={projectChoice.page} close={closeProjectChoice} select={openChiefProject} />
        )}
      {palette && (
        <CommandPalette
          hasIssueRemote={!!issueSource.remote}
          pack={pack}
          packs={packs}
          data={data}
          agent={agent}
          peer={!!ch?.peer || !!group}
          close={() => setPalette(false)}
          nav={nav}
          inspect={inspect}
          page={(value, section) => {
            setInspected('')
            goWorkspace(value, section)
          }}
          modal={M}
          selectPack={selectPack}
          upload={() => filePicker.current?.click()}
          ask={() => askTeammate()}
          invite={() => {
            setPalette(false)
            setInviting(true)
          }}
        />
      )}
      {inviting && <InviteTeammate defaultPack={pack} close={() => setInviting(false)} />}
      {uploads && data && (
        <UploadSheet
          key={pack}
          files={uploads}
          pack={pack}
          thread={thread}
          data={data}
          close={() => setUploads(null)}
          done={(id) => {
            setUploads(null)
            M('')
            setRemoving(null)
            nav(id)
            void refresh()
          }}
        />
      )}
    </>
  )
}
