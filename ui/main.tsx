import './styles'
import { CommandCenter } from './CommandCenter'
import { commandCenterPack } from '../runtime/command-center-id'
import { WorkshopSetup } from './WorkshopSetup'
import { PackNotifications } from './PackNotifications'
import { ReviewExecution } from './ReviewExecution'
import { ConnectModel } from './Onboarding'
import { LoadGuard, WindowGuard } from './LoadGuard'
import { ServerConnectionGate } from './ServerConnection'
import { WorkspaceDrawer } from './WorkspaceDrawer'
import { packChatStyle,packColorStyle } from './appearance'
import { DenGate } from './DenGate'
import React from 'react'
import { OpenItemContext } from './EvidenceLink'
import { createRoot } from 'react-dom/client'
import { Button } from './Button'
import {
DropHint
} from './FileUploads'
import { useShell } from './app/useShell'
import { useAppRoot } from './app/useAppRoot'
import { useCenterGate } from './app/useCenterGate'
import { useAgentBuilders } from './app/useAgentBuilders'
import { usePins } from './app/usePins'
import { useIssueSource } from './app/useIssueSource'
import { useOverlays } from './app/useOverlays'
import { useTranscriptView } from './app/useTranscriptView'
import { useComposerDraft } from './app/useComposerDraft'
import { usePackSnapshot } from './app/usePackSnapshot'
import { useFirstRun } from './app/useFirstRun'
import { useMenus } from './app/useMenus'
import { usePhoneMenu } from './app/usePhoneMenu'
import { useProjectChoice } from './app/useProjectChoice'
import { useNavigation } from './app/useNavigation'
import { useWolfChat } from './app/useWolfChat'
import { useConversationLinks } from './app/useConversationLinks'
import { usePointSelection } from './app/usePointSelection'
import { useFileDrafts } from './app/useFileDrafts'
import { useCommandShortcut } from './app/useCommandShortcut'
import { usePackDirectory } from './app/usePackDirectory'
import { useBuildArrival } from './app/useBuildArrival'
import { useActions } from './app/useActions'
import { useCouncilRoom } from './app/useCouncilRoom'
import { groupRoomState } from './app/groupRoom'
import { chatEvents } from './app/chatEvents'
import { chatRounds } from './app/chatRounds'
import { chatTimelineEntries } from './app/chatTimeline'
import { foldHandoffs } from './app/foldHandoffs'
import { useOperatorLanes } from './app/operatorLanes'
import { historyWindow } from './app/historyWindow'
import { upcomingWork } from './app/upcomingWork'
import { useChatApps } from './app/useChatApps'
import { useForwarding } from './app/useForwarding'
import { useTranscriptHistory } from './app/useTranscriptHistory'
import { useTranscriptScroll } from './app/useTranscriptScroll'
import { useComposer } from './app/useComposer'
import { useVisits } from './app/useVisits'
import { useTaskArchive } from './app/useTaskArchive'
import { useSendMessage } from './app/useSendMessage'
import { useConversationModel } from './app/useConversationModel'
import { useModalForm } from './app/useModalForm'
import { chatStatus } from './app/chatStatus'
import { decisionCards } from './app/decisionCards'
import { relayRecovery } from './app/relayRecovery'
import { packPresentation } from './app/packPresentation'
import { PackSwitcher } from './app/PackSwitcher'
import { PackRail } from './app/PackRail'
import { TitleBar } from './app/TitleBar'
import { CouncilHeader } from './app/CouncilHeader'
import { PackNotices } from './app/PackNotices'
import { WelcomePage } from './app/WelcomePage'
import { ChatPage } from './app/ChatPage'
import { WorkspacePages } from './app/WorkspacePages'
import { BuilderPanels } from './app/BuilderPanels'
import { SidePanels } from './app/SidePanels'
import { WorkspaceDialogs } from './app/WorkspaceDialogs'
import { MacWindowDialog } from './app/MacWindowDialog'
import { ModalForm } from './app/ModalForm'
import { Browse } from './Browse'
import { Launchers } from './app/Launchers'
import { QuickAgents } from './app/QuickAgents'
const PackIconPicker = React.lazy(()=>import('./PackIconPicker'))

function App() {
  const shell = useShell()
  // Which half a narrow window shows. A wide one shows both.
  const [centerView, setCenterView] = React.useState<'feed' | 'chat'>('feed')
  const root = useAppRoot()
  const gate = useCenterGate({ shell })
  const builders = useAgentBuilders({ shell })
  const pins = usePins({ shell })
  const issues = useIssueSource({ shell })
  const overlays = useOverlays()
  const view = useTranscriptView({ shell })
  const compose = useComposerDraft({ shell, view })
  const feed = usePackSnapshot({ shell })
  const setup = useFirstRun({ shell })
  const menus = useMenus()
  const phoneMenu = usePhoneMenu()
  const project = useProjectChoice()
  const navigation = useNavigation({ shell, builders, overlays, view, compose, feed, project })
  const wolfChat = useWolfChat({ shell, view, navigation })
  const links = useConversationLinks({ shell, gate, overlays, view, project, navigation })
  const pointing = usePointSelection({ shell, navigation })
  const attachments = useFileDrafts({ shell, overlays, view, compose, navigation })
  const commands = useCommandShortcut({ shell, overlays, openSettings: navigation.openSettings })
  const packList = usePackDirectory({ shell, feed, navigation })
  useBuildArrival({ setup, navigation, packList })
  const actions = useActions({ shell, overlays, compose, feed, navigation })
  const sittings = useCouncilRoom({ shell, overlays, view, actions })
  const room = groupRoomState({ shell })
  const talk = chatEvents({ shell, compose })
  const work = chatRounds({ shell, talk })
  const lineup = chatTimelineEntries({ shell, talk, work })
  const folding = foldHandoffs({ shell, talk, work, lineup })
  const lanes = useOperatorLanes({ view, talk, work, lineup, folding })
  const pages = historyWindow({ shell, view, feed, talk, lineup, folding, lanes })
  const upcoming = upcomingWork({ shell, talk, work, lineup })
  const agentApps = useChatApps({ shell, overlays, compose, navigation, actions, talk })
  const forwarding = useForwarding({ shell, overlays, view, compose, actions, talk })
  const paging = useTranscriptHistory({ shell, view, feed, talk, lineup, folding, pages })
  useTranscriptScroll({ shell, view, feed, sittings, talk, folding, lanes, pages, paging })
  const drafting = useComposer({ shell, overlays, view, compose, attachments, sittings, agentApps })
  const visiting = useVisits({ shell, gate, view, navigation, agentApps })
  const archives = useTaskArchive({ shell, talk, folding, visiting })
  const sender = useSendMessage({ shell, view, compose, feed, attachments, actions, room, talk, agentApps })
  const models = useConversationModel({ shell, view, feed, navigation, talk })
  const forms = useModalForm({ shell, overlays, compose, feed, navigation, packList, actions })
  const progress = chatStatus({ shell, talk, work, lineup, folding, lanes })
  const decisions = decisionCards({ shell, view, feed, navigation, actions, talk })
  const relays = relayRecovery({ shell, actions })
  const presentation = packPresentation({ shell, feed, setup })
  const { connecting, packChat, packColor, openingFailure, desktopNotifications } = presentation
  const { onboard, setOnboardCheck } = setup
  const { page, agent, ch, group, details, drawer, pack, data, packs, closeTools, active, centerAccess, canAdminister, E, Page, agents } = shell
  const { apps, appView } = agentApps
  const { leftMenus } = menus
  const { councilPanelOpen } = sittings
  const { groupPanelOpen } = room
  const { appRoot } = root
  const { goWorkspace, selectPack, nav } = navigation
  const { pickerPack, setPickerPack, reviewTask, setReviewTask } = overlays
  const { act } = actions
  const { directory } = packList
  const { openCenterChat, openWorkshop } = links
  const { checkCenterAccess } = gate
  const { maintenance, setPackFailure, refresh } = feed
  const { messageActions } = forwarding
  const { dropping, fileTarget } = attachments
  const { droppingToChat } = drafting
  // Chief’s chat and the live feed share the page.
  const feedBeside = pack === commandCenterPack && centerAccess.chief && page === 'Chats' && !!agent && !!ch && !ch.peer && !group
  return (
    <>
    {connecting && <ConnectModel model={onboard?.stage === 'connect' ? onboard.model : undefined} recheck={() => setOnboardCheck(value => value + 1)} />}
    <OpenItemContext.Provider value={page==='Chats' && agent && !ch?.peer && !group && !details ? apps.openItem : null}>
    <div className={onboard?.stage === 'alpha' ? 'pack-shell onboarding-focus' : 'pack-shell'} data-pack-chat={packChat || undefined} data-mobile-nav-open={phoneMenu.open || undefined} onClick={phoneMenu.choose}
      style={{...(onboard?.stage === 'alpha' ? {} : leftMenus.style), ...packColorStyle(packColor), ...(packChat ? packChatStyle(packColor) : {})}} inert={connecting}>
      {phoneMenu.open && <button type="button" className="mobile-nav-backdrop" aria-label="Close navigation" onClick={phoneMenu.close} />}
      <PackSwitcher shell={shell} gate={gate} menus={menus} navigation={navigation} links={links} packList={packList} />
    <div className={page === 'Command Center' ? 'app command-center-home' : details || shell.sidePanel || councilPanelOpen || groupPanelOpen || apps.current?.placement==='side' ? 'app with-details' : feedBeside ? 'app with-feed' : 'app'} data-center={feedBeside ? centerView : undefined} ref={appRoot}>
      {page !== 'Command Center' && <PackRail shell={shell} pins={pins} issues={issues} overlays={overlays} menus={menus} navigation={navigation} wolfChat={wolfChat} attachments={attachments} commands={commands} actions={actions} paging={paging} />}
      {drawer && <WorkspaceDrawer mode={drawer} page={page} pack={pack} admin={canAdminister}
        current={data?.pack ?? packs.find(p => p.id === pack)}
        close={closeTools} select={goWorkspace}/>}
      {pickerPack && pickerPack===pack && data && <LoadGuard what="The icon picker" close={()=>setPickerPack('')}><PackIconPicker current={data.pack.icon}
        packName={data.pack.name} close={()=>setPickerPack('')} save={async icon=>{
          if(active.current!==pickerPack)return false
          const saved=await act('packIcon',{pack:pickerPack,icon});if(saved)await directory();return !!saved
        }}/></LoadGuard>}
      {feedBeside && <>
        <CommandCenter openChat={openCenterChat} canOpenChief={()=>checkCenterAccess(true)} openPack={id=>selectPack(id,'switcher')} canUseChief
          chat={{name: agent.name, ask: text => { setCenterView('chat'); compose.addPreviewToDraft(text) }}}/>
        <div className="center-switch" role="group" aria-label="Command Center view">
          <button type="button" aria-pressed={centerView==='feed'} onClick={()=>setCenterView('feed')}>Live</button>
          <button type="button" aria-pressed={centerView==='chat'} onClick={()=>setCenterView('chat')}>{agent.name}</button>
        </div>
      </>}
      <main>
        <TitleBar shell={shell} view={view} navigation={navigation} links={links} sittings={sittings} room={room} visiting={visiting} models={models} manageApps={agentApps.manageApps} presentation={presentation} phoneMenu={phoneMenu} />
        <CouncilHeader shell={shell} overlays={overlays} compose={compose} navigation={navigation} actions={actions} sittings={sittings} />
        <PackNotices shell={shell} compose={compose} feed={feed} actions={actions} sender={sender} presentation={presentation} />
        {(pack === commandCenterPack && !centerAccess.chief) || (page === 'Command Center' && !centerAccess.home) ? null :
          page === 'Command Center' ? <CommandCenter key={String(centerAccess.chief)} openChat={openCenterChat} canOpenChief={()=>checkCenterAccess(true)} openPack={id=>selectPack(id,'switcher')} canUseChief={centerAccess.chief}/> : page === 'Workshop setup' ? <WorkshopSetup packs={packs} open={()=>{void openWorkshop().then(directory).catch(e=>E(e.message))}} cancel={()=>Page('Chats')}/> : !pack ? (
          <WelcomePage shell={shell} setup={setup} navigation={navigation} actions={actions} />
        ) : !data ? (
          <DenGate name={pack === commandCenterPack ? 'Chief chat' : packs.find(p => p.id === pack)?.name ?? 'your Pack'}
            maintenance={maintenance} failed={!!openingFailure}
            status={openingFailure ?? 'Loading Pack data…'}>
            {openingFailure && <Button onClick={() => { E(''); setPackFailure(undefined); void refresh(false, true) }}>Try again</Button>}
          </DenGate>
        ) : page === 'Pack notifications' ? (
          <div className="panel pack-notifications-panel">
            <PackNotifications key={pack} pack={pack} data={data} agents={agents} desktop={desktopNotifications} maintenance={maintenance} open={nav} refresh={refresh} />
          </div>
        ) : page === 'Chats' ? (
          <ChatPage shell={shell} gate={gate} issues={issues} overlays={overlays} view={view} compose={compose} navigation={navigation} links={links} pointing={pointing} attachments={attachments} actions={actions} sittings={sittings} room={room} talk={talk} work={work} lineup={lineup} folding={folding} lanes={lanes} pages={pages} upcoming={upcoming} agentApps={agentApps} forwarding={forwarding} paging={paging} drafting={drafting} sender={sender} progress={progress} decisions={decisions} relays={relays} data={data} />
        ) : null}
        <WorkspacePages shell={shell} issues={issues} overlays={overlays} compose={compose} feed={feed} navigation={navigation} links={links} packList={packList} actions={actions} talk={talk} agentApps={agentApps} visiting={visiting} archives={archives} presentation={presentation} />
        <BuilderPanels shell={shell} builders={builders} feed={feed} navigation={navigation} />
      </main>
      {reviewTask && <ReviewExecution pack={pack} task={reviewTask} close={()=>setReviewTask('')} openWorkshop={()=>{setReviewTask('');void openWorkshop(true).catch(e=>E(e.message))}}/>}
      {apps.current && apps.current.placement!=='inline' && appView}
      <SidePanels shell={shell} root={root} overlays={overlays} feed={feed} view={view} compose={compose} navigation={navigation} links={links} actions={actions} sittings={sittings} room={room} agentApps={agentApps} models={models} decisions={decisions} />
      {messageActions.actions}
      <Browse pack={pack} packName={data?.pack.name ?? 'this Pack'} agents={agents.map((a) => ({ id: String(a.id), name: String(a.name) }))} />
      <WorkspaceDialogs shell={shell} overlays={overlays} navigation={navigation} actions={actions} agentApps={agentApps} models={models} />
      <MacWindowDialog shell={shell} view={view} compose={compose} navigation={navigation} />
      <ModalForm shell={shell} overlays={overlays} setup={setup} navigation={navigation} forms={forms} />
            <Launchers shell={shell} issues={issues} overlays={overlays} feed={feed} project={project} navigation={navigation} links={links} attachments={attachments} actions={actions} />
      <QuickAgents shell={shell} pins={pins} overlays={overlays} feed={feed} project={project} navigation={navigation} wolfChat={wolfChat} links={links} pointing={pointing} forwarding={forwarding} />
      {dropping && !fileTarget && !droppingToChat && <DropHint credential={dropping === 'credential'} />}
    </div>
    </div></OpenItemContext.Provider>
    </>
  )
}
createRoot(document.getElementById('root')!).render(<WindowGuard><ServerConnectionGate><App /></ServerConnectionGate></WindowGuard>)
