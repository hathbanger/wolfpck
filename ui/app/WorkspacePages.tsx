import { AppsWorkspace } from '../agent-apps/AppsWorkspace'
import { type Row, api, Card } from '../cards'
import { ownerInput, setOwnerInput } from '../owner-inputs'
import { PackDashboard } from '../PackDashboard'
import { WorkshopFloor } from '../WorkshopFloor'
import { RepositoryIssues } from '../RepositoryIssues'
import { Routines } from '../Routines'
import { TaskInbox } from '../TaskInbox'
import { EditPack } from '../EditPack'
import { RecommendedTeam } from '../RecommendedTeam'
import { Toolkit } from '../Toolkit'
import { Runbooks } from '../Runbooks'
import { WateringHole } from '../WateringHole'
import { ProjectLibrary } from '../ProjectLibrary'
import { projectDocumentDraft } from '../project-document-draft'
import { ProjectDocsBrowser } from '../ProjectDocs'
import { KnowledgeVault } from '../KnowledgeVault'
import { Settings } from '../Settings'
import { FirstRunChecklist } from '../FirstRunChecklist'
import { commandCenterPack } from '../../runtime/command-center-id'
import type { ShellState } from './useShell'
import type { VisitsState } from './useVisits'
import type { ChatAppsState } from './useChatApps'
import type { ComposerDraftState } from './useComposerDraft'
import type { NavigationState } from './useNavigation'
import type { IssueSourceState } from './useIssueSource'
import type { OverlaysState } from './useOverlays'
import type { ActionsState } from './useActions'
import type { PackDirectoryState } from './usePackDirectory'
import type { PackSnapshotState } from './usePackSnapshot'
import type { ConversationLinksState } from './useConversationLinks'
import type { PackPresentationState } from './packPresentation'
import type { TaskArchiveState } from './useTaskArchive'
import type { ChatEventsState } from './chatEvents'
import { TasksPage } from './TasksPage'
import { SecretsPage } from './SecretsPage'

export function WorkspacePages({
  shell,
  issues,
  overlays,
  compose,
  feed,
  navigation,
  links,
  packList,
  actions,
  talk,
  agentApps,
  visiting,
  archives,
  presentation,
}: {
  shell: ShellState
  issues: IssueSourceState
  overlays: OverlaysState
  compose: ComposerDraftState
  feed: PackSnapshotState
  navigation: NavigationState
  links: ConversationLinksState
  packList: PackDirectoryState
  actions: ActionsState
  talk: ChatEventsState
  agentApps: ChatAppsState
  visiting: VisitsState
  archives: TaskArchiveState
  presentation: PackPresentationState
}) {
  const { pack, packs, data, page, thread, T, member, agents, connection, destination, E, agent, modal, localSetup } =
    shell
  const { issueSource } = issues
  const { packDrafts, setPickerPack } = overlays
  const { S } = compose
  const { refresh } = feed
  const { nav, M, goWorkspace, inspect, selectPack } = navigation
  const { returnToChief } = links
  const { directory } = packList
  const { act, answerAssignment, draftInvestigation } = actions
  const { apps, appThreads } = agentApps
  const { workspacePage } = visiting
  const { archivedRows } = presentation
  return (
    pack &&
    data &&
    workspacePage &&
    workspacePage !== 'Chats' &&
    workspacePage !== 'Add agent' &&
    workspacePage !== 'Command Center' && (
      <div
        className={
          workspacePage === 'Project library' || workspacePage === 'Runbooks'
            ? 'panel library-panel'
            : workspacePage === 'Issues'
              ? 'panel issues-panel'
              : 'panel'
        }
        style={page === 'Chats' || page === 'Pack notifications' ? { display: 'none' } : undefined}
      >
        {workspacePage === 'Apps' ? (
          <AppsWorkspace
            key={pack}
            apps={apps}
            thread={appThreads.some((t: Row) => t.id === thread) ? thread : ''}
            threads={appThreads}
            switchThread={T}
            repair={(id, brief) => {
              const key = 'draft:' + id
              const prior = ownerInput(pack, key) ?? ''
              const next = prior.endsWith(brief) ? prior : [prior, brief].filter(Boolean).join('\n\n')
              setOwnerInput(pack, key, next)
              if (id === thread) S(next)
              nav(id)
            }}
            agentName={(id) => member(id)?.name ?? id}
            chat={nav}
            addAgent={() => M('Add agent')}
          />
        ) : workspacePage === 'Dashboard' && data.workshop ? (
          <WorkshopFloor
            key={pack}
            pack={pack}
            alpha={data.workshop.alpha}
            dexter={data.workshop.thread}
            news={data.workshopNews ?? 0}
            go={goWorkspace}
            chat={nav}
            openIn={(id, target) =>
              selectPack(id, undefined, { pack: id, page: 'Chats', thread: target, maintenance: false })
            }
            question={(task) => {
              const card = data.cards.findLast(
                (c: Row) => c.task === task && c.kind === 'input' && c.state === 'pending',
              )
              return (
                card && (
                  <Card
                    key={card.id}
                    card={card}
                    pack={pack}
                    packName="Workshop"
                    agent={member(data.tasks.find((t: Row) => t.id === task)?.owner ?? '')?.name ?? ''}
                    maintenance={feed.maintenance}
                    answerAssignment={answerAssignment}
                    act={act}
                    fail={E}
                  />
                )
              )
            }}
          />
        ) : workspacePage === 'Dashboard' || workspacePage === 'Network' ? (
          <PackDashboard
            key={pack}
            pack={pack}
            info={data.pack}
            agents={agents}
            network={workspacePage === 'Network'}
            go={goWorkspace}
            chat={nav}
          />
        ) : workspacePage === 'Issues' ? (
          <RepositoryIssues
            key={JSON.stringify([
              pack,
              connection.url,
              connection.role,
              data.pack.workspace.homebase,
              issueSource.remote?.name,
              issueSource.remote?.repository,
            ])}
            pack={pack}
            home={data.pack.workspace.homebase ?? ''}
            remote={issueSource.remote}
            refreshRemote={issueSource.refresh}
            agents={appThreads.map(({ id, title }) => ({ thread: id, name: title }))}
            chat={nav}
          />
        ) : workspacePage === 'Routines' ? (
          page === 'Routines' &&
          data && (
            <Routines
              key={pack + destination.key}
              initial={destination.page === 'Routines' ? destination.section : undefined}
              pack={pack}
              agents={data.agents}
              paused={!!data.pack.paused}
              addAgent={() => goWorkspace('Add agent')}
              personalThreads={data.threads.filter(
                (t: Row) => !t.peer && !t.surface && !data.groups.some((g: Row) => g.id === t.id),
              )}
              chat={nav}
            />
          )
        ) : workspacePage === 'Task inbox' ? (
          <TaskInbox
            key={pack}
            updates={data.taskInbox ?? []}
            agents={agents}
            openTask={(id) => goWorkspace('Tasks', id)}
            openWatch={(id) => goWorkspace('Routines', id)}
            fail={E}
          />
        ) : workspacePage === 'Tasks' ? (
          <TasksPage
            shell={shell}
            overlays={overlays}
            navigation={navigation}
            actions={actions}
            talk={talk}
            archives={archives}
            data={data}
          />
        ) : workspacePage === 'Edit Pack' ? (
          data && (
            <EditPack
              key={pack}
              pack={pack}
              data={data}
              drafts={packDrafts.current}
              showCoding={destination.section === 'coding-tools'}
              go={goWorkspace}
              icon={() => setPickerPack(pack)}
              inspect={inspect}
              addAgent={() => M('Add agent')}
              pause={() => act('pause', { paused: !data.pack.paused })}
              save={async (draft) => {
                await api.command('editPack', { pack, name: draft.name, workspace: draft.workspace })
                await directory()
                await refresh()
              }}
            />
          )
        ) : workspacePage === 'Team' ? (
          data && (
            <RecommendedTeam
              lastModel={data.lastAgentModel}
              design={() => M('Add agent', 'design')}
              graph={() => goWorkspace('Toolkit', 'Graph')}
              key={pack + ':' + data.pack.workspace.homebase}
              pack={pack}
              homebase={data.pack.workspace.homebase}
              agents={data.agents}
              edit={() => goWorkspace('Edit Pack')}
              chat={nav}
            />
          )
        ) : workspacePage === 'Toolkit' ? (
          <Toolkit
            configureCoding={() => goWorkspace('Edit Pack', 'coding-tools')}
            addAgent={() => M('Add agent')}
            key={pack + (destination.page === 'Toolkit' ? destination.key : '')}
            openNote={(id) => goWorkspace('Knowledge', id)}
            initialMember={agent?.id}
            initialTab={destination.page === 'Toolkit' ? destination.section : undefined}
            pack={pack}
            agents={data?.agents ?? []}
            threads={(data?.threads ?? []).filter(
              (h: Row) => !h.surface && !data?.groups.some((g: Row) => g.id === h.id),
            )}
            openChat={nav}
          />
        ) : workspacePage === 'Watering Hole' ? (
          <WateringHole
            key={pack}
            pack={pack}
            packs={packs}
            faces={data?.agents ?? []}
            canManage={!connection.role || connection.role === 'admin'}
            openChats={(id) => (id ? nav(id) : goWorkspace('Chats'))}
          />
        ) : workspacePage === 'Runbooks' ? (
          <Runbooks
            key={pack + data.pack.workspace.homebase + (destination.page === 'Runbooks' ? destination.key : '')}
            pack={pack}
            homebase={data.pack.workspace.homebase}
            initial={destination.page === 'Runbooks' ? destination.section : ''}
            chat={nav}
            garden={(id) => goWorkspace('Project library', 'garden/' + id)}
            edit={() => goWorkspace('Edit Pack')}
          />
        ) : workspacePage === 'Project library' ? (
          <ProjectLibrary
            chat={nav}
            returnToChief={returnToChief}
            key={pack + data.pack.workspace.homebase}
            pack={pack}
            name={data.pack.name}
            agents={agents}
            section={destination.page === 'Project library' ? destination.section : ''}
            open={(path) => goWorkspace('Project library', path)}
            edit={() => goWorkspace('Edit Pack')}
            homebase={data.pack.workspace.homebase}
            runbooks={(path) => goWorkspace('Runbooks', path ?? '')}
            cite={(id, path, text) => draftInvestigation(id, projectDocumentDraft(path, text), 'document')}
          />
        ) : workspacePage === 'Knowledge' && destination.section?.startsWith('docs/') ? (
          <ProjectDocsBrowser
            key={pack + destination.key}
            pack={pack}
            path={destination.section.slice(5)}
            agents={agents}
            open={(path) => goWorkspace('Knowledge', 'docs/' + path)}
            cite={(id, path, text) => draftInvestigation(id, projectDocumentDraft('docs/' + path, text), 'document')}
          />
        ) : workspacePage === 'Knowledge' ? (
          <KnowledgeVault
            key={pack + (destination.page === 'Knowledge' ? destination.key : '')}
            pack={pack}
            initialId={destination.page === 'Knowledge' ? destination.section : undefined}
            paneVisible={page === 'Knowledge'}
            go={goWorkspace}
          />
        ) : workspacePage === 'Secrets' ? (
          <SecretsPage shell={shell} overlays={overlays} actions={actions} />
        ) : (
          data && (
            <Settings
              setup={
                localSetup &&
                page === 'Settings' &&
                pack !== commandCenterPack && (
                  <FirstRunChecklist
                    key={pack}
                    embedded
                    pack={pack}
                    homebase={data.pack.workspace.homebase ?? ''}
                    chooseHomebase={() => goWorkspace('Edit Pack')}
                  />
                )
              }
              editPack={() => goWorkspace('Edit Pack')}
              editIcon={() => setPickerPack(pack)}
              changeColor={async (colorTheme) => {
                await api.command('packThemeSet', { pack, colorTheme })
                await Promise.all([directory(), refresh()])
              }}
              key={pack + (destination.page === 'Settings' ? destination.key : '')}
              initialSection={
                destination.page === 'Settings' &&
                (destination.section === 'Agents' || destination.section === 'Archived')
                  ? destination.section
                  : 'General'
              }
              archived={archivedRows}
              restoreArchived={async (kind, row) => {
                if (
                  await act(kind === 'group' ? 'groupSetArchived' : 'councilSetArchived', {
                    thread: row.id,
                    archived: false,
                  })
                )
                  nav(row.open)
              }}
              pack={pack}
              data={data}
              act={act}
              inspect={inspect}
              modal={M}
              registering={modal === 'Register executable'}
              thread={thread}
              fail={E}
            />
          )
        )}
      </div>
    )
  )
}
