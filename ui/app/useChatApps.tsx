import { useAgentApps } from '../agent-apps/useAgentApps'
import type { Row } from '../cards'
import { Builders } from '../agent-apps/Builders'
import { DependencyWatch } from '../DependencyWatch'
import { HomebaseAuditor } from '../HomebaseAuditor'
import { Improvements } from '../agent-apps/Improvements'
import { ItemDrawer } from '../agent-apps/ItemDrawer'
import { AgentAppView } from '../agent-apps/AgentAppView'
import type { ChatEventsState } from './chatEvents'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { OverlaysState } from './useOverlays'
import type { ActionsState } from './useActions'
import type { ComposerDraftState } from './useComposerDraft'

export function useChatApps({
  shell,
  overlays,
  compose,
  navigation,
  actions,
  talk,
}: {
  shell: ShellState
  overlays: OverlaysState
  compose: ComposerDraftState
  navigation: NavigationState
  actions: ActionsState
  talk: ChatEventsState
}) {
  const { pack, thread, page, data, details, ch, group, member, T, setInspected, closeTools, agent } = shell
  const { decisionId, setDecisionId } = overlays
  const { addPreviewToDraft } = compose
  const { goWorkspace, nav } = navigation
  const { openAuditDraft } = actions
  const { events } = talk
  const lastBuild = events.findLast((e) => e.body.appBuild && e.body.app && e.body.version)
  const apps = useAgentApps(
    pack,
    thread,
    page,
    !!data && !details && !ch?.peer && !group,
    lastBuild ? { id: lastBuild.id, app: lastBuild.body.app, version: lastBuild.body.version } : undefined,
  )
  const appThreads: { id: string; title: string }[] = (data?.threads ?? [])
    .filter((t: Row) => member(t.owner) && !t.peer && !t.surface && !data?.groups.some((g: Row) => g.id === t.id))
    .map((t: Row) => ({ id: t.id, title: member(t.owner)?.name ?? 'Agent chat' }))
  function manageApps() {
    if (!appThreads.some((t: Row) => t.id === thread)) T(appThreads[0]?.id ?? '')
    setInspected('')
    closeTools()
    goWorkspace('Apps')
  }
  const watchDecisions = (data?.cards ?? []).filter(
    (c: Row) => c.kind === 'input' && c.state === 'pending' && c.scope.behaviorDecision,
  )
  const decision = decisionId && watchDecisions.find((c: Row) => c.id === decisionId)
  function openWatchTask(id: string) {
    const card = watchDecisions.find((c: Row) => c.task === id)
    if (card) setDecisionId(card.id)
    else goWorkspace('Tasks', id)
  }
  const auditThread = data?.workshop?.auditor
  const homebaseAuditApp = 'workshop.homebase-audit'
  const appView =
    apps.current?.app === 'wolfpack.builders' && agent ? (
      <Builders key={pack + '/' + thread} pack={pack} thread={thread} member={agent.id} close={apps.close} />
    ) : apps.current?.app === 'workshop.dependencies' &&
      (data?.workshop as Row | null | undefined)?.aegis === thread ? (
      <DependencyWatch pack={pack} thread={thread} close={apps.close} />
    ) : apps.current?.app === homebaseAuditApp && auditThread === thread ? (
      <HomebaseAuditor pack={pack} thread={thread} close={apps.close} openDraft={openAuditDraft} />
    ) : apps.current?.app === 'workshop.improvements' && data?.workshop?.thread === thread ? (
      <Improvements
        pack={pack}
        thread={thread}
        close={apps.close}
        openAudit={auditThread ? () => nav(auditThread) : undefined}
      />
    ) : apps.current?.itemUrl ? (
      <ItemDrawer
        key={apps.current.key}
        pack={pack}
        thread={thread}
        url={apps.current.itemUrl}
        close={apps.closeItem}
        discuss={(url) => {
          apps.detach()
          apps.close()
          if (page !== 'Chats') nav(thread)
          addPreviewToDraft('Let’s take a look at ' + url)
        }}
      />
    ) : (
      apps.current && (
        <AgentAppView
          key={apps.current.key}
          apps={apps}
          pack={pack}
          thread={thread}
          chat={(id) => {
            closeTools()
            nav(id)
          }}
          draft={(context) => {
            addPreviewToDraft(context)
            if (page !== 'Chats') nav(thread)
          }}
          task={openWatchTask}
        />
      )
    )
  return { apps, auditThread, homebaseAuditApp, appView, manageApps, appThreads, decision }
}

export type ChatAppsState = ReturnType<typeof useChatApps>

type Apps = ChatAppsState['apps']
/** What a composer needs from the app beside it: the item picked there, if any. */
export type ComposerApps = {
  apps: Partial<Pick<Apps, 'attachment'>> & Pick<Apps, 'resolveAttachment' | 'clearDraftItem' | 'detach'>
}
