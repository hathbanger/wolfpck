import { readSnapshotTranscript, restoreSnapshotTranscript, type SnapshotTranscript } from './snapshot-transcript'
import { addHistoryPage, mergeSnapshotHistory, olderHistoryCursor, retainSnapshotHistory, type PackHistory } from './snapshot-history'
import { applySyncDelta, syncedRecently } from './snapshot-sync'
import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { councilTitle } from '../runtime/council-title.ts'
import { sidebarCouncils } from './sidebar-councils'
import { CouncilDetails, CouncilWelcome, councilOutputStatus } from './CouncilDetails'
import { defaultCouncilSettings } from '../runtime/council-settings'
import { CommandCenter } from './CommandCenter'
import { commandCenterPack } from '../runtime/command-center-id'
import { browser, serverUnreachableMessage, type DesktopNavigation } from './api'
import { deploymentDrainMessage } from '../runtime/deployment-maintenance'
import { assignmentAnswerNotice } from './assignment-answer'
import { BrowserSession } from './BrowserSession'
import { MergeReceipts, ReceiptLine, UpNext } from './Orchestration'
import { OperatorLane } from './OperatorLane'
import { operatorLaneLabel, operatorLanes, operatorUpdate, operatorWork } from './operator-lane'
import { latestFollowUps } from './work-follow-ups'
import { receiptInsertionIndex } from './receipt-position'
import type { OrchestrationReceipt, ReceiptTarget, UpcomingWork } from '../runtime/orchestration-receipts'
import { startVisibleInterval } from './visible-interval'
import { startBackoffPoll } from './backoff'
import { LiveMessage } from './LiveMessage'
import { IssueBatchCard, IssueQueue, PackResidentPanel } from './PackOperations'
import { QuickAgent, type AgentMessageLink, type PointSelection } from './QuickAgent'
import { pinnedWolfChats, readWolfPins, saveWolfPins, toggleWolfPin } from './pinned-wolves'
import { ChiefForward } from './ChiefForward'
import { ActivityPhrase, ConversationTask, ConversationTaskHistory, DeliveryStatus, SentCheck } from './ConversationTask'
import { TaskThinking } from './TaskThinking'
import { atTranscriptEnd, transcriptFollower, watchTranscriptGeometry, followsAfterScroll, watchTranscriptMotion, captureReadingPosition, restoreReadingPosition, type ReadingPosition } from './transcript-scroll'
import { openOwnerInputs, ownerInput, ownerInputRevision, setOwnerInput } from './owner-inputs'
import { reserveComposerSend } from './composer-send'
import { RepositoryIssues, useIssueRemote } from './RepositoryIssues'
import { WorkshopSetup } from './WorkshopSetup'
import { HomebaseAuditor } from './HomebaseAuditor'
import { DependencyWatch } from './DependencyWatch'
import type { AuditTarget } from '../runtime/workshop/homebase-audit'
import { CodingResult } from './CodingTools'
import { CouncilSearchActivity } from './CouncilSearchActivity'
import './pack-inbox.css'
import { Routines } from './Routines'
import { TaskInbox } from './TaskInbox'
import { PackNotifications } from './PackNotifications'
import { RoutineNotice } from './RoutineNotice'
import { DossierUpdate } from './DossierUpdate'
import { ReplyActions } from './ReplyActions'
import { Improvements } from './agent-apps/Improvements'
import { ReviewExecution } from './ReviewExecution'
import './workshop.css'
import { ChatReply } from './ChatReply'
import { GithubActivity } from './GithubActivity'
import { LiveBabysitter } from './LiveBabysitter'
import { quoteSnippet } from './reply-preview'
import { WorkHandoff } from './WorkHandoff'
import { TeamConsultation, type SpecialistContact } from './TeamConsultation'
import { NewAgent, type BuilderPhase } from './NewAgent'
import { AgentProfilePreview } from './AgentProfilePreview'
import { PackDashboard } from './PackDashboard'
import { CreateGroup } from './CreateGroup'
import { CouncilVerdict } from './CouncilVerdict'
import { CouncilWatchLinks } from './CouncilWatchLinks'
import { SeatInterviews } from './SeatInterviews'
import { CouncilAnswer, CouncilDocket, CouncilHearingNote, CouncilInvite, CouncilRuling } from './CouncilHearing'
import { CouncilAssessments, CouncilBar, CouncilBench, CouncilPosition, CouncilReport, CouncilResults, CouncilSitting, CouncilStreams, CouncilTimeline, CreateCouncil, voice } from './Council'
import { hasCouncilResults } from './council-results'
import { displayTime } from './display-time'
import { RecommendedTeam } from './RecommendedTeam'
import { WorkspaceFields } from './PackWorkspace'
import { FirstRunChecklist } from './FirstRunChecklist'
import { ConnectModel } from './Onboarding'
import type { FirstRunState } from '../runtime/first-run'
import { EditPack, type PackDraft } from './EditPack'
import { restoreAppearance, Settings } from './Settings'
import { ServerConnection, ServerConnectionGate, useConnection, useRecheckConnection } from './ServerConnection'
import { chiefAccessFeedback, commandCenterAccess } from './command-center-access'
import { WorkspaceDrawer } from './WorkspaceDrawer'
import { packChatStyle, packColorStyle } from './appearance'
import { PacksColumn } from './PacksColumn'
import { useLeftMenuLayout } from './LeftMenuResize'
import { Runbooks } from './Runbooks'
import { ChiefProjectPicker, isProjectShelf, type ProjectShelf } from './ChiefProjectPicker'
import { packOpeningFailure } from './pack-opening'
import { DenGate } from './DenGate'
import './den-gate.css'
import { Toolkit } from './Toolkit'
import { relayPermission } from '../runtime/relay-memory'
import { NoteSources } from './NoteSources'
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { DocumentReview } from './DocumentReview'
import { projectDocumentDraft } from './project-document-draft'
import { ProjectDocsBrowser } from './ProjectDocs'
import { ProjectLibrary } from './ProjectLibrary'
import { KnowledgeVault } from './KnowledgeVault'
import { AgentDetails } from './AgentDetails'
import { OpenItemContext } from './EvidenceLink'
import { ItemDrawer } from './agent-apps/ItemDrawer'
import { AppLauncher, AppsWorkspace } from './agent-apps/AppsWorkspace'
import { AgentAppView } from './agent-apps/AgentAppView'
import { Builders } from './agent-apps/Builders'
import { useAgentApps } from './agent-apps/useAgentApps'
import './agent-apps.css'
import { pastedMessage } from './pasted-message'
import { useMessageActions } from './useMessageActions'
import { createRoot } from 'react-dom/client'
import { api, Card, type Row } from './cards'
import { legacyAccountError, canRetryAccountError } from '../runtime/account-errors'
import { Button } from './Button'
import { ModelPicker, sourceName, type ModelSelection } from './ModelPicker'
import { Rail, Face, Popover, Dialog } from './Chrome'
import { GroupRoomDetails } from './GroupRoom'
import { groupChatIdentity } from './sidebar-group-chats'
import { liveMessageSlot } from './live-message-slot'
import { duplicateSignInNotices } from './chat-notices'
import { GroupChatIcon } from './GroupChatIcon'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ArrowLeft,
  Bookmark,
  ChevronDown,
  Images,
  MessageCircle,
  ImagePlus,
  Paperclip,
  MousePointer2,
  AppWindow,
  KeyRound,
  FilePenLine,
  Flag,
  Plus,
  Cpu,
  Folder,
  Wrench,
  PanelRight,
  Landmark,
  Reply,
  X,
} from 'lucide-react'
import { visitDirection, visitHistory } from './visit-history'
import { startWolfMotion } from './wolf-motion'
import './style.css'
import './pack-home.css'
import './interactions.css'
import './responsive.css'
import './chat-dock.css'
import { CommandPalette } from './CommandPalette'
import { InviteTeammate } from './InviteTeammate'
import {
  ChatAttachments,
  DraftAttachments,
  attachmentProblem,
  encodeAttachments,
  designFiles,
  DropHint,
  UploadSheet,
  useFileDrop,
} from './FileUploads'
import { attachmentTypes } from '../runtime/upload-types'
const PackIconPicker = React.lazy(()=>import('./PackIconPicker'))
const starterModel = { provider: 'ollama', model: 'llama3.2:3b' }
type AgentBuilderSession = {
  packName: string
  homebase: string
  initial: ModelSelection
  portraitIndex: number
  returnTo: { page: string; section: string }
  phase: BuilderPhase
  name: string
}
const builderStatus = {
  empty: '',
  draft: 'Profile draft in progress',
  working: 'Designing an agent',
  saving: 'Adding agent to Pack',
  ready: 'Agent profile ready to review',
  error: 'Agent builder needs attention',
}
function lastNewModel():ModelSelection {
  try {const saved=JSON.parse(localStorage.getItem('last-new-agent-model')||'null');if(typeof saved?.provider==='string'&&typeof saved.model==='string')return saved}catch{}
  return starterModel
}
function App() {
  const connection = useConnection()
  const recheckConnection = useRecheckConnection()
  const centerAccess = commandCenterAccess(connection, !!recheckConnection)
  const currentCenterAccess = useRef(centerAccess)
  currentCenterAccess.current = centerAccess
  const checkingCenter = useRef(false)
  const lastOrdinaryPack = useRef('')
  async function checkCenterAccess(chief = false) {
    let access = currentCenterAccess.current
    if (recheckConnection) {
      try { access = commandCenterAccess(await recheckConnection(), true) }
      catch { access = commandCenterAccess({ state: 'connected' }, true) }
    }
    if (!access.home || (chief && !access.chief)) {
      E(access.feedback || chiefAccessFeedback)
      return false
    }
    return true
  }
  async function enterCenter(enter: () => void, chief = false) {
    if (checkingCenter.current) return
    checkingCenter.current = true
    const origin = { pack, page, thread }
    try {
      if (await checkCenterAccess(chief) &&
          route.current.pack === origin.pack && route.current.page === origin.page && route.current.thread === origin.thread) {
        E(''); enter()
      }
    } finally { checkingCenter.current = false }
  }
  // Paired clients report their device role; the server still authorizes creation.
  const canCreatePack = !connection.role || connection.role === 'operator' || connection.role === 'admin'
  const appRoot = useRef<HTMLDivElement>(null)
  useEffect(() => startWolfMotion(appRoot.current!), [])
  useEffect(restoreAppearance, [])
  const creatingPack = useRef(false)
  const [packPending, setPackPending] = useState(false)
  const packDrafts = useRef(new Map<string, PackDraft>())
  async function openVault(scope: 'global' | 'pack') {
    try {
      if (!api.openVault) throw Error('Restart Wolfpack to open the new biometric vaults.')
      await api.openVault(scope, scope === 'pack' ? pack : undefined)
    } catch (error) {
      E((error as Error).message)
    }
  }
  const [drawer,setDrawer]=useState<'pack'|'tools'|null>(null)
  const [pickerPack,setPickerPack]=useState('')
  const [decisionId,setDecisionId]=useState('')
  const [destination,setDestination]=useState({page:'',section:'',key:0})
  const [projectChoice, setProjectChoice] = useState<{ page: ProjectShelf; section: string; thread: string; from: string }>()
  const activeProjectChoice = useRef(projectChoice)
  const [chiefReturn, setChiefReturn] = useState<{ pack: string; thread: string }>()
  function closeProjectChoice() {
    activeProjectChoice.current = undefined
    setProjectChoice(undefined)
  }
  const [agentBuilders, setAgentBuilders] = useState<Record<string, AgentBuilderSession>>({})
  const builderOrigin = useRef({pack:'', page:'Chats', section:''})
  function goWorkspace(next:string, section='') {
    if (pack === commandCenterPack && isProjectShelf(next)) {
      if (!currentCenterAccess.current.chief || !thread) return
      const choice = { page: next, section, thread, from: page }
      activeProjectChoice.current = choice
      setProjectChoice(choice)
      return
    }
    if (next === 'Add agent' && page !== 'Add agent') {
      builderOrigin.current = {pack, page, section:destination.page === page ? destination.section : ''}
    }
    if(next==='Apps' && (!thread||ch?.peer||group))T(data?.threads.find((t:Row)=>!t.peer&&!t.surface&&!data.groups.some((g:Row)=>g.id===t.id))?.id??'')
    if (next === 'Chats' && ch?.peer) {
      const personal = previous.current.findLast(location =>
        location.pack === pack && data?.threads.some((t: Row) => t.id === location.thread && !t.peer && !t.surface))
      T(personal?.thread ?? (origin || undefined)?.id ?? data?.threads.find((t: Row) => !t.peer && !t.surface)?.id ?? '')
    }
    previous.current = []
    setDestination(d => ({page:next, section, key: d.key + 1}))
    Page(next)
  }
  const closeTools = useCallback(() => setDrawer(null), [])
  const [inspected, setInspected] = useState('')
  const [councilDetailsTab, setCouncilDetailsTab] = useState<'Setup' | 'Issue output'>('Setup')
  const resumedCredential = useRef('')
  const consultCommand = useRef('')
  const [removing, setRemoving] = useState<Row | null>(null)
  const [confirmingRemoval, setConfirmingRemoval] = useState(false)
  const [consultDraft, setConsultDraft] = useState<Row | null>(null)
  function askTeammate(source?: Row) {
    consultCommand.current = source?.id ?? crypto.randomUUID()
    setConsultDraft(source?.body.draft ?? null)
    E('')
    M('Ask a teammate')
  }
  const [packs, setPacks] = useState<Row[]>([]),
    [pack, P] = useState(''),
    [data, D] = useState<PackSnapshotView | null>(null),
    [thread, T] = useState(''),
    [page, Page] = useState(() => centerAccess.home ? 'Command Center' : 'Chats'),
    [modal, setModal] = useState(''),
    [err, E] = useState(''),
    [draft, S] = useState(''),
    [fresh, F] = useState(false),
    [keyChecks, setKeyChecks] = useState<Record<string, string>>({})
  const [pinsByPack, setPinsByPack] = useState(() => new Map<string, string[]>())
  const savedPins = React.useMemo(() => pack && !browser ? readWolfPins(pack) : [], [pack, browser])
  const canPinWolves = !browser && !!pack && pack !== commandCenterPack && data?.pack.id === pack
  const wolfPins = pinsByPack.get(pack) ?? savedPins
  const pinnedWolves = canPinWolves ? pinnedWolfChats(data, pack, wolfPins) : []
  function togglePin(id: string) {
    if (!canPinWolves || !data?.agents.some((agent: Row) => agent.id === id)) return
    const next = toggleWolfPin(wolfPins, id)
    saveWolfPins(pack, next)
    setPinsByPack(current => new Map(current).set(pack, next))
  }
  const builderOnScreen = useRef('')
  useLayoutEffect(() => {
    builderOnScreen.current = page === 'Add agent' && data ? pack : ''
  }, [page, pack, !!data])
  useEffect(() => {
    if (page !== 'Add agent' || !pack || !data || agentBuilders[pack]) return
    const origin = builderOrigin.current
    setAgentBuilders(all => all[pack] ? all : {...all, [pack]:{
      packName:data.pack.name,
      homebase:data.pack.workspace.homebase,
      initial:data.lastAgentModel ?? lastNewModel(),
      portraitIndex:data.nextPortraitIndex,
      returnTo:origin.pack === pack ? {page:origin.page,section:origin.section} : {page:'Chats',section:''},
      phase:'empty',
      name:'',
    }})
  }, [page, pack, data, agentBuilders[pack]])
  const builderProgress = useCallback((id: string, phase: BuilderPhase, name: string) => {
    setAgentBuilders(all => {
      const session = all[id]
      if (!session || (session.phase === phase && session.name === name)) return all
      return {...all,[id]:{...session,phase,name}}
    })
  }, [])
  function removeBuilder(id: string) {
    setAgentBuilders(all => {
      const next = {...all}
      delete next[id]
      return next
    })
  }
  const issueSource = useIssueRemote(pack,data?.pack.workspace.homebase ?? '')
  type Location = {pack:string;page:string;thread:string;drawer:typeof drawer;inspected:string;focus:HTMLElement|null}
  const previous = useRef<Location[]>([])
  function M(name:string, section = '') {
    if (name === 'Register executable' || modal === 'Register executable') E('')
    if(name==='Add agent') {
      if(page==='Add agent')return
      setModal('');closeTools();goWorkspace('Add agent', section)
    } else setModal(name)
  }
  const [reviewTask,setReviewTask]=useState('')
  const [palette, setPalette] = useState(false)
  const [inviting, setInviting] = useState(false)
  const [pointSelection, setPointSelection] = useState<PointSelection>()
  const [uploads, setUploads] = useState<File[] | null>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  type AttachmentIntent = { caption: string; fresh: boolean; selection: string[] | null; rejected?: boolean }
  type FileBatch = { key: string; files: File[]; pending?: AttachmentIntent | null }
  type SavedFiles = { key: string; files: Awaited<ReturnType<typeof encodeAttachments>>; pending: AttachmentIntent | null }
  const [fileDrafts, setFileDrafts] = useState<Record<string, FileBatch | null>>({})
  const [fileChanging, setFileChanging] = useState<string[]>([])
  const changingFiles = useRef(new Set<string>())
  const [fileReadError, setFileReadError] = useState('')
  const [fileStageErrors, setFileStageErrors] = useState<Record<string, string>>({})
  const [sendingFiles, setSendingFiles] = useState<string[]>([])
  const [sendingMessages, setSendingMessages] = useState<Record<string, string>>({})
  const [sendingTexts, setSendingTexts] = useState<Record<string, { thread: string; text: string; at: number }>>({})
  const [sentMessages, setSentMessages] = useState<Set<string>>(() => new Set())
  const draftScope = pack + '/' + thread
  const loadedDraftScope = useRef('')
  const [replyDrafts, setReplyDrafts] = useState<Record<string, Row | undefined>>({})
  const replyDraft = replyDrafts[draftScope]
  const setReplyDraft = (message?: Row) => setReplyDrafts(drafts => ({ ...drafts, [draftScope]: message }))
  const fileBatch = fileDrafts[draftScope]
  const pendingFile = fileBatch?.pending
  const keepsFiles = (id: string) => !browser && !data?.groups.some((g: Row) => g.id === id) &&
    !data?.councils?.some((c: Row) => c.id === id) && data?.threads.some((t: Row) => t.id === id && !t.peer && !t.surface)
  const durableFiles = keepsFiles(thread)
  const filesLoading = durableFiles && fileBatch === undefined
  async function fileStorage(action: string, destination: string, args: Row = {}) {
    return api.command('composerFileDraft', { pack, thread: destination, action, ...args })
  }
  function restoreFiles(scope: string, saved: SavedFiles | null) {
    const restored = saved && { ...saved, files: saved.files.map(({ name, bytes }) =>
      new File([Uint8Array.from(atob(bytes), byte => byte.charCodeAt(0))], name)) }
    setFileDrafts(all => ({ ...all, [scope]: restored }))
  }
  useEffect(() => {
    if (!filesLoading) return
    let live = true
    setFileReadError('')
    void fileStorage('read', thread).then(saved => {
      if (live) restoreFiles(draftScope, saved)
    }).catch(error => { if (live) setFileReadError(error.message) })
    return () => { live = false }
  }, [filesLoading, draftScope])
  async function stageFiles(destination: string, files: File[]) {
    const scope = pack + '/' + destination
    if (changingFiles.current.has(scope) || sending.current.has(destination)) return
    if (fileDrafts[scope]?.pending) { E('Retry the unconfirmed attachment before changing it.'); return }
    if (!keepsFiles(destination)) {
      setFileDrafts(all => ({ ...all, [scope]: files.length ? { key: crypto.randomUUID(), files } : null }))
      return
    }
    changingFiles.current.add(scope)
    setFileChanging(scopes => [...scopes, scope])
    try {
      const saved = await fileStorage('stage', destination, {
        key: fileDrafts[scope]?.key ?? null, files: await encodeAttachments(files),
      })
      restoreFiles(scope, saved)
      setFileStageErrors(errors => ({ ...errors, [scope]: '' }))
    } catch (error) {
      setFileStageErrors(errors => ({ ...errors, [scope]: (error as Error).message }))
    } finally {
      changingFiles.current.delete(scope)
      setFileChanging(scopes => scopes.filter(id => id !== scope))
    }
  }
  function receiveFiles(files: File[], wolfThread?: string) {
    if (!data?.threads.length) {
      E('Create a Pack with an agent to attach files.')
      return
    }
    const dialogOpen = document.querySelector('dialog[open]:not(.command-shell)')
    if (wolfThread && (dialogOpen || active.current !== pack || !data.threads.some((t: Row) => t.id === wolfThread))) return
    setPalette(false)
    if (!wolfThread && (page !== 'Chats' || !thread || !composer.current || dialogOpen)) {
      setUploads(files)
      return
    }
    const destination = wolfThread ?? thread
    const scope = pack + '/' + destination
    if (sending.current.has(destination)) { E('Wait for this message to finish sending.'); return }
    const combined = [...(fileDrafts[scope]?.files ?? []), ...files]
    const problem = attachmentProblem(combined)
    if (problem) { E(problem); return }
    E('')
    void stageFiles(destination, combined)
    if (wolfThread && (page !== 'Chats' || thread !== destination)) nav(destination)
    requestAnimationFrame(() => {
      if (composer.current?.dataset.thread === destination) composer.current.focus({ preventScroll: true })
    })
  }
  function removeFile(index: number) {
    if (fileBatch) void stageFiles(thread, fileBatch.files.filter((_, i) => i !== index))
  }
  const { dropping, fileTarget } = useFileDrop(receiveFiles, E)
  function showCommands() {
    closeTools()
    document
      .querySelectorAll<HTMLDetailsElement>('details.popover[open]')
      .forEach((el) => {
        el.open = false
      })
    setPalette(true)
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        e.key.toLowerCase() !== 'k' ||
        !(e.metaKey || e.ctrlKey) ||
        e.shiftKey ||
        e.altKey ||
        e.isComposing ||
        e.repeat
      )
        return
      if (document.querySelector('dialog[open]:not(.command-shell)')) return
      e.preventDefault()
      if (document.querySelector('dialog.command-shell[open]'))
        setPalette(false)
      else showCommands()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  const active = useRef(''),
    request = useRef(0),
    lastRev = useRef<number | undefined>(undefined),
    transcript = useRef<SnapshotTranscript | undefined>(undefined),
    rawSnapshot = useRef<PackSnapshotView | undefined>(undefined),
    windowAt = useRef(0),
    windowPack = useRef(''),
    syncFollowUp = useRef<number | undefined>(undefined),
    histories = useRef(new Map<string, PackHistory>()),
    historyLoads = useRef(new Set<string>()),
    scroll = useRef<HTMLDivElement>(null),
    positions = useRef<Record<string, ReadingPosition & { leftAt: number }>>({}),
    panelReading = useRef<{ viewport: HTMLDivElement; position: ReadingPosition; atEnd: boolean } | undefined>(undefined),
    follow = useRef(true),
    previousTop = useRef(0),
    displayed = useRef(''),
    sending = useRef(new Set<string>()),
    composer = useRef<HTMLTextAreaElement>(null)
  const [loading, H] = useState(true)
  const localSetup = !browser && (connection.state === 'embedded' || connection.state === 'managed')
  const [firstRunHomebase, setFirstRunHomebase] = useState('')
  const [onboard, setOnboard] = useState<FirstRunState>()
  const [onboardCheck, setOnboardCheck] = useState(0)
  const [onboardTarget, setOnboardTarget] = useState<{ pack: string; thread?: string }>()
  const onboarding = useRef(false)
  useEffect(() => {
    if (!localSetup) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let waits = 0
    const check = async () => {
      try {
        const next = await api.command('firstRun') as FirstRunState
        if (!live) return
        if (next.stage === 'alpha' && !onboarding.current) {
          const alpha = await api.command('workshopAlpha') as { pack: string; thread: string }
          if (!live) return
          onboarding.current = true
          setOnboardTarget({ pack: alpha.pack, thread: alpha.thread })
        }
        if (next.stage === 'done' && onboarding.current && !next.thread && waits++ < 10) {
          timer = setTimeout(check, 3000)
          return
        }
        if (next.stage === 'done' && onboarding.current) {
          onboarding.current = false
          if (next.pack) setOnboardTarget({ pack: next.pack, thread: next.thread })
        }
        setOnboard(next)
        if (next.stage !== 'done') timer = setTimeout(check, 3000)
      } catch {
        if (!live) return
        setOnboard(current => current ?? { stage: 'done' })
        if (onboarding.current) timer = setTimeout(check, 5000)
      }
    }
    void check()
    return () => { live = false; clearTimeout(timer) }
  }, [localSetup, onboardCheck])

  const leftMenus = useLeftMenuLayout()
  const [transcriptMotion] = useState(transcriptFollower)
  const jumpPending = useRef(false)
  const [historyStarts, setHistoryStarts] = useState<Record<string, string>>({})
  const [taskArchive, setTaskArchive] = useState<{ pack: string; tasks: Row[]; roots: Row[]; replied: string[] }>()
  const [chatJump, setChatJump] = useState<{ key: string; event: string }>()
  const chatNavigation = useRef(0)
  const wolfFocus = useRef<{ pack: string; thread: string; navigation: number } | undefined>(undefined)
  const prependReading = useRef<ReadingPosition | undefined>(undefined)
  const historyKey = pack + ':' + thread
  // The running card moves from the dock into the transcript on completion.
  // Keep the owner's expansion attached to the task across that move.
  const [expandedActivities, setExpandedActivities] = useState<Set<string>>(() => new Set())
  function activityExpansion(task: string) {
    const key = pack + ':' + task
    return {
      expanded: expandedActivities.has(key),
      setExpanded: (expanded: boolean) => setExpandedActivities(previous => {
        const next = new Set(previous)
        if (expanded) next.add(key)
        else next.delete(key)
        return next
      }),
    }
  }

  const route = useRef({ pack, page, thread })
  route.current = { pack, page, thread }
  const [followingLatest, setFollowingLatest] = useState(true)
  const [jumpingToLatest, setJumpingToLatest] = useState(false)
  function clearTranscriptJump() {
    if (!jumpPending.current) return
    jumpPending.current = false
    setJumpingToLatest(false)
  }
  function setTranscriptFollow(value: boolean) {
    follow.current = value
    setFollowingLatest(value)
    if (!value) {
      transcriptMotion.stop()
      clearTranscriptJump()
    }
  }
  const [verdict, setVerdict] = useState('')
  const [invite, setInvite] = useState<Row>()
  const [watchLinks, setWatchLinks] = useState('')
  const [packFailure, setPackFailure] = useState<{ pack: string; message: string }>()
  const [maintenance, setMaintenance] = useState(false)
  const recoveringMaintenance = useRef(false)
  const snapshotError = useRef('')
  function selectPack(id: string, from?: 'switcher' | 'initial', resume?: DesktopNavigation & { section?: string }) {
    chatNavigation.current++
    setChatJump(undefined)
    closeProjectChoice()
    setChiefReturn(undefined)
    if (resume?.maintenance) {
      recoveringMaintenance.current = true
      setMaintenance(true)
    }
    if (id !== commandCenterPack) lastOrdinaryPack.current = id
    snapshotError.current = ''
    previous.current=[];setModal('');setReviewTask('');E('');setPackFailure(undefined)
    if (!from) closeTools()
    setPickerPack(''); setDestination({page:resume?.page ?? '',section:resume?.section ?? '',key:0})
    active.current = id
    lastRev.current = undefined
    transcript.current = undefined
    rawSnapshot.current = undefined
    histories.current.delete(id)
    D(null)
    setUploads(null)
    P(id)
    T(resume?.thread ?? '')
    setInspected('')
    Page(current=>resume?.page ?? (from==='initial' && current==='Command Center' ? current : from==='switcher' ? 'Dashboard' : 'Chats'))
    localStorage.setItem('pack', id)
    void refresh(false, true)
  }
  const returnToChief = chiefReturn?.pack === pack && centerAccess.chief ? () => {
    void enterCenter(() => openCenterChat({ pack: commandCenterPack, thread: chiefReturn.thread }), true)
  } : undefined
  async function openChiefProject(id: string) {
    const choice = activeProjectChoice.current
    if (!choice || id === commandCenterPack || !await checkCenterAccess(true)) return
    if (activeProjectChoice.current !== choice || active.current !== commandCenterPack ||
        route.current.page !== choice.from || route.current.thread !== choice.thread) return
    selectPack(id, undefined, { pack: id, page: choice.page, section: choice.section, thread: '', maintenance: false })
    setChiefReturn({ pack: id, thread: choice.thread })
  }
  useLayoutEffect(() => {
    if (!pack || pack !== active.current || (pack === commandCenterPack && !centerAccess.chief)) return
    // Commit before painting. Chromium may lose recent localStorage writes
    // when Desktop is killed without a close event.
    try {
      const restorable = ['Chats', 'Dashboard', 'Pack notifications', 'Command Center', 'Issues'].includes(page)
      const rememberPack = pack !== commandCenterPack && restorable && data?.pack.id === pack &&
        (!thread || data.threads.some((candidate: Row) => candidate.id === thread))
      api.maintenanceStorage?.('saveNavigation', { pack, thread, maintenance, page: restorable ? page : 'Chats', rememberPack })
    } catch (error) { E((error as Error).message) }
  }, [pack, page, thread, maintenance, centerAccess.chief, data?.pack.id])
  useEffect(() => api.onPointSelection?.(result => {
    // The picker carries the Pack and personal thread from its launch, not its completion.
    if (active.current !== result.pack) {
      selectPack(result.pack)
      if (result.thread) T(result.thread)
    }
    setPointSelection(result)
  }), [])
  function openCenterChat(target: {pack:string;thread:string;event?:string}) {
    if (target.pack===pack) { nav(target.thread,target.event); return }
    selectPack(target.pack)
    T(target.thread)
    setChatJump(target.event ? {key:target.pack+':'+target.thread,event:target.event} : undefined)
  }
  async function openChiefIntakeSource(event: string) {
    const origin = chatNavigation.current
    try {
      const target = await api.command('chiefIntakeSource', {event})
      if (chatNavigation.current === origin) openCenterChat(target)
    } catch (error) {
      if (chatNavigation.current === origin) E((error as Error).message)
    }
  }
  const [masonSince, setMasonSince] = useState(0)
  async function newPackWithMason() {
    closeTools()
    setInspected('')
    const started = await api.command('workshopNewPack') as { pack: string; thread: string; since: number }
    setMasonSince(started.since)
    setOnboardTarget({ pack: started.pack, thread: started.thread })
  }
  useEffect(() => {
    if (!masonSince) return
    let live = true
    const timer = setInterval(() => {
      void (api.command('workshopLatestBuild') as Promise<{ pack: string; thread: string; at: number } | null>)
        .then(build => {
          if (!live || !build || build.at < masonSince) return
          setMasonSince(0)
          setOnboardTarget({ pack: build.pack, thread: build.thread })
        }, () => {})
    }, 4000)
    return () => { live = false; clearInterval(timer) }
  }, [masonSince])
  useEffect(() => {
    if (!onboardTarget) return
    setOnboardTarget(undefined)
    void directory().then(() => selectPack(onboardTarget.pack, undefined, { page: 'Chats', thread: onboardTarget.thread ?? '' } as DesktopNavigation))
  }, [onboardTarget])
  async function openWorkshop() {
    closeTools()
    setInspected('')
    const info=await api.command('workshopInfo')
    if(info.id){selectPack(info.id);T(info.thread)}
    else Page('Workshop setup')
  }
  useEffect(() => {
    if (!api.onOpenConversation) return
    async function openNotice() {
      const target = await api.command('takeNotificationTarget')
      if (!target) return
      setPalette(false)
      selectPack(target.pack)
      T(target.thread)
    }
    const open = () => { void openNotice().catch(e => E(e.message)) }
    const unsubscribe = api.onOpenConversation(open)
    open()
    return unsubscribe
  }, [])
  useEffect(() => {
    if (!api.onOpenConversation) return
    const visible = page === 'Chats' && !modal && !palette && !reviewTask
    void api.command('visibleChat', visible ? { pack, thread } : { pack }).catch(e => E(e.message))
  }, [pack, thread, page, modal, palette, reviewTask])
  const packDirectoryReads = useRef({ started: 0, applied: 0, signature: '' })
  const applyPackDirectory = useCallback((read: number, rows: Row[]) => {
    const directory = packDirectoryReads.current
    if (read < directory.applied) return
    directory.applied = read
    const signature = JSON.stringify(rows)
    if (signature === directory.signature) return
    directory.signature = signature
    setPacks(rows)
  }, [])
  const refreshPackRail = useCallback(async () => {
    const read = ++packDirectoryReads.current.started
    const rail = await api.command('packNotificationCounts', { includeDirectory: true })
    if (Array.isArray(rail.packs)) {
      applyPackDirectory(read, rail.packs)
      return rail.counts as Record<string, number>
    }
    // Older daemons still return just the notification counts.
    return rail as Record<string, number>
  }, [applyPackDirectory])
  const initialDirectory = useRef(true)
  async function directory() {
    try {
      const read = ++packDirectoryReads.current.started
      const ps = await api.command('packs')
      applyPackDirectory(read, ps)
      if (active.current) return
      const system = await api.command('workshopInfo').catch(() => null)
      if (active.current) return
      const resume: DesktopNavigation | undefined = api.maintenanceStorage?.('readNavigation')
      const lastPack = resume?.pack ?? localStorage.getItem('pack')
      const firstOpen = initialDirectory.current
      initialDirectory.current = false
      if (firstOpen && localSetup && !lastPack && !ps.length && !system?.id && route.current.page === 'Command Center')
        Page('Chats')
      if (lastPack === commandCenterPack) {
        if (api.connectionStatus && !browser && !currentCenterAccess.current.chief) {
          // Do not mistake an unverified paired role for a confirmed downgrade.
          const status = await api.connectionStatus?.()
          if (status?.state === 'connected' && (!status.role || status.role === 'admin')) return
          if (status?.state === 'connecting' || status?.state === 'offline') return
        }
        if (currentCenterAccess.current.chief) {
          // A transient read failure must not replace the saved Chief destination.
          const center = await api.command('commandCenter')
          if (center?.chief && !active.current && currentCenterAccess.current.chief) {
            selectPack(center.chief.pack, 'initial', resume?.pack === center.chief.pack ? resume : undefined)
            return
          }
        }
      }
      const initialPack = system?.id === lastPack ? system.id : ps.find((p: Row)=>p.id===lastPack)?.id ?? ps[0]?.id ?? system?.id
      if (initialPack && !active.current) {
        const allowed = resume && resume.pack === initialPack && ['Chats', 'Dashboard', 'Pack notifications', 'Issues', ...(currentCenterAccess.current.home ? ['Command Center'] : [])].includes(resume.page)
        selectPack(initialPack, 'initial', allowed ? resume : undefined)
      }
    } finally {
      H(false)
    }
  }
  useEffect(() => {
    if (pack === commandCenterPack && !centerAccess.chief) {
      const fallback = packs.find(p => p.id === lastOrdinaryPack.current) ?? packs[0]
      if (fallback) selectPack(fallback.id)
      else {
        active.current = ''
        lastRev.current = undefined
        transcript.current = undefined
        P(''); D(null); T(''); Page('Chats')
        localStorage.removeItem('pack')
        void directory().catch(() => {})
      }
      E(centerAccess.feedback || chiefAccessFeedback)
    } else if (page === 'Command Center' && !centerAccess.home) {
      Page('Chats')
      E(centerAccess.feedback)
    }
  }, [pack, page, centerAccess.home, centerAccess.chief, centerAccess.feedback])
  function packHistory(id: string) {
    const history = histories.current.get(id) ?? new Map()
    histories.current.set(id, history)
    return history
  }
  async function refresh(conditional = false, navigationRead = false) {
    if (!active.current) return
    if (active.current === commandCenterPack && !currentCenterAccess.current.chief) return
    const id = active.current
    const seq = ++request.current
    const current = () => id === active.current && seq === request.current
    const rev = conditional ? lastRev.current : undefined
    function waitForMaintenance() {
      recoveringMaintenance.current = true
      setMaintenance(true)
      setPackFailure(undefined)
      const previousError = snapshotError.current
      snapshotError.current = ''
      if (previousError) E(previous => previous === previousError ? '' : previous)
    }
    let s: PackSnapshotView & { unchanged?: boolean }
    try {
      const base = rawSnapshot.current
      if (conditional && base?.syncSeq !== undefined && windowPack.current === id && syncedRecently(windowAt.current, Date.now())) {
        const delta = await api.command('sync', { pack: id, since: base.syncSeq })
        if (!current()) return
        if (!delta.reset && delta.deploymentMaintenance !== true) {
          const next = applySyncDelta(base, delta)
          rawSnapshot.current = next
          D(mergeSnapshotHistory(next, packHistory(id)))
          window.clearTimeout(syncFollowUp.current)
          syncFollowUp.current = window.setTimeout(() => { void refresh(true, true).catch(() => {}) }, Math.max(0, windowAt.current + 10_000 - Date.now()))
          return next
        }
      }
      const before = transcript.current?.pack === id ? transcript.current : undefined
      s = await api.command('snapshot', { pack: id, history: 'window', rev, transcriptVersion: before?.version ?? null })
      if (!current()) return
      const restored = restoreSnapshotTranscript(s, before)
      if (restored) s = restored
      else {
        s = await api.command('snapshot', { pack: id, history: 'window', transcriptVersion: null })
        if (!current()) return
      }
      if (s.deploymentMaintenance === true) {
        waitForMaintenance()
        return
      }
      if (s.unchanged !== true) {
        await openOwnerInputs(id, s, message => { if (current()) E(message) }, { readOnly: recoveringMaintenance.current })
      }
    } catch (error) {
      if (!current()) return
      const message = (error as Error).message
      if (message === deploymentDrainMessage) {
        waitForMaintenance()
        return
      }
      // A transport gap can be part of the planned restart. A real failure
      // from the reachable server still gets the normal failed-load treatment.
      if (recoveringMaintenance.current && (message === serverUnreachableMessage ||
          /Runtime (?:unavailable|restarted|disconnected)/.test(message))) return
      recoveringMaintenance.current = false
      setMaintenance(false)
      const failure = packOpeningFailure(message, serverUnreachableMessage)
      setPackFailure({ pack: id, message: failure })
      if (!navigationRead) throw error
      snapshotError.current = failure
      E(failure)
      return
    }
    if (current()) {
      recoveringMaintenance.current = false
      setMaintenance(false)
      setPackFailure(undefined)
      const previousError = snapshotError.current
      snapshotError.current = ''
      E(previous => previous === previousError || previous === deploymentDrainMessage ? '' : previous)
      if (s.unchanged === true) return
      lastRev.current = s.rev
      transcript.current = readSnapshotTranscript(s)
      const history = packHistory(id)
      retainSnapshotHistory(history, rawSnapshot.current, s)
      rawSnapshot.current = s
      windowAt.current = Date.now()
      windowPack.current = id
      D(mergeSnapshotHistory(s, history))
      T((prev) =>
        s.threads.some((t: Row) => t.id === prev)
          ? prev
          : (s.threads[0]?.id ?? ''),
      )
    }
    if (id === active.current) return s
  }
  useEffect(() => {
    let live = true
    let reading = false
    let dirty = false
    const push = !!api.onChanged
    const tick = async () => {
      if (!live || document.hidden) return
      if (reading) {
        if (push) dirty = true
        return
      }
      reading = true
      do {
        dirty = false
        try {
          await (active.current ? refresh(push, true) : directory())
          if (live) E(previous => previous === serverUnreachableMessage ||
            /Runtime (?:unavailable|restarted|disconnected)/.test(previous) ? '' : previous)
        } catch (error) {
          if (live) E((error as Error).message)
        }
      } while (dirty && live && !document.hidden)
      reading = false
    }
    const unsubscribe = api.onChanged?.((change) => {
      if ('data' in change) return
      if ('resync' in change) {
        // The replacement daemon can reuse a revision number.
        lastRev.current = undefined
        transcript.current = undefined
        request.current++
        void tick()
      } else if (change.pack === active.current && change.rev !== lastRev.current) {
        void tick()
      }
    })
    void tick()
    const stopMaintenance = maintenance ? startBackoffPoll(tick, 1500, 15_000) : undefined
    const stopPolling = maintenance ? undefined
      : startVisibleInterval(tick, push ? 10_000 : 1500, { refreshOnWake: true })
    return () => {
      live = false
      unsubscribe?.()
      stopMaintenance?.()
      stopPolling?.()
    }
  }, [maintenance])
  useLayoutEffect(() => {
    loadedDraftScope.current = draftScope
    S(ownerInput(pack, 'draft:' + thread) ?? '')
    F(false)
  }, [draftScope, !!data])
  async function act(op: string, args: Row = {}, refreshAfterAcceptance = false, rejectComposerSend?: () => Promise<boolean>) {
    try {
      E('')
      const command = op==='message' && pack===commandCenterPack && args.thread===thread && !args.recipient ? 'chiefMessage' : op
      const composerSendReceipt = (command === 'chiefMessage' || command === 'message' || command === 'attachFiles') && !!rejectComposerSend
      const result = await api.command(command, { pack, ...args, ...(composerSendReceipt && { composerSendReceipt }) })
      if (composerSendReceipt && result?.composerSend === 'rejected-before-acceptance') {
        const released = await rejectComposerSend?.()
        const reason = result.message === deploymentDrainMessage ? deploymentDrainMessage : `${result.message}.`
        E(released ? `Wolfpack didn’t send this message. ${reason} Check the reply, task settings, or selected item and try again.`
          : `Wolfpack rejected this retry, but the earlier send is still unconfirmed. Check the conversation. ${reason}`)
        return false
      }
      if (refreshAfterAcceptance) {
        // Refresh failure cannot turn an acknowledged send into a failed send.
        void refresh().catch(() => {})
      } else await refresh()
      return result ?? true
    } catch (e) {
      E((e as Error).message)
      return false
    }
  }
  function jumpToChatMessage(event: string) {
    chatNavigation.current++
    setChatJump({ key: historyKey, event })
  }
  function revealChatMessage(hit: HTMLElement) {
    setTranscriptFollow(false)
    const collapsed = hit.closest<HTMLDetailsElement>('details.council-search-activity, details.merge-receipts')
    if (collapsed) collapsed.open = true
    // Only the linked row can nominate an answer field. For other decisions,
    // land on the question rather than priming a choice or destructive action.
    const landing = hit.querySelector<HTMLElement>('[data-chat-answer]:not(:disabled)')
      ?? (hit.matches('.entry-card, .entry-approval, .entry-report') ? hit.querySelector<HTMLElement>('h3') : null)
      ?? hit
    if (!landing.matches('input, textarea')) {
      landing.tabIndex = -1
      landing.dataset.chatLanding = ''
    }
    hit.scrollIntoView({ block: 'center' })
    landing.focus({ preventScroll: true })
    if (landing !== hit) landing.scrollIntoView({ block: 'nearest' })
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
      hit.animate(
        [{ backgroundColor: 'var(--hover)' }, { backgroundColor: 'transparent' }],
        { duration: 900 },
      )
  }
  function nav(id: string, event?: string, focus = true) {
    const navigation = ++chatNavigation.current
    if(data?.threads.some((t:Row)=>t.id===id && t.peer)) {
      if(page!=='Chats'||id!==thread) previous.current.push({pack,page,thread,drawer,inspected,focus:document.activeElement as HTMLElement})
    } else previous.current=[]

    closeTools()
    E('')
    F(false)
    if (scroll.current) {
      const el = scroll.current
      const key = pack + ':' + thread
      if (follow.current) delete positions.current[key]
      else positions.current[key] = { ...captureReadingPosition(el), leftAt: Date.now() }
    }
    setInspected('')
    Page('Chats')
    T(id)
    setChatJump(event ? { key: pack + ':' + id, event } : undefined)
    if (event || !focus) return
    requestAnimationFrame(() => {
      if (
        chatNavigation.current !== navigation || active.current !== pack ||
        route.current.page !== 'Chats' || displayed.current !== id ||
        document.querySelector('dialog[open], #right-sidebar')
      )
        return
      composer.current?.focus({ preventScroll: true })
    })
  }
  function focusWolfComposer(id: string) {
    const field = composer.current
    if (page !== 'Chats' || thread !== id || active.current !== pack || data?.pack.id !== pack ||
        !field?.isConnected || field.dataset.thread !== id || field.readOnly || field.matches(':disabled') ||
        field.closest('[inert]') || document.querySelector('dialog[open]')) return
    field.focus({ preventScroll: true })
  }
  function openWolfChat(id: string) {
    if (page === 'Chats' && thread === id) {
      focusWolfComposer(id)
      return
    }
    nav(id, undefined, false)
    wolfFocus.current = { pack, thread: id, navigation: chatNavigation.current }
  }
  // The rail offers only routes in the current snapshot. After navigation,
  // focus once on the committed editor, not on a later background update.
  useLayoutEffect(() => {
    const intent = wolfFocus.current
    wolfFocus.current = undefined
    if (intent && intent.pack === pack && intent.navigation === chatNavigation.current) focusWolfComposer(intent.thread)
  }, [pack, page, thread])
  async function openAuditDraft(target: AuditTarget, home: string, brief: string) {
    const origin = active.current
    const snapshot = await api.command('snapshot', {pack:target.pack,history:'window'})
    await openOwnerInputs(target.pack, snapshot, E)
    if (active.current !== origin || snapshot.pack.workspace.homebase !== home || sending.current.has(target.thread) ||
        !snapshot.threads.some((row: Row) => row.id === target.thread))
      throw Error('This conversation is unavailable. Reopen the audit and try again.')
    const key = 'draft:' + target.thread
    const previous = ownerInput(target.pack, key) ?? ''
    const next = previous.endsWith(brief) ? previous : [previous, brief].filter(Boolean).join('\n\n')
    setOwnerInput(target.pack, key, next)
    if (target.pack !== pack) selectPack(target.pack)
    nav(target.thread)
  }
  const point = pointSelection?.pack === pack ? pointSelection : undefined
  const personalThreads: Row[] = data?.threads.filter((h: Row) => !h.peer && !h.surface && !data.groups.some((g: Row) => g.id === h.id)) ?? []
  const pick = (action: 'pointChat' | 'selectScreenRegion') => void api.command(action, {
    pack, thread: personalThreads.some(row => row.id === thread && agents.some(a => a.id === row.owner)) ? thread : undefined,
  }).catch(error => E(error.message))
  const ch = data?.threads.find((t: Row) => t.id === thread),
    agents: Row[] = data?.agents ?? [],
    member = (id: string) => agents.find((a) => a.id === id),
    agent = ch && member(ch.owner),
    other = ch && member(ch.peer!),
    group = data?.groups.find((g: Row) => g.id === thread),
    council = (data?.councils ?? []).find((c: Row) => c.id === thread),
    councilMembers: Row[] = council ? (data?.councilMembers ?? []).filter((x: Row) => x.council === council.id) : [],
    councilSession: Row | undefined = council && (data?.councilSessions ?? []).filter((x: Row) => x.council === council.id).at(-1),
    councilMurmurs: Row[] = (data?.councilMurmurs ?? []).filter((x: Row) => x.session === councilSession?.id),
    councilTemperatures: Row[] = (data?.councilTemperatures ?? []).filter((x: Row) => x.session === councilSession?.id),
    councilReadings: number[] = [...new Map(councilTemperatures.map((t: Row) => [t.member, t.value])).values()],
    councilHearing: Row | undefined = (data?.councilHearings ?? []).filter((x: Row) => x.session === councilSession?.id).at(-1),
    councilDocket: Row[] = (data?.councilDocket ?? []).filter((x: Row) => x.hearing === councilHearing?.id),
    name = council
      ? councilTitle(council.name,council.subtitle).title
      : group
      ? group.title || 'Group conversation'
      : ch?.peer
        ? other?.name + ' & ' + agent?.name
        : agent?.name
  const currentCouncilSettings = data?.councilSettings?.[council?.series!] ?? defaultCouncilSettings
  const currentCouncilOutput = (data?.councilIssueOutputs ?? []).find((row: Row)=>row.session===councilSession?.id)
  const councilPanelKey = council && 'council:'+council.series
  const councilPanelOpen = page==='Chats' && !!councilPanelKey && inspected===councilPanelKey
  function selectInspection(id: string) {
    const el = scroll.current
    if (el) panelReading.current = {
      viewport: el,
      position: el.scrollTop === 0 ? { top: 0, offset: 0 } : captureReadingPosition(el),
      atEnd: el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 1,
    }
    closeTools()
    setInspected(id)
  }
  function showCouncilPanel(tab: 'Setup' | 'Issue output') {
    if (!councilPanelKey) return
    setCouncilDetailsTab(tab)
    if (!councilPanelOpen) selectInspection(councilPanelKey)
  }
  const latestCouncilReport = (data?.councilReports ?? []).filter((r: Row) => r.session === councilSession?.id).at(-1) as Row | undefined
  const [transcriptReport, setTranscriptReport] = useState('')
  const [openOperatorLanes, setOpenOperatorLanes] = useState<ReadonlySet<string>>(new Set())
  const councilReportKey = latestCouncilReport && pack + ':' + latestCouncilReport.id
  const councilHasResults = !!council && hasCouncilResults(latestCouncilReport?.at,
    councilHearing && { state: councilHearing.state, joined: !!councilHearing.joined, opened: councilHearing.opened }, councilSession?.phase)
  const showCouncilResults = councilHasResults && transcriptReport !== councilReportKey && chatJump?.key !== pack + ':' + thread
  const inviteOutsideAgent = async () => {
    const result = await act('councilHearing', { thread })
    if (result) setInvite({ ...result, thread })
  }
  const groupRoom = page === 'Chats' && group && !council ? groupChatIdentity(group, agents) : null
  const archivedRows = {
    canRestore: connection.role !== 'viewer' && connection.role !== 'member',
    groups: (data?.archivedGroups ?? []).map((room: Row) => {
      const identity = groupChatIdentity(room, agents)
      return { id: room.id, open: room.id, title: identity.title === 'Group chat' && room.names ? room.names : identity.title,
        detail: 'Removed ' + new Date(room.archivedAt).toLocaleDateString() }
    }),
    councils: sidebarCouncils(data?.archivedCouncils ?? []).map(({ id, latest, count }) => ({
      id, open: latest.id, title: councilTitle(latest.name, latest.subtitle).fullName,
      detail: count + (count === 1 ? ' session' : ' sessions') })),
  }
  const groupSetting: Row | undefined = groupRoom ? data?.groupSettings?.find((setting: Row) => setting.thread === thread) : undefined
  const groupAppearance = groupRoom ? data?.groupAppearance?.[thread] : undefined
  const groupPanelKey = 'group:' + pack + ':' + thread
  const groupPanelOpen = !!groupRoom && inspected === groupPanelKey
  const tasks: Row[] = data?.tasks ?? []
  const consultations: Row[] = data?.consultations ?? []
  const consultTasks = new Set(consultations.map((c) => c.child))
  const answers = new Set(consultations.map((c) => c.answer).filter(Boolean))
  const historicalForwards: Row[] = (data?.events ?? []).filter(
    (e: Row) =>
      e.thread === thread && e.body.forwardedFrom && answers.has(e.body.source),
  )
  const forwardedIds = new Set(historicalForwards.map((e) => e.id))
  const forwardedTasks = new Set(
    historicalForwards.filter((e) => !e.hidden).map((e) => e.task),
  )
  const sentDrafts = new Set(
    (data?.events ?? [])
      .filter((e: Row) => e.body.draft && e.sent_task)
      .map((e: Row) => e.sent_task),
  )
  const editedRequests = new Set(
    consultations.filter((c) => sentDrafts.has(c.child)).map((c) => c.request),
  )
  const messageFiles = new Map<string, Row>()
  for (const e of data?.events ?? []) {
    if (e.thread === thread && e.kind === 'upload' && e.body.captionEvent)
      messageFiles.set(e.body.captionEvent, e)
  }
  function draftInvestigation(memberId: string, reference: string, source: 'sentry' | 'github' | 'document') {
    const recipient = data?.threads.find(
      (t: Row) => t.owner === memberId && !t.peer && !t.surface && !data.groups.some((g: Row) => g.id === t.id),
    )
    if (!recipient || sending.current.has(recipient.id)) {
      E('This conversation is unavailable. Try again in a moment.')
      return
    }
    const key = 'draft:' + recipient.id
    const brief = source === 'document' ? reference : source === 'github' ? 'Babysit this GitHub issue and let me know when it changes.\n\n' + reference : 'Investigate this Sentry issue and check for an existing GitHub issue or PR that covers it. Tell me what you found and the next step.\n\n' + reference
    const previous = ownerInput(pack, key) ?? ''
    const next = previous.endsWith(brief) ? previous : [previous, brief].filter(Boolean).join('\n\n')
    setOwnerInput(pack, key, next)
    if (thread === recipient.id) S(next)
    nav(recipient.id)
  }
  function addPreviewToDraft(text: string) {
    const updated = [draft, text].filter(Boolean).join('\n\n')
    S(updated)
    setOwnerInput(pack, 'draft:' + thread, updated)
    requestAnimationFrame(() => composer.current?.focus())
  }
  const events: Row[] =
    data?.events.filter(
      (e: Row) =>
        e.thread === thread &&
        !e.hidden &&
        !data.pinnedEvents?.has(e.id) &&
        !(e.kind === 'upload' && e.body.captionEvent) &&
        !forwardedIds.has(e.id) &&
        !e.body.heldReceipt &&
        !(e.body.draft && e.sent_task) &&
        !editedRequests.has(e.id) &&
        !(
          (e.kind === 'report' || (e.kind === 'outcome' && e.body.pair)) &&
          consultTasks.has(e.task)
        ),
    ) ?? []
  const sendingKey = sendingMessages[draftScope]
  const waitingForReceipt = !!sendingKey && !events.some(event =>
    event.author === 'owner' && (event.id === sendingKey || event.body.requestKey === sendingKey))
  for (const [key, optimistic] of Object.entries(sendingTexts))
    if (optimistic.thread === thread && Date.now() - optimistic.at < 60_000 &&
        !events.some(event => event.author === 'owner' && (event.id === key || event.body.requestKey === key)))
      events.push({ id: key, thread, author: 'owner', kind: 'text', at: optimistic.at, body: { text: optimistic.text, sending: true } })
  const conversationWork = new Map<string,Row>((data?.conversationWork ?? []).filter((task:Row)=>task.thread===thread).map((task:Row)=>[task.origin,task]))
  const conversationTurns = new Map<string,Row>(
    (data?.conversationTurns ?? []).filter((turn:Row)=>turn.thread===thread).map((turn:Row)=>[turn.id,turn]),
  )
  const conversationErrors = new Map<string,string>()
  for (const e of events) {
    if (e.kind==='error' && e.body.conversationTurn)
      conversationErrors.set(e.body.conversationTurn,e.id)
  }
  const visibleEvents = new Map(events.map(event=>[event.id,event]))
  const liveMessages = new Map<string,Row>((data?.liveMessages ?? []).filter((view:Row)=>view.thread===thread).map((view:Row)=>[view.id,view]))
  const liveWork = new Map([...conversationWork.values()].map(task=>[task.id,task]))
  const operatorTasks = operatorWork(liveWork.values(), visibleEvents)
  const tuckedErrors = new Set([...liveMessages.values()].flatMap(view=>{
    const task = view.source?.startsWith('task/') && liveWork.get(view.source.slice(5))
    return task?.errorEvent && visibleEvents.has(view.id) && !task.result ? [task.errorEvent] : []
  }))
  const latestReply = events.findLast(event => event.kind === 'text' && !event.body.appBuild)?.id
  // Group by the original continuation, even when rounds overlap in this chat.
  const visibleLeads = new Set(
    (data?.tasks ?? [])
      .filter((t: Row) => t.thread === thread)
      .map((t: Row) => t.id),
  )
  const rounds = new Map<string, Row[]>()
  for (const c of consultations) {
    if (!visibleLeads.has(c.continuation)) continue
    const key = c.invocation ?? c.continuation
    const round = rounds.get(key) ?? []
    round.push(c)
    rounds.set(key, round)
  }
  const peersByChild = new Map<string, Row[]>()
  for (const round of rounds.values()) {
    if (round.length > 1)
      for (const c of round) peersByChild.set(c.child, round)
  }
  const contactByChild = new Map(
    events.filter((e) => e.kind === 'contact').map((e) => [e.task, e]),
  )
  const serialIssues: Row[] = (data?.serialIssues ?? []).filter((item:Row)=>item.leadThread===thread || item.workerThread===thread || item.builder===agent?.id)
  const leadQueue = serialIssues.filter(item => item.leadThread === thread)
  const queueBatch = (leadQueue.find(item => item.batchState === 'waiting_for_teammate') ?? leadQueue[0])?.batch
  const queueItems = queueBatch ? serialIssues.filter(item => item.batch === queueBatch) : []
  const supervised = serialIssues.filter(item=>item.builder===agent?.id && item.slots>1)
  const buildBatch = supervised.find(item=>item.batchState==='waiting_for_teammate')?.batch ?? supervised[0]?.batch
  const serialTasks = new Set(serialIssues.flatMap(item=>[item.batch,item.worker,item.reviewTask,...(item.quietTasks ?? [])]).filter(Boolean))
  const isBatchNarration = (e:Row)=>serialTasks.has(e.task) && e.author!=='owner' && !e.body.issueBatchWin && !e.body.issueQueueUpdate &&
    ['text','error','outcome','coding_tool'].includes(e.kind)
  const batchDetails = events.filter(isBatchNarration)
  const shownRounds = new Set<string>()
  const duplicateNotices = duplicateSignInNotices(events, tuckedErrors)
  const timeline = events.filter((e) => {
    if (duplicateNotices.has(e.id)) return false
    if (e.body.appBuild || e.body.batchRecoveryRequest || e.kind === 'routine_handoff' || isBatchNarration(e) || tuckedErrors.has(e.id)) return false
    if (e.kind==='error' && e.body.conversationTurn) {
      const turn = e.body.conversationTurn
      return conversationTurns.get(turn)?.state==='failed' && conversationErrors.get(turn)===e.id
    }
    if (e.body.conversationTurn && e.kind==='text' && typeof e.body.text==='string' &&
        /^Queued “[\s\S]+”\. I’ll post the result here\.$/.test(e.body.text) &&
        [...conversationWork.values()].some(task=>task.id===e.task)) return false
    if (e.body.workReport && contactByChild.has(e.task)) return false
    const round = e.kind === 'contact' && peersByChild.get(e.task)
    if (!round) return true
    const key = round[0].invocation ?? round[0].continuation
    if (shownRounds.has(key)) return false
    shownRounds.add(key)
    return true
  })
  const acknowledgments = new Map(
    timeline.filter(event => event.kind === 'text' && event.body.acknowledgment === true)
      .map(event => [event.body.conversationTurn, event]),
  )
  const eventOrder = new Map(events.map((event, index) => [event.id, index]))
  for (const view of liveMessages.values()) {
    const slot = timeline.findIndex(e=>e.id===view.id)
    if (slot < 0) continue
    const work = view.source?.startsWith('task/') ? liveWork.get(view.source.slice(5)) : undefined
    const resultSlot = work?.result ? timeline.findIndex(e=>e.id===work.result) : -1
    if (resultSlot >= 0) {
      // Keep the card identity for chat links, but show the finished reply when it arrived.
      timeline[resultSlot] = timeline[slot]
      timeline.splice(slot,1)
      continue
    }
    if (!view.anchor || !timeline.some(e=>e.id===view.anchor)) continue
    const [event] = timeline.splice(slot,1)
    const acknowledgment = work?.origin === view.anchor ? acknowledgments.get(view.anchor) : undefined
    const entries = [event]
    if (acknowledgment && acknowledgment.author === view.author) {
      // Keep this turn together even if another owner message arrived before the acknowledgment.
      const position = timeline.indexOf(acknowledgment)
      if (position >= 0) entries.unshift(...timeline.splice(position, 1))
    }
    timeline.splice(liveMessageSlot(timeline, view.anchor, work?.id, view.id, eventOrder),0,...entries)
  }
  for (const [id, round] of rounds) {
    if (round.length < 2 || shownRounds.has(id)) continue
    const index = timeline.findIndex((e) => e.id === round[0].request)
    if (index >= 0)
      timeline.splice(index + 1, 0, {
        id: 'round-' + id,
        task: round[0].child,
        kind: 'contact',
        author: 'system',
        at: timeline[index].at,
        body: {},
      })
  }
  const orchestration = data?.orchestration?.[thread]
  const ownerChat = !!ch && !ch.peer && !ch.surface && !data?.groups?.some((item: Row) => item.id === thread) && !council
  const showTeamConsultations = ownerChat || (!!ch && !ch.peer && !!group && !council)
  if (showTeamConsultations) {
    for (const receipt of orchestration?.receipts ?? []) {
      const index = receiptInsertionIndex(timeline, receipt)
      if (index !== undefined)
        timeline.splice(index,0,{ id:receipt.id,thread,kind:'orchestration_receipt',author:'system',at:receipt.at,body:receipt })
    }
  }
  const tasksById = new Map(tasks.map(task => [task.id, task]))
  const handoffs = new Map<string,Row>()
  const handoffAnswers = new Map<string,Row>()
  const handoffErrors = new Map<string,Row>()
  const outbox = new Map<string,Row>((data?.outbox ?? []).map((entry:Row) => [entry.id, entry]))
  const proposalTasks = new Set((data?.reports ?? []).filter((report:Row) => report.status === 'proposed').map((report:Row) => report.task))
  const cancelledRoots = new Set((data?.roots ?? []).filter((root:Row) => root.cancelled).map((root:Row) => root.id))
  if (showTeamConsultations) {
    for (const consult of consultations) {
      if (!visibleLeads.has(consult.continuation) || proposalTasks.has(consult.child) || contactByChild.get(consult.child)?.body.heldLabel) continue
      handoffs.set(consult.child, consult)
      if (consult.answer) handoffAnswers.set(consult.answer,consult)
      handoffErrors.set(consult.continuation,consult)
      handoffErrors.set(consult.child,consult)
    }
  }
  const handoffBatches = new Map<string,{ members: Map<string,Row>; events: Row[] }>()
  const handoffRounds = new Map<string,{ members: Map<string,Row>; events: Row[] }>()
  const mergeReceipts = new Map<string, OrchestrationReceipt[]>()
  const chatTimeline: Row[] = []
  const councilSearches = new Map<string, Row[]>()
  let searches: Row[] | undefined
  const workUpdate = (slot: Row) => {
    const source = slot.kind === 'live_message' ? liveMessages.get(slot.id)?.source : undefined
    const result = source?.startsWith('task/') ? liveWork.get(source.slice(5))?.result : undefined
    // A work card can replace its final reply in the timeline. Keep an unmarked reply visible.
    if (result && visibleEvents.has(result) && !operatorLaneLabel(visibleEvents.get(result)!)) return
    return operatorUpdate(slot, { events: visibleEvents, labels: operatorTasks, work: liveWork, turns: conversationTurns, source })
  }
  for (const event of timeline) {
    if (event.kind === 'orchestration_receipt' && event.body.kind === 'merge' && !(ownerChat && workUpdate(event))) {
      const previous = chatTimeline.at(-1)
      if (previous?.kind === 'orchestration_receipt' && previous.body.kind === 'merge' && !(ownerChat && workUpdate(previous))) {
        const receipts = mergeReceipts.get(previous.id) ?? [previous.body as OrchestrationReceipt]
        receipts.push(event.body as OrchestrationReceipt)
        mergeReceipts.set(previous.id,receipts)
        continue
      }
    }
    if (event.kind === 'coding_tool' && event.body.id && (event.body.outcome === 'ok' || event.body.outcome === 'partial') &&
        ((group && !council) || (council && event.body.tool === 'coding.ast_grep' && /^\d+ structural matches?$/.test(event.body.summary)))) {
      if (!searches) {
        searches = []
        councilSearches.set(event.id, searches)
        chatTimeline.push(event)
      }
      searches.push(event)
      continue
    }
    searches = undefined
    const contacts = event.kind === 'contact' ? (peersByChild.get(event.task) ?? [handoffs.get(event.task)]).filter(
      (contact): contact is Row => !!contact && handoffs.has(contact.child))
      : event.kind === 'orchestration_receipt' && event.body.kind === 'reply' ? [handoffAnswers.get(event.body.target?.id)].filter(Boolean)
      : event.kind === 'error' && !event.body.conversationTurn && /finishing a previous turn/i.test(event.body.text ?? '') ? [handoffErrors.get(event.task)].filter(Boolean)
      : []
    const firstContact = contacts[0]
    if (!firstContact) {
      chatTimeline.push(event)
      continue
    }
    const roundKey = firstContact.invocation ?? firstContact.continuation
    let batch = handoffRounds.get(roundKey)
    if (!batch) {
      batch = { members: new Map(), events: [] }
      handoffRounds.set(roundKey,batch)
      handoffBatches.set(event.id, batch)
      chatTimeline.push(event)
    }
    batch.events.push(event)
    for (const contact of contacts) if (contact) batch.members.set(contact.child, contact)
  }
  const operatorUpdates = ownerChat ? new Map(chatTimeline.flatMap(slot => {
    const update = workUpdate(slot)
    return update ? [[slot.id, update] as const] : []
  })) : undefined
  const operatorRuns = operatorLanes(chatTimeline, ownerChat ? undefined : new Map(chatTimeline.flatMap((slot: Row) => {
    const source = slot.kind === 'live_message' ? liveMessages.get(slot.id)?.source : undefined
    const label = source?.startsWith('task/') ? operatorTasks.get(source.slice(5)) : undefined
    return label ? [[slot.id, label] as [string, string]] : []
  })), operatorUpdates)
  const operatorLaneSlot = (slot: Row, first: boolean, render: () => React.ReactNode) => {
    const run = operatorRuns.get(slot.id)
    if (!run) return render()
    const open = openOperatorLanes.has(run.head)
    const detail = () => {
      const entry = render()
      const update = operatorUpdates?.get(slot.id)
      return entry && update ? <div key={slot.id} className="operator-lane-detail">
        <small>Operator: {update.label}</small>
        {entry}
      </div> : entry
    }
    if (slot.id !== run.head && !first) return open ? detail() : null
    const toggle = () => setOpenOperatorLanes(current => {
      const next = new Set(current)
      if (!next.delete(run.head)) next.add(run.head)
      return next
    })
    return <React.Fragment key={slot.id}>
      <OperatorLane run={run} open={open} toggle={toggle} />
      {open && detail()}
    </React.Fragment>
  }
  const dockedTask = (task: Row) => task.state === 'running' && !(task.result && visibleEvents.has(task.result)) && !operatorTasks.has(task.id)
  const dockedWork = chatTimeline.flatMap((slot: Row) => {
    const live = slot.kind === 'live_message' ? liveMessages.get(slot.id) : undefined
    const taskId = live?.source?.startsWith('task/') ? live.source.slice(5) : undefined
    const task = taskId && !serialIssues.some(item => item.batch === taskId) ? liveWork.get(taskId) : undefined
    return task && dockedTask(task) ? [{ slot, task }] : []
  })
  const historyPageSize = 80
  const recentStart = Math.max(0, chatTimeline.length - historyPageSize)
  const pinnedStart = historyStarts[historyKey] === '' ? 0 : historyStarts[historyKey]
    ? chatTimeline.findIndex(entry => entry.id === historyStarts[historyKey])
    : -1
  const olderHistory = olderHistoryCursor(data, histories.current.get(pack) ?? new Map(), thread)
  const jumpEvent = chatJump?.key === historyKey ? chatJump.event : undefined
  const jumpIndex = jumpEvent ? chatTimeline.findIndex(entry => {
    if (entry.id === jumpEvent ||
        mergeReceipts.get(entry.id)?.some(receipt => receipt.id === jumpEvent) ||
        handoffBatches.get(entry.id)?.events.some(event => event.id === jumpEvent) ||
        councilSearches.get(entry.id)?.some(event => event.id === jumpEvent)) return true
    const source = liveMessages.get(entry.id)?.source
    return source?.startsWith('task/') && liveWork.get(source.slice(5))?.result === jumpEvent
  }) : -1
  const historyStart = Math.min(recentStart, pinnedStart < 0 ? recentStart : pinnedStart)
  const requestedStart = jumpIndex < 0 ? historyStart : Math.min(historyStart, jumpIndex)
  const firstRun = ownerChat && operatorRuns.get(chatTimeline[requestedStart]?.id)
  const visibleStart = firstRun && firstRun.head !== chatTimeline[requestedStart]?.id
    ? chatTimeline.findIndex(entry => entry.id === firstRun.head) : requestedStart
  function pinHistory() {
    const first = chatTimeline[visibleStart]
    if (first && !historyStarts[historyKey])
      setHistoryStarts(starts => ({ ...starts, [historyKey]: first.id }))
  }
  function finishTranscriptJump() {
    if (!jumpPending.current) return
    clearTranscriptJump()
    setHistoryStarts(starts => {
      if (!starts[historyKey]) return starts
      const next = { ...starts }
      delete next[historyKey]
      return next
    })
  }
  function jumpToLatest() {
    const viewport = scroll.current
    if (!viewport || jumpPending.current) return
    setTranscriptFollow(true)
    jumpPending.current = true
    setJumpingToLatest(true)
    // Keep older rows mounted until the move reaches the end.
    transcriptMotion.follow(viewport)
    if (atTranscriptEnd(viewport)) finishTranscriptJump()
  }
  async function loadHistory(target: string, o: { through?: string; reveal?: boolean } = {}) {
    const id = pack
    const snapshot = rawSnapshot.current
    const history = packHistory(id)
    const cursor = olderHistoryCursor(snapshot, history, target)
    const key = id + ':' + target
    if (!snapshot || !cursor || historyLoads.current.has(key)) return false
    historyLoads.current.add(key)
    try {
      const page = await api.command('history', { pack: id, thread: target, before: cursor, through: o.through, limit: historyPageSize })
      if (active.current !== id || histories.current.get(id) !== history || !addHistoryPage(history, cursor, page)) return false
      const viewport = scroll.current
      if (viewport && displayed.current === target) prependReading.current = captureReadingPosition(viewport)
      if (o.reveal) setHistoryStarts(starts => ({ ...starts, [id + ':' + target]: '' }))
      D(mergeSnapshotHistory(rawSnapshot.current ?? snapshot, history))
      return true
    } finally {
      historyLoads.current.delete(key)
    }
  }
  function loadEarlierMessages() {
    const viewport = scroll.current
    if (viewport && !visibleStart && olderHistory) {
      setTranscriptFollow(false)
      void loadHistory(thread, { reveal: true }).catch(error => E(error.message))
      return
    }
    if (!viewport || !visibleStart) return
    setTranscriptFollow(false)
    prependReading.current = captureReadingPosition(viewport)
    const earlier = chatTimeline[Math.max(0, visibleStart - historyPageSize)]
    setHistoryStarts(starts => ({ ...starts, [historyKey]: earlier.id }))
  }
  useEffect(() => {
    if (page !== 'Chats' || !thread || !olderHistory || visibleStart > 0 || chatTimeline.length >= historyPageSize) return
    void loadHistory(thread).catch(() => {})
  }, [pack, thread, page, olderHistory, visibleStart, chatTimeline.length])
  const queueNext = queueItems.find(item => item.workerState==='running') ?? queueItems.find(item => item.queueState==='Queued')
  const nextContact = events.findLast(event => event.kind === 'contact' && consultations.some(contact =>
    contact.child === event.task && !contact.answer && !contact.unavailable &&
    tasks.some(task => task.id === contact.child && ['queued','running','awaiting_delivery','waiting_for_teammate'].includes(task.state))))
  const upNext: UpcomingWork | undefined = ownerChat
    ? orchestration?.next ?? (queueNext && {id:queueNext.url,label:'Issue #'+queueNext.url.split('/').at(-1),
        target:queueNext.workerThread ? {kind:'event',thread:queueNext.workerThread,id:''} : {kind:'external',id:queueNext.url}}) ??
      (nextContact && {id:nextContact.id,label:'Waiting for '+(member(nextContact.body.to)?.name ?? 'a teammate'),
        target:{kind:'event',thread,id:nextContact.id}})
    : undefined
  function openReceipt(target: ReceiptTarget) {
    if (target.kind === 'routine') goWorkspace('Routines',target.id)
    else if (target.kind === 'event' && target.thread) nav(target.thread,target.id || undefined)
    else if (target.kind === 'external')
      void api.command('openEvidenceLink',{url:target.id}).catch(error=>E(error.message))
  }
  const previousTimeline = useRef({ thread: '', ids: new Set<string>() })
  useLayoutEffect(() => {
    previousTimeline.current = { thread, ids: new Set([...events.map((e) => e.id), ...(orchestration?.receipts ?? []).map((receipt: Row) => receipt.id)]) }
  }, [thread, events, orchestration])
  function recoverableMessage(e: Row) {
    if (
      !agent ||
      group ||
      ch.peer ||
      e.author !== 'owner' ||
      e.relay_recorded ||
      e.relay_label
    )
      return
    const entry = relayPermission(e.body.text, agent.name)
    if (!entry?.namedOnly) return
    const recipient = agents.find(
      (a) => a.name.toLowerCase() === entry.audience?.toLowerCase(),
    )
    if (!recipient || recipient.id === agent.id) return
    return (
      <div className="relay-permission">
        <button
          onClick={() =>
            act('recoverRelay', { thread, id: e.id, audience: recipient.id })
          }
        >
          Hold for {recipient.name}
        </button>
      </div>
    )
  }
  const details = page === 'Chats' && member(inspected)
  const lastBuild=events.findLast(e=>e.body.appBuild && e.body.app && e.body.version)
  const apps=useAgentApps(pack,thread,page,!!data && !details && !ch?.peer && !group,
    lastBuild?{id:lastBuild.id,app:lastBuild.body.app,version:lastBuild.body.version}:undefined)
  const appThreads: { id: string; title: string }[] = (data?.threads??[]).filter((t:Row)=>member(t.owner)&&!t.peer&&!t.surface&&!data?.groups.some((g:Row)=>g.id===t.id))
    .map((t:Row)=>({id:t.id,title:member(t.owner)?.name??'Agent chat'}))
  function manageApps(){
    if(!appThreads.some((t:Row)=>t.id===thread))T(appThreads[0]?.id??'')
    setInspected('');closeTools();goWorkspace('Apps')
  }
  const watchDecisions = (data?.cards ?? []).filter((c:Row)=>c.kind==='input' && c.state==='pending' && c.scope.behaviorDecision)
  const decision = decisionId && watchDecisions.find((c:Row)=>c.id===decisionId)
  function openWatchTask(id:string) {
    const card=watchDecisions.find((c:Row)=>c.task===id)
    if (card) setDecisionId(card.id)
    else goWorkspace('Tasks',id)
  }
  const auditThread = data?.workshop?.auditor
  const homebaseAuditApp = 'workshop.homebase-audit'
  const appView=apps.current?.app === 'wolfpack.builders' && agent
    ? <Builders key={pack+'/'+thread} pack={pack} thread={thread} member={agent.id} close={apps.close}/>
    : apps.current?.app === 'workshop.dependencies' && (data?.workshop as Row | null | undefined)?.aegis === thread
    ? <DependencyWatch pack={pack} thread={thread} close={apps.close} />
    : apps.current?.app === homebaseAuditApp && auditThread === thread
    ? <HomebaseAuditor pack={pack} thread={thread} close={apps.close} openDraft={openAuditDraft} />
    : apps.current?.app==='workshop.improvements' && data?.workshop?.thread===thread ? <Improvements pack={pack} thread={thread} close={apps.close} openAudit={auditThread ? () => nav(auditThread) : undefined}/> : apps.current?.itemUrl ? <ItemDrawer key={apps.current.key} pack={pack} thread={thread} url={apps.current.itemUrl} close={apps.closeItem}
    discuss={url=>{apps.detach();apps.close();if(page !== 'Chats')nav(thread);addPreviewToDraft('Let’s take a look at '+url)}}/> : apps.current && <AgentAppView key={apps.current.key} apps={apps} pack={pack} thread={thread} chat={id=>{closeTools();nav(id)}}
    draft={context=>{addPreviewToDraft(context);if(page!=='Chats')nav(thread)}} task={openWatchTask} decisionRevision={watchDecisions.map((c:Row)=>c.id).join(',')}/>
  function inspect(a: Row) {
    const personal = data?.threads.find(
      (t: Row) =>
        t.owner === a.id &&
        !t.peer &&
        !data.groups.some((g: Row) => g.id === t.id),
    )
    if (personal) {
      nav(personal.id)
      setInspected(a.id)
    }
  }
  const [intakeLink,setIntakeLink] = useState<(AgentMessageLink & {pack:string})>()
  const [chiefForward, setChiefForward] = useState<AgentMessageLink>()
  const chiefForwardHere = pack === commandCenterPack && centerAccess.chief && page === 'Chats' &&
    chiefForward?.thread === thread && events.some(event => event.id === chiefForward.event)
  useEffect(() => { setChiefForward(undefined) }, [pack, thread, page, centerAccess.chief])
  const messageActions = useMessageActions({
    packIcon: data?.pack.icon,
    senderName: author => author === 'owner' ? 'You' : member(author)?.name ?? 'Wolfpack',
    reply: setReplyDraft,
    canSendToAgent: message => pack !== commandCenterPack ||
      (centerAccess.chief && agent?.chief === true && message.author === agent.id && typeof message.body.text === 'string'),
    sendToAgent: message => {
      const link = {thread,event:message.id,sender:message.author==='owner'?'You':member(message.author)?.name ?? 'Wolfpack',text:message.body.text}
      if (pack === commandCenterPack) setChiefForward(link)
      else setIntakeLink({...link,pack})
    },
    pack,
    thread,
    events,
    composer,
    active:
      page === 'Chats' &&
      !!agent &&
      !modal &&
      !removing &&
      !palette &&
      !uploads,
    act,
    fail: E,
  })
  const replied = new Set(
    (data?.events ?? [])
      .filter((e: Row) => e.kind === 'text' && member(e.author))
      .map((e: Row) => e.task + '/' + e.author),
  )
  useLayoutEffect(() => {
    const el = scroll.current
    if (!el) {
      displayed.current = ''
      return
    }
    if (displayed.current !== thread) {
      const saved = positions.current[pack + ':' + thread]
      if (saved && Date.now() - saved.leftAt < 10 * 60_000) restoreReadingPosition(el, saved)
      else el.scrollTop = el.scrollHeight
      displayed.current = thread
      setTranscriptFollow(atTranscriptEnd(el))
      previousTop.current = el.scrollTop
    } else if (follow.current) transcriptMotion.follow(el)
  }, [thread, page, events.length, visibleStart, showCouncilResults])
  useLayoutEffect(() => {
    const saved = panelReading.current
    panelReading.current = undefined
    const el = scroll.current
    if (!saved || el !== saved.viewport) return
    if (saved.atEnd) el.scrollTop = el.scrollHeight
    else restoreReadingPosition(el, saved.position)
    previousTop.current = el.scrollTop
  }, [inspected])
  useLayoutEffect(() => {
    const viewport = scroll.current
    if (!viewport) return
    const position = prependReading.current
    prependReading.current = undefined
    if (position) {
      restoreReadingPosition(viewport, position)
      previousTop.current = viewport.scrollTop
    }
    if (!jumpEvent || displayed.current !== thread || active.current !== pack || page !== 'Chats') return
    if (councilReportKey) setTranscriptReport(councilReportKey)
    if (jumpIndex >= 0) {
      if (jumpIndex < historyStart)
        setHistoryStarts(starts => ({ ...starts, [historyKey]: chatTimeline[jumpIndex].id }))
      const folded = operatorRuns.get(chatTimeline[jumpIndex].id)
      if (folded && !openOperatorLanes.has(folded.head)) {
        setOpenOperatorLanes(current => new Set(current).add(folded.head))
        return
      }
      const findRow = (id: string) => viewport.querySelector<HTMLElement>('#' + CSS.escape(id))
      const exact = findRow(jumpEvent)
      const hit = exact?.matches('.consult-anchor') ? exact.parentElement
        : exact ?? findRow(chatTimeline[jumpIndex].id)
      if (hit) revealChatMessage(hit)
    } else if (olderHistory && !data?.events.some((event: Row) => event.id === jumpEvent)) {
      if (historyLoads.current.has(historyKey)) return
      const jump = chatJump
      void loadHistory(thread, { through: jumpEvent }).then(loaded => { if (!loaded) setChatJump(current => current === jump ? undefined : current) },
        () => setChatJump(current => current === jump ? undefined : current))
      return
    }
    setChatJump(undefined)
  }, [historyKey, visibleStart, chatJump, jumpIndex, page, data, openOperatorLanes])
  useEffect(() => watchTranscriptMotion(() => {
    if (follow.current && scroll.current) transcriptMotion.follow(scroll.current, true)
  }), [transcriptMotion])
  useLayoutEffect(() => {
    const root = scroll.current
    if (!root) return
    const stopWatching = watchTranscriptGeometry(root, () => {
      if (follow.current && scroll.current === root) transcriptMotion.follow(root)
    })
    return () => {
      stopWatching()
      transcriptMotion.stop()
      clearTranscriptJump()
    }
  }, [pack, thread, page, loading, !!agent, showCouncilResults, transcriptMotion])
  const composerValue = pendingFile?.caption ?? draft
  useLayoutEffect(() => {
    const field = composer.current
    if (!field) return
    field.style.height = '33px'
    field.style.height = Math.max(33, Math.min(138, field.scrollHeight)) + 'px'
  }, [composerValue, page, thread, showCouncilResults])
  const previousFileDraft = useRef({ draftScope, fileBatch })
  useLayoutEffect(() => {
    const previous = previousFileDraft.current
    previousFileDraft.current = { draftScope, fileBatch }
    const viewport = scroll.current
    if (!viewport || !follow.current || previous.draftScope !== draftScope || previous.fileBatch === fileBatch) return
    // The staged-file tray changes the viewport without adding an event.
    viewport.scrollTop = viewport.scrollHeight
    previousTop.current = viewport.scrollTop
  }, [draftScope, fileBatch])
  const droppingToChat = !ch?.surface && !fileTarget && dropping === 'files' && page === 'Chats' && !!agent && !modal && !uploads && !removing && !palette && !document.querySelector('dialog[open]')
  const origin =
    ch?.peer && data?.threads.find((x: Row) => x.owner === ch.peer && !x.peer && !x.surface && !data.groups.some((g:Row)=>g.id===x.id))
  type Visit = Pick<Location, 'pack' | 'page' | 'thread'> & { section: string; parents: Location[] }
  const [visits] = useState(() => visitHistory<Visit>((a, b) =>
    a.pack === b.pack && a.page === b.page && a.section === b.section &&
    ((a.page !== 'Chats' && a.page !== 'Apps') || a.thread === b.thread)))
  const section = destination.page === page ? destination.section : ''
  const ready = !!data
  useLayoutEffect(() => {
    if (pack && ready && (page !== 'Chats' || ch)) visits.visit({pack, page, thread, section, parents: previous.current.slice()})
  }, [visits, pack, ready, page, thread, section, !!ch])
  useEffect(() => {
    function travel(event: KeyboardEvent) {
      const direction = visitDirection(event)
      if (!direction || !data || document.querySelector('dialog[open], [aria-modal="true"], [role="menu"], .popover[open]')) return
      event.preventDefault()
      const target = visits.move(direction, entry => entry.pack !== pack || entry.page !== 'Chats' ||
        data.threads.some((t: Row) => t.id === entry.thread))
      if (!target) return
      const restore = () => {
        if (target.pack !== pack) selectPack(target.pack)
        if (target.page === 'Chats') nav(target.thread)
        else { closeTools(); setInspected(''); T(target.thread); Page(target.page) }
        previous.current = target.parents.slice()
        setDestination(d => ({page:target.page, section:target.section, key:d.key + 1}))
      }
      if (target.page === 'Command Center' || target.pack === commandCenterPack)
        void enterCenter(restore, target.pack === commandCenterPack)
      else restore()
    }
    window.addEventListener('keydown', travel)
    return () => window.removeEventListener('keydown', travel)
  })
  function closePair() {
    const back=previous.current.pop()
    if(!back||back.pack!==pack) { if(origin)nav(origin.id);else goWorkspace('Dashboard');return }
    T(back.thread);Page(back.page);setDrawer(back.drawer);setInspected(back.inspected)
    requestAnimationFrame(()=>{const target=back.focus?.isConnected?back.focus:back.page==='Chats'?composer.current:null;target?.focus({preventScroll:true})})
  }
  useEffect(()=>{
    if(page!=='Chats'||!ch?.peer)return
    const escape=(e:KeyboardEvent)=>{
      if(e.key!=='Escape'||e.defaultPrevented||e.repeat||e.isComposing||drawer||details||apps.current||document.querySelector('dialog[open], [role="menu"], .popover[open]'))return
      e.preventDefault();closePair()
    }
    window.addEventListener('keydown',escape)
    return()=>window.removeEventListener('keydown',escape)
  })
  const workspacePage = page==='Chats' && ch?.peer ? previous.current.findLast(l=>l.page!=='Chats')?.page : page
  const showingTasks = workspacePage === 'Tasks' && !!data
  useEffect(() => {
    if (!showingTasks) return
    let live = true
    api.command('taskHistory', { pack }).then(
      (archive: Row) => { if (live) setTaskArchive({ pack, tasks: archive.tasks, roots: archive.roots, replied: archive.replied }) },
      (error: Error) => { if (live) E(error.message) })
    return () => { live = false }
  }, [pack, showingTasks])
  const archive = taskArchive?.pack === pack ? taskArchive : undefined
  const archived = new Set(archive?.tasks.map(task => task.id))
  const taskList = archive ? [...archive.tasks.map(task => tasksById.get(task.id) ?? task), ...tasks.filter(task => !archived.has(task.id))] : tasks
  const taskRoots = new Map<string, Row>([...(archive?.roots ?? []), ...(data?.roots ?? [])].map((root: Row) => [root.id, root]))
  const taskReplied = new Set([...replied, ...(archive?.replied ?? [])])

  const formValue = (f: FormData, key: string) => String(f.get(key) ?? '')
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget),
      v = (k: string) => formValue(f, k)
    let result
    if (modal === 'New Pack') {
      if (creatingPack.current) return
      creatingPack.current = true
      setPackPending(true)
      const workspace = { repositoryUrl: v('repositoryUrl'), homebase: v('homebase'), instructionMode: v('instructionMode'), instructionText: v('instructionText'), instructionFile: v('instructionFile') }
      try {
        const savedId = await api.command('createPack', { name: v('name'), workspace })
        selectPack(savedId)
        E('')
        await directory()
        const snapshot = await refresh()
        const currentHomebase = snapshot?.pack.workspace.homebase
        if (active.current === savedId && currentHomebase) goWorkspace('Team')
        result = true
      } catch (e) {
        E((e as Error).message)
      } finally {
        creatingPack.current = false
        setPackPending(false)
      }
    } else if (modal === 'Register executable')
      result = await act('register', { name: v('name'), path: v('path') })
    else if (modal === 'Request credential')
      result = await act('form', { thread, kind: 'secret', scope: v('scope') })
    else if (modal === 'Ask a teammate')
      result = await act('message', {
        thread,
        recipient: v('recipient'),
        text: v('question'),
        key: consultCommand.current,
        draft: !!consultDraft,
        fresh: consultDraft ? false : fresh,
      })
    else if (modal === 'Propose note')
      result = await act('form', {
        thread,
        kind: 'note',
        title: v('title'),
        text: v('text'),
      })
    if (result) {
      if (modal === 'Ask a teammate' && !consultDraft) F(false)
      M('')

    }
  }
  function followAfterSend(sentThread: string) {
    if (displayed.current !== sentThread) return
    setTranscriptFollow(true)
    if (scroll.current) transcriptMotion.follow(scroll.current)
  }
  async function editRejectedAttachment() {
    if (!pendingFile?.rejected || !fileBatch || sending.current.has(thread) || changingFiles.current.has(draftScope)) return
    changingFiles.current.add(draftScope)
    setFileChanging(scopes => [...scopes, draftScope])
    try {
      restoreFiles(draftScope, await fileStorage('reject', thread, { key: fileBatch.key }))
      apps.clearDraftItem()
      E('The files and caption are still in your draft. Select a new item, or send without an item.')
    } catch (error) {
      E((error as Error).message)
    } finally {
      changingFiles.current.delete(draftScope)
      setFileChanging(scopes => scopes.filter(id => id !== draftScope))
    }
  }
  async function submit(newTask = fresh) {
    if ((!draft.trim() && !fileBatch) || pendingFile?.rejected || !thread || sending.current.has(thread) || filesLoading || fileStageErrors[draftScope] || changingFiles.current.has(draftScope)) return
    const caption = pendingFile?.caption ?? draft
    const submittedFresh = pendingFile?.fresh ?? newTask
    let completedFiles = false
    const draftKey = 'draft:' + thread
    const edit = ownerInputRevision(pack, draftKey)
    function clearCaption() {
      if (ownerInputRevision(pack, draftKey) === edit && (ownerInput(pack, draftKey) ?? '') === caption) {
        if (setOwnerInput(pack, draftKey, null) === false) return false
        // The transcript can mount after the composer and its scroll ref is not draft ownership.
        if (loadedDraftScope.current === draftScope) {
          S('')
          F(false)
        }
      }
      return true
    }
    let reservation: Awaited<ReturnType<typeof reserveComposerSend>> | undefined
    if (!fileBatch && /^show (?:them|the variants) again[.!]?$/i.test(draft.trim())) {
      const last = [...events]
        .reverse()
        .find(
          (e) =>
            e.kind === 'card' &&
            data?.cards.find((c: Row) => c.id === e.body.id)?.kind === 'choice',
        )
      if (!last) {
        E('No variants in this conversation')
        return
      }
      setTranscriptFollow(false)
      document.getElementById(last.id)?.scrollIntoView({ block: 'start' })
      document
        .getElementById(last.id)
        ?.querySelector<HTMLButtonElement>('button[data-reopen]')
        ?.click()
    } else {
      sending.current.add(thread)
      let key = fileBatch?.key ?? crypto.randomUUID()
      setSendingMessages(messages => ({ ...messages, [draftScope]: key }))
      let releaseAttachment:(()=>void)|undefined
      try {
        if (fileBatch && durableFiles) {
          E('')
          setSendingFiles(scopes => [...scopes, draftScope])
          const item = apps.attachment
          const selection = item ? [item.app, item.version, item.id, item.revision] : null
          async function recordRejection(selected: boolean) {
            restoreFiles(draftScope, await fileStorage(selected ? 'markRejected' : 'reject', thread, { key }))
            return true
          }
          // Recover before touching the app. A receipt is positive evidence from
          // the original scope; a missing receipt says nothing about a late send.
          const receipt = pendingFile && await api.command('attachmentSendStatus', { pack, thread, key })
          if (receipt?.status === 'rejected') {
            await recordRejection(!!pendingFile?.selection)
            E(`Wolfpack didn’t send this attachment. ${receipt.message}`)
            return
          }
          if (receipt?.status !== 'accepted' || receipt.key !== key) {
            if (pendingFile && JSON.stringify(selection) !== JSON.stringify(pendingFile.selection))
              throw Error('This send is still unconfirmed. Restore the original selected app item to retry, or check Send again for a receipt. Nothing was resent.')
            const attachment = await apps.resolveAttachment()
            releaseAttachment = attachment.close
            // Commit the exact caption, bytes and task mode before the first dispatch.
            const saved: SavedFiles & {created: boolean} = await fileStorage('begin', thread, {
              key, pending: {caption, fresh: submittedFresh, selection},
            })
            restoreFiles(draftScope, saved)
            const intent = saved.pending!
            if (intent.rejected || JSON.stringify(selection) !== JSON.stringify(intent.selection))
              throw Error('The saved attachment attempt changed. Reopen this chat before sending.')
            const accepted = await act('attachFiles', {
              thread, key, files: saved.files, send: true, caption: intent.caption,
              fresh: intent.fresh, appSelection: attachment.selector, attachmentRetry: !saved.created,
            }, true, async () => {
              // A rejection of a retry does not settle the earlier attempt.
              if (!saved.created) return false
              return recordRejection(!!intent.selection)
            })
            if (accepted !== key) return
          } else {
            void refresh().catch(() => {})
          }
          completedFiles = true
          if (!clearCaption()) return
          try {
            restoreFiles(draftScope, await fileStorage('finish', thread, {key}))
          } catch {
            E('The attachment was sent, but its retry record could not be cleared. Check Send again for its receipt.')
            return
          }
        } else {
          const attachment = await apps.resolveAttachment()
          releaseAttachment = attachment.close
          if (fileBatch) {
            setSendingFiles(scopes => [...scopes, draftScope])
            const files = await encodeAttachments(fileBatch.files)
            if (!(await act('attachFiles', {thread, key, files, send: true, caption: draft, fresh: newTask,appSelection:attachment.selector}, true))) return
            setFileDrafts(all => all[draftScope]?.key === fileBatch.key ? { ...all, [draftScope]: null } : all)
          } else {
            const payload = {thread, text: draft, replyTo: replyDraft?.id, copiedQuote: replyDraft?.copiedQuote, fresh: newTask, appSelection:attachment.selector}
            if (!browser && !groupRoom && !council) {
              // Persist identity before dispatch. Retrying an uncertain submission must use the same key,
              // not turn a single owner message into a second task after a dropped reply or a restart.
              const selected = apps.attachment
              reservation = await reserveComposerSend(api.command, draftScope, draft, {
                ...payload,
                // An app view token can change when re-opening the same selected revision.
                appSelection: selected && { app: selected.app, version: selected.version, id: selected.id, revision: selected.revision },
              })
              key = reservation.key
              setSendingMessages(messages => ({ ...messages, [draftScope]: key }))
              }
            const sent = key
            setSendingTexts(texts => ({ ...texts, [sent]: { thread, text: draft, at: Date.now() } }))
            if (!(await act('message', {...payload, key}, true, reservation?.rejectBeforeAcceptance))) {
              setSendingTexts(texts => {
                const next = { ...texts }
                delete next[sent]
                return next
              })
              return
            }
          }
        }
        setSentMessages(messages => new Set(messages).add(key))
        window.setTimeout(() => setSentMessages(messages => {
          const next = new Set(messages)
          next.delete(key)
          return next
        }), 3000)
        setReplyDrafts(drafts => drafts[draftScope] === replyDraft ? { ...drafts, [draftScope]: undefined } : drafts)
        apps.clearDraftItem()
      } catch (e) {
        setSendingTexts(texts => {
          const next = { ...texts }
          delete next[key]
          return next
        })
        E((e as Error).message)
        return
      } finally {
        releaseAttachment?.()
        if (fileBatch) setSendingFiles(scopes => scopes.filter(scope => scope !== draftScope))
        setSendingMessages(messages => {
          const next = { ...messages }
          delete next[draftScope]
          return next
        })
        sending.current.delete(thread)
      }
      followAfterSend(thread)
    }
    if (!completedFiles) clearCaption()
    await reservation?.finish().catch(() => E('The message was sent, but Wolfpack could not clear its retry record. Check the conversation before sending the same text again.'))
  }
  const bind = ch
    ? JSON.parse(ch.binding)
    : { provider: 'ollama', model: 'llama3.2:3b' }
  const intentKey = 'model.intent:' + pack + ':' + thread
  let intent: (ModelSelection & { ref: string }) | undefined
  try {
    intent = JSON.parse(ownerInput(pack, intentKey) ?? 'null') ?? undefined
  } catch {}
  useEffect(() => {
    if (!intent || !data || !thread || page !== 'Chats') return
    const card = data.cards.find((c: Row) => c.id === intent.ref)
    if (!card) return
    if (
      card.state === 'cancelled' ||
      data.operations.some(
        (o: Row) => o.args?.ref === intent.ref && o.state === 'denied',
      )
    ) {
      setOwnerInput(pack, intentKey, null)
      return
    }
    if (
      !modal &&
      resumedCredential.current !== intent.ref &&
      data.grants.some((g: Row) => g.ref === intent.ref && g.enabled)
    ) {
      resumedCredential.current = intent.ref
      M('Conversation binding')
    }
  }, [data, thread, page, modal, intentKey])
  async function connectModel(value: ModelSelection) {
    const pendingCard = data?.cards.find(
      (c: Row) =>
        c.kind === 'secret' &&
        c.state === 'pending' &&
        c.scope?.expires > Date.now() &&
        c.scope?.operation === value.provider &&
        tasks.some((t) => t.id === c.task && t.thread === thread),
    )
    const ref =
      pendingCard?.id ??
      (await api.command('form', {
        pack,
        thread,
        kind: 'secret',
        scope: value.provider,
      }))
    setOwnerInput(pack, intentKey, JSON.stringify({ ...value, ref }))
    M('')
    const sameChat = () => route.current.pack === pack && route.current.thread === thread && route.current.page === 'Chats'
    if (sameChat()) setTranscriptFollow(true)
    await refresh()
    requestAnimationFrame(() => {
      if (sameChat() && follow.current && scroll.current)
        transcriptMotion.follow(scroll.current)
    })
  }
  async function applyModel(value: ModelSelection) {
    await api.command('bind', { pack, thread, binding: value })
    setOwnerInput(pack, intentKey, null)
    await refresh()
    M('')
  }
  const threadTasks = tasks.filter((t) => t.thread === thread && !t.automaticReview)
  // An earlier task can finish after newer messages, for example when an agent replies.
  const activityTaskIds = new Set(threadTasks.map((t) => t.id))
  const latestActivity = events.findLast((e) => activityTaskIds.has(e.task))
  const currentTask =
    threadTasks.find((t) => t.state === 'running') ??
    threadTasks.find((t) => t.state === 'queued') ??
    threadTasks.find((t) => t.id === latestActivity?.task) ??
    threadTasks.at(-1)
  const latestBlockedError = currentTask?.state === 'blocked'
    ? events.findLast(e => e.task === currentTask.id && e.kind === 'error' && !duplicateNotices.has(e.id))
    : undefined
  const statusText: Record<string, string> = {
    running: 'Working',
    queued: 'Queued',
    waiting_for_input: 'Waiting for your answer',
    waiting_for_approval: 'Needs your approval',
    review_pending: 'Ready for review',
    awaiting_delivery: 'Waiting for delivery',
    waiting_for_teammate: 'Waiting for a teammate',
    interrupted: 'Last task interrupted',
    blocked: 'Last task blocked',
  }
  const specialists = currentTask?.state === 'waiting_for_teammate'
    ? consultations.filter(c => c.continuation === currentTask.id) : []
  const teamWaiting = specialists.length > 1
  const stoppedPeer = specialists.length === 1 && !specialists[0].answer && !specialists[0].unavailable
    ? tasks.find(t => t.id === specialists[0].child && ['blocked', 'interrupted'].includes(t.state))
    : undefined
  const status = data?.pack.paused
    ? 'Pack paused'
    : currentTask && (serialTasks.has(currentTask.id) || [...conversationWork.values()].some(task=>task.id===currentTask.id)) ? ''
    : currentTask && data?.issueBatchTasks?.includes(currentTask.id) ? 'Tracking GitHub issues'
    : stoppedPeer ? (member(stoppedPeer.owner)?.name ?? 'Your teammate') + ' stopped before replying'
    : teamWaiting ? `Heard from ${specialists.filter(c => c.answer).length} of ${specialists.length} specialists`
    : currentTask && !(currentTask.state === 'blocked' && data?.routineChat?.notices[currentTask.id]?.recoveredAt) && statusText[currentTask.state]
  const replies = [...conversationTurns.values()].filter(turn => !operatorLaneLabel(visibleEvents.get(turn.id) ?? {}))
  const pendingReply = replies.find(turn => turn.state === 'running') ?? replies.find(turn => turn.state === 'queued')
  // Personal DMs use one trailing status, preferring tracked work to a queued follow-up.
  const directWork = ownerChat ? dockedWork.find(({ task }) => task.id === currentTask?.id) ?? dockedWork[0] : undefined
  const directRuntimeReply = ownerChat && !directWork && !pendingReply && status === 'Working' ? currentTask : undefined
  const followUps = latestFollowUps(chatTimeline, liveWork.values(), task => dockedTask(task) && (!ownerChat || directWork?.task.id === task.id))
  const pendingReplyProgress = pendingReply && (
    <div className="work-status chat-reply-progress">
      <Face agent={member(pendingReply.member) ?? agent} busy={pendingReply.state === 'running'} />
      <ActivityPhrase activity={pendingReply.state} ariaLabel="Replying" />
    </div>
  )
  async function answerAssignment(args: Row) {
    E('')
    try {
      const notice = await assignmentAnswerNotice(() => api.command('answerInput', { pack, ...args }))
      if (active.current === pack) await refresh().catch(() => {})
      return notice
    } catch (error) {
      E((error as Error).message)
      return ''
    }
  }
  function decisionContent(e: Row, inChat = false) {
    return e.kind === 'card' ? (
      <Card
        key={e.body.id}
        card={data?.cards.find(
          (c: Row) => c.id === e.body.id,
        )!}
        pack={pack}
        packName={data?.pack.name!}
        agent={member(e.author)?.name ?? ''}
        resume={tasks.find(task=>task.id===e.task)?.input}
        maintenance={maintenance}
        answerAssignment={answerAssignment}
        act={act}
        fail={E}
      />
    ) : e.kind === 'approval' ? (
      (() => {
        const o = data?.operations.find(
          (x: Row) => x.id === e.body.id,
        )
        if (!o) return null
        if(o.kind==='coding.edit')return <CodingResult pack={pack} member={e.author} id={o.id} label={'Review proposed edit to '+o.args.path}/>
        if (o.kind === 'team.assignment') {
          const name = member(o.args.member)?.name ?? 'Teammate'
          const pending = o.state === 'pending'
          const approved = o.state === 'completed'
          const saved = o.args.decision === 'rule'
          const decide = (decision: string) => act('approve', { id: o.id, decision })
          return <section className="card assignment-approval" aria-label="Background assignment approval">
            <span className="eyebrow">{pending ? 'Approval requested' : approved ? saved ? 'Allowed by your rule' : 'Approved' : o.state === 'denied' ? 'Denied' : 'Approval closed'}</span>
            <h3>{pending ? 'Start background work with ' + name : approved ? 'Assignment queued for ' + name : 'Background assignment for ' + name}</h3>
            <p>{o.args.question}</p>
            <details>
              <summary>Assignment details</summary>
              <p>{o.args.criteria}</p>
              {o.args.homebase && <p>Workspace <code>{o.args.homebase}</code></p>}
              <p>A saved rule applies to the same teammate, workspace, and exact assignment.</p>
            </details>
            {pending && <div className="assignment-approval-actions">
              <Button variant="default" onClick={() => decide('once')}>Allow once</Button>
              <Button onClick={() => decide('always')}>Always allow this assignment</Button>
              <Button onClick={() => decide('deny')}>Deny</Button>
            </div>}
            {o.args.child && <Button onClick={() => goWorkspace('Tasks', o.args.child)}>View assignment</Button>}
            {o.args.rule && <Button onClick={() => decide('forget')}>Remove saved rule</Button>}
          </section>
        }
        if (o?.kind === 'note.edit')
          return (
            <DocumentReview
              operation={o}
              pack={pack}
              thread={e.thread}
              act={act}
              openNote={(id) => {
                goWorkspace('Knowledge',id)
              }}
            />
          )
        return (
          <section className="card">
            <span className="eyebrow">
              Action approval · {o.state}
            </span>
            <h3>
              {o.kind === 'note.create'
                ? 'Create shared note'
                : 'Allow credential use'}
            </h3>
            {o.kind === 'grant.use' ? (
              <p>
                Allow{' '}
                {member(o.args.member)?.name ?? member(e.author)?.name ?? 'Agent'} in{' '}
                {data?.pack.name} to use this credential for{' '}
                {o.args.authority} with{' '}
                {sourceName(o.args.destination)} on this Mac.
              </p>
            ) : (
              <pre>{JSON.stringify(o.args, null, 2)}</pre>
            )}
            {o.state === 'pending' && (
              <>
                <p className="handoff-next"><strong>After approval</strong><br />
                  {o.kind === 'note.create' ? 'Create the shared note and resume the assignment.' :
                    'Resume the assignment with permission for the credential use shown here.'}
                </p>
                <Button
                  variant="default"
                  onClick={() =>
                    act('approve', { id: o.id, allow: true })
                  }
                >
                  Approve exact action
                </Button>{' '}
                <Button
                  onClick={() =>
                    act('approve', { id: o.id, allow: false })
                  }
                >
                  Deny
                </Button>
              </>
            )}
          </section>
        )
      })()
    ) : e.kind === 'report' ? (
      (() => {
        const r = data?.reports.find(
          (r: Row) => r.id === e.body.id,
        )
        const original = inChat && events.find(
          (item) =>
            item.task === e.task &&
            item.kind === 'text' &&
            item.author === e.author &&
            item.body.text === r?.content,
        )
        return (
          r && (
            <section className="card contribution">
              <h3>
                {r.status === 'proposed'
                  ? 'Review contribution'
                  : r.status === 'accepted'
                    ? 'Contribution accepted'
                    : 'Revision requested'}
              </h3>
              {original ? (
                <button
                  className="original-message"
                  onClick={() => jumpToChatMessage(original.id)}
                >
                  View original message{' '}
                  <ArrowUpRight size={12} />
                </button>
              ) : (
                <p>{r.content}</p>
              )}
              <small>Version {r.version.slice(0, 12)}</small>
              {r.status === 'proposed' && (
                <>
                  <Button
                    variant="default"
                    onClick={() =>
                      act('review', {
                        id: r.id,
                        version: r.version,
                        decision: 'accepted',
                      })
                    }
                  >
                    Accept contribution
                  </Button>
                  <form
                    onSubmit={(ev) => {
                      ev.preventDefault()
                      void act('review', {
                        id: r.id,
                        version: r.version,
                        decision: 'revision',
                        feedback: new FormData(
                          ev.currentTarget,
                        ).get('feedback'),
                      })
                    }}
                  >
                    <label>
                      Revision feedback
                      <input name="feedback" required />
                    </label>
                    <Button>Request revision</Button>
                  </form>
                </>
              )}
            </section>
          )
        )
      })()
    ) : null
  }
  const openingFailure = !data && packFailure?.pack === pack ? packFailure.message : undefined
  const desktopNotifications = !browser && page === 'Pack notifications' && !!data
  const connecting = localSetup && (!onboard || onboard.stage === 'connect')
  const packColor = data?.pack?.id === pack ? data.pack.colorTheme : packs.find(p => p.id === pack)?.colorTheme
  const packChat = !browser && !connecting && (!onboard || onboard.stage === 'done') && page === 'Chats' && pack !== commandCenterPack &&
    !!data?.pack && data.pack.id === pack && !data.workshop && !!agent
  return (
    <>
    {connecting && <ConnectModel model={onboard?.stage === 'connect' ? onboard.model : undefined} recheck={() => setOnboardCheck(value => value + 1)} />}
    <OpenItemContext.Provider value={page==='Chats' && agent && !ch?.peer && !group && !details ? apps.openItem : null}>
    <div className={onboard?.stage === 'alpha' ? 'pack-shell onboarding-focus' : 'pack-shell'} data-pack-chat={packChat || undefined}
      style={{...(onboard?.stage === 'alpha' ? {} : leftMenus.style), ...packColorStyle(packColor), ...(packChat ? packChatStyle(packColor) : {})}} inert={connecting}>
      <PacksColumn packs={packs} pack={pack} loading={loading} refresh={refreshPackRail}
        resize={leftMenus.packs}
        create={canCreatePack ? () => void newPackWithMason().catch(() => M('New Pack')) : undefined}
        commandCenterOpen={page === 'Command Center'}
        openCommandCenter={() => void enterCenter(() => {
          closeTools()
          setInspected('')
          goWorkspace('Command Center')
        })}
        settingsOpen={page === 'Settings'}
        workshop={() => void openWorkshop().catch(e => E(e.message))}
        workshopOpen={!!data?.workshop}
        workshopNews={data?.workshopNews ?? 0}
        openSettings={() => {
          closeTools()
          setInspected('')
          goWorkspace('Settings')
        }}
        select={(id, notifications) => {
          if (id !== pack) {
            let resume: DesktopNavigation | undefined
            if (!notifications && id !== commandCenterPack) {
              try { resume = api.maintenanceStorage?.('readPackNavigation', { pack: id }) }
              catch (error) { E((error as Error).message) }
            }
            selectPack(id, 'switcher', resume)
          }
          if (notifications) {
            closeTools()
            setInspected('')
            Page('Pack notifications')
          }
        }}/>
    <div className={details || councilPanelOpen || groupPanelOpen || apps.current?.placement==='side' ? 'app with-details' : 'app'} ref={appRoot}>
      <Rail
        resize={leftMenus.chat}
        fileTarget={fileTarget}
        hasIssueRemote={!!issueSource.remote}
        reorder={order => void act('agentOrder', { order })}
        toolsOpen={drawer==='tools'}
        toggleTools={() => { setInspected(''); setDrawer(open => open === 'tools' ? null : 'tools') }}
        inspect={inspect}
        jumpToLatest={jumpToLatest}
        commands={showCommands}
        setPattern={(a, pattern) =>
          void act('agentPattern', { id: a.id, pattern })
        }
        setColor={(a, color) => void act('agentColor', { id: a.id, color })}
        onRemove={(a) => {
          E('')
          setRemoving({ ...a, pack })
        }}
        packs={packs}
        pack={pack}
        agents={agents}
        data={data}
        thread={thread}
        page={page}
        onPage={(page) => {
          closeTools()
          setInspected('')
          goWorkspace(page)
        }}
        openArchive={() => { closeTools(); setInspected(''); goWorkspace('Settings', 'Archived') }}
        packOpen={drawer==='pack'}
        togglePack={()=>{setInspected('');if(drawer==='pack'&&page==='Dashboard'){closeTools();return}if(pack)goWorkspace('Dashboard');setDrawer('pack')}}
        modal={M}
        nav={nav}
        openWolfChat={openWolfChat}
        wolfPins={wolfPins}
        toggleWolfPin={canPinWolves ? togglePin : undefined}
      />
      {drawer && <WorkspaceDrawer mode={drawer} page={page} pack={pack}
        current={data?.pack ?? packs.find(p => p.id === pack)}
        close={closeTools} select={goWorkspace}/>}
      {pickerPack && pickerPack===pack && data && <React.Suspense fallback={null}><PackIconPicker current={data.pack.icon}
        packName={data.pack.name} close={()=>setPickerPack('')} save={async icon=>{
          if(active.current!==pickerPack)return false
          const saved=await act('packIcon',{pack:pickerPack,icon});if(saved)await directory();return !!saved
        }}/></React.Suspense>}
      <main>
        {(!desktopNotifications || returnToChief) && <header className="titlebar">
          {(groupRoom || agent) && page === 'Chats' && <h1 className="sr-only">{groupRoom?.title ?? name}</h1>}
          {!desktopNotifications && <div className={data?.workshop ? 'pack-title workshop-title' : 'pack-title'}>
            {data?.workshop ? <Wrench size={16} /> : <Folder size={14} />}
            {data?.workshop ? 'Workshop' : data?.pack.name ?? 'Wolfpack'}
          </div>}
          {(groupRoom || agent) && page === 'Chats' ? (
            <button type="button" className={groupRoom ? 'identity group-chat-identity' : 'identity'} id={groupRoom ? 'group-details-trigger' : council ? 'council-settings-trigger' : undefined}
              aria-label={groupRoom ? 'Group details for ' + groupRoom.title : (council ? 'Council settings for ' : 'Agent details for ') + name}
              aria-expanded={groupRoom ? groupPanelOpen : council ? councilPanelOpen : inspected === agent?.id}
              aria-controls={(groupRoom ? groupPanelOpen : council ? councilPanelOpen : inspected === agent?.id) ? 'right-sidebar' : undefined}
              onClick={() => {
                if (groupRoom) selectInspection(groupPanelOpen ? '' : groupPanelKey)
                else if (council) {
                  if (councilPanelOpen) selectInspection('')
                  else showCouncilPanel('Setup')
                } else if (agent) selectInspection(inspected === agent.id ? '' : agent.id)
              }}>
              {groupRoom ? <GroupChatIcon appearance={groupAppearance} /> : council ? <span className="council-identity-icon"><Landmark size={17} aria-hidden="true"/></span> : <Face agent={agent} />}
              <strong>{groupRoom?.title ?? name}</strong>
              {!groupRoom && agent && !ch?.peer && <span className="identity-role">· {ch?.surface === 'slack' ? 'Slack' : council ? 'Council' : agent.description || agent.role}</span>}
              <PanelRight size={12} aria-hidden="true" />
            </button>
          ) : !desktopNotifications && pack && page !== 'Settings' && page !== 'Edit Pack' ? (
            <h1 className="page-title">{page}</h1>
          ) : null}
          <div className="header-right">
            {returnToChief && (
              <Button variant="ghost" onClick={returnToChief}>
                <ArrowLeft aria-hidden="true" /> Return to Chief
              </Button>
            )}
            {window.wolfpack && page === 'Chats' && ch && !ch.peer && !group && !council &&
              <BrowserSession key={pack+':'+thread} pack={pack} thread={thread}/>}
            {ch?.peer && page === 'Chats' && (
              <Button variant="ghost" aria-label="Close chat" onClick={closePair}>
                <ArrowLeft />
                <span>Close chat</span>
              </Button>
            )}
            {agent && !groupRoom && page === 'Chats' && (
              <button
                className="engine-picker"
                aria-label={bind.provider + ' · ' + bind.model}
                title={'Choose a model · ' + sourceName(bind.provider)}
                onClick={() => M('Conversation binding')}
              >
                <Cpu size={14} />
                <span>{bind.model}</span>
                <ChevronDown size={12} />
              </button>
            )}
          </div>
        </header>}
        {council && page === 'Chats' && (
          <CouncilBar
            agents={agents}
            members={councilMembers}
            artifacts={(data?.councilArtifacts ?? []).filter((x: Row) => x.council === council.id)}
            council={council}
            sessions={(data?.councils ?? []).filter((c: Row) => c.series === council.series).sort((a: Row, b: Row) => a.number - b.number)
              .map((c: Row) => ({ ...c, phase: (data?.councilSessions ?? []).filter((x: Row) => x.council === c.id).at(-1)?.phase }))}
            openSession={nav}
            session={councilSession}
            turns={(data?.councilTurns ?? []).filter((x: Row) => x.session === councilSession?.id)}
            murmurs={councilMurmurs}
            latest={(data?.councilReports ?? []).filter((r: Row) => r.session === councilSession?.id).at(-1)}
            verdict={() => setVerdict(thread)}
            temperature={councilReadings.length ? Math.round(councilReadings.reduce((a, b) => a + b, 0) / councilReadings.length) : undefined}
            pack={pack}
            fail={E}
            addIssue={async (issue) => !!(await act('councilIssue', { thread, issue }))}
            seatDelegate={async (markdown) => !!(await act('councilSeat', { thread, markdown }))}
            newSession={async (title) => {
              const id = await act('councilSession', { thread, title })
              if (id) nav(id)
              return !!id
            }}
            assess={async () => {
              const objective = draft.trim() || 'Evaluate the attached proposal from each lens and tell me whether we should pursue it.'
              if (await act('councilAssess', { thread, objective })) {
                S('')
                setOwnerInput(pack, 'draft:' + thread, '')
              }
            }}
            report={() => void act('councilReport', { thread })}
            hearing={councilHearing?.state === 'open' ? councilHearing : undefined}
            answered={councilDocket.filter((d: Row) => d.answer).length + ' of ' + councilDocket.length + ' answered'}
            invite={inviteOutsideAgent}
            watchLinks={() => setWatchLinks(thread)}
            seatInterviews={() => M('Seat interviews')}
            issueOutput={currentCouncilOutput ? councilOutputStatus(currentCouncilOutput.state) : undefined}
            showIssueOutput={() => showCouncilPanel('Issue output')}
          />
        )}
        {data?.switches.some((s: Row) => s.thread === thread) && (
          <div className="actions">
            Switch pending after this run{' '}
            <Button onClick={() => act('cancelSwitch', { thread })}>
              Cancel switch
            </Button>
          </div>
        )}
        {maintenance && data && (
          <div className="maintenance-notice" role="status">
            Planned server maintenance. This is the last loaded view; it will refresh automatically when the server is ready.
          </div>
        )}
        {err && err !== openingFailure && !(maintenance && err === deploymentDrainMessage) && (
          <div className="error" role="alert">
            {err}
            {err.startsWith('This job has used its ') &&
              draft.trim() &&
              ch &&
              !ch.peer &&
              !modal && (
                <button onClick={() => void submit(true)}>
                  Send as a new task
                </button>
              )}
            <button onClick={() => E('')} aria-label="Dismiss">
              ×
            </button>
          </div>
        )}
        {localSetup && page === 'Settings' && pack && pack !== commandCenterPack && data && (
          <FirstRunChecklist key={pack} pack={pack} homebase={data.pack.workspace.homebase ?? ''} compact={page !== 'Settings'}
            chooseHomebase={() => goWorkspace('Edit Pack')} />
        )}
        {(pack === commandCenterPack && !centerAccess.chief) || (page === 'Command Center' && !centerAccess.home) ? null :
          page === 'Command Center' ? <CommandCenter key={String(centerAccess.chief)} openChat={openCenterChat} canOpenChief={()=>checkCenterAccess(true)} openPack={id=>selectPack(id,'switcher')} canUseChief={centerAccess.chief}/> : page === 'Workshop setup' ? <WorkshopSetup packs={packs} open={()=>{void openWorkshop().then(directory).catch(e=>E(e.message))}} cancel={()=>Page('Chats')}/> : !pack ? (
          <section className="empty welcome">
            <div className="pack-faces" aria-hidden="true">
              <Face brand />
              <Face agent={{ name: 'Keeper', avatar: 'K' }} />
            </div>
            <h2>{loading ? 'Opening Wolfpack…' : 'Start your first Pack'}</h2>
            <p>
              A space for your project and the agents
              <br />
              you bring into it.
            </p>
            {!loading && localSetup && <FirstRunChecklist homebase={firstRunHomebase}
              chooseHomebase={async () => {
                const folder = await api.command('pickHomebase')
                if (folder) setFirstRunHomebase(folder)
              }} />}
            <Button variant="default" onClick={() => M('New Pack')}>
              Create Pack <ArrowUpRight />
            </Button>
            {!loading && connection.state !== 'connected' && <Button onClick={() => void openVault('global')}>Open global secrets</Button>}
            {localSetup && packs.length === 0 ? (
              <details className="first-run-server-connection">
                <summary>Connect to another server</summary>
                <ServerConnection />
              </details>
            ) : <ServerConnection />}
          </section>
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
          <>
            {!agent ? (
              <section className="empty first-agent">
                <h2>Add your first agent</h2>
                <div className="actions">
                  {data?.pack.workspace.homebase && (
                    <Button variant="default" onClick={() => goWorkspace('Team')}>
                      Open Pack builder
                    </Button>
                  )}
                  <Button
                    variant={data?.pack.workspace.homebase ? 'outline' : 'default'}
                    onClick={() => M('Add agent')}
                  >
                    Add agent
                  </Button>
                </div>
              </section>
            ) : (
              <>
                {upNext && <UpNext next={upNext} open={openReceipt} paused={!!data.pack.paused} />}
                {!!queueItems.length && <IssueQueue key={queueBatch} items={queueItems} act={act} agent={agent.name}
                  ask={question => draft.endsWith(question) ? composer.current?.focus() : addPreviewToDraft(question)}/>}
                {!data?.githubActivityVersion && !!data?.chatMergeStatuses?.[thread]?.length && (
                  <LiveBabysitter key={"babysitter:"+thread} rows={data.chatMergeStatuses[thread]} pack={pack} onError={E} />
                )}
                {council && <CouncilBench agents={agents} members={councilMembers} murmurs={councilMurmurs} temperatures={councilTemperatures} guest={councilHearing?.state === 'open' ? councilHearing : undefined}/>}
                {council && watchLinks === thread && <CouncilWatchLinks pack={pack} thread={thread} name={council.name} close={() => setWatchLinks('')}/>}
                {invite?.thread === thread && <CouncilInvite invite={invite} close={() => setInvite(undefined)} end={() => { void act('councilHearingEnd', { thread }); setInvite(undefined) }}/>}
                {council && councilSession && verdict === thread && (() => {
                  const reports = (data?.councilReports ?? []).filter((r: Row) => r.session === councilSession.id)
                  const report = reports.at(-1)
                  return <CouncilVerdict
                    title={council.name + (council.title ? ' · ' + council.title : '')} objective={councilSession.objective ?? ''}
                    members={councilMembers} agents={agents} temperatures={councilTemperatures} pack={pack} fail={E}
                    assessments={(data?.councilAssessments ?? []).filter((a: Row) => a.session === councilSession.id)}
                    positions={(data?.councilPositions ?? []).filter((x: Row) => x.session === councilSession.id)}
                    posts={(data?.councilPosts ?? []).filter((x: Row) => x.session === councilSession.id)}
                    report={report && {...report, at: reports[0].at}} brief={(data?.councilBriefs ?? []).find((b: Row) => b.report === report?.id)}
                    events={timeline} streams={(data?.councilStreams ?? []).filter((x: Row) => x.thread === thread)}
                    send={async text => { if (!(await act('message', {thread, text, key: crypto.randomUUID()}))) throw Error('The question was not sent.') }}
                    close={() => setVerdict('')}/>
                })()}
                {council && showCouncilResults && latestCouncilReport && councilReportKey && (
                  <CouncilResults key={councilReportKey}
                    title={council.name + (council.title ? ' · ' + council.title : '')}
                    report={latestCouncilReport} pack={pack} fail={E} verdict={() => setVerdict(thread)}
                    transcript={() => setTranscriptReport(councilReportKey)}
                    invite={councilSession?.phase === 'assessed' ? inviteOutsideAgent : undefined}
                    pending={councilHearing?.state === 'open'}
                    members={councilMembers} agents={agents} temperatures={councilTemperatures}
                    assessments={(data?.councilAssessments ?? []).filter((a: Row) => a.session === councilSession?.id)}
                    positions={(data?.councilPositions ?? []).filter((r: Row) => r.session === councilSession?.id)}
                    posts={(data?.councilPosts ?? []).filter((r: Row) => r.session === councilSession?.id)}/>
                )}
                <div className={council ? 'council-stage' : 'chat-stage'}>
                {council && councilSession && (
                  <aside className="council-side" aria-label="Assessments">
                    {councilHearing && <CouncilDocket hearing={councilHearing} docket={councilDocket} members={councilMembers}/>}
                    <CouncilAssessments live={councilSession.phase === 'assessing'} agents={agents} members={councilMembers}
                      murmurs={councilMurmurs} temperatures={councilTemperatures}
                      streams={(data?.councilStreams ?? []).filter((x: Row) => x.thread === thread)}
                      assessments={(data?.councilAssessments ?? []).filter((a: Row) => a.session === councilSession.id)}
                      positions={(data?.councilPositions ?? []).filter((x: Row) => x.session === councilSession.id)}/>
                  </aside>
                )}
                <div
                  key={thread}
                  className="transcript"
                  ref={scroll}
                  style={followingLatest ? { overflowAnchor: 'none' } : undefined}
                  onWheel={e => {
                    if (!e.ctrlKey && e.deltaY < 0 && follow.current && e.currentTarget.scrollHeight > e.currentTarget.clientHeight) {
                      setTranscriptFollow(false)
                      pinHistory()
                    }
                  }}
                  onScroll={(e) => {
                    const el = e.currentTarget
                    const wasFollowing = follow.current
                    const next = followsAfterScroll(el, previousTop.current, wasFollowing)
                    if (next !== wasFollowing) {
                      setTranscriptFollow(next)
                      if (!next) pinHistory()
                    }
                    if (next && atTranscriptEnd(el)) finishTranscriptJump()
                    previousTop.current = el.scrollTop
                  }}
                >
                  {timeline.length === 0 && (council
                    ? <CouncilWelcome name={council.name} subtitle={currentCouncilSettings.subtitle} description={currentCouncilSettings.description}
                        rounds={currentCouncilSettings.rounds} open={()=>showCouncilPanel('Setup')}/>
                    : <AgentProfilePreview agent={agent} title={agent.name} label={'Chat with ' + agent.name}>
                      <button
                        className="start-chat"
                        onClick={() => composer.current?.focus()}
                      >
                        Start a conversation <ArrowUpRight size={14} />
                      </button>
                    </AgentProfilePreview>
                  )}
                  {(visibleStart > 0 || !!olderHistory) && (
                    <Button className="transcript-earlier" variant="ghost" onClick={loadEarlierMessages}>
                      Load earlier messages
                    </Button>
                  )}
                  {chatTimeline.slice(visibleStart).map((slot, visibleIndex) => operatorLaneSlot(slot, visibleIndex === 0, () => {
                    const index = visibleStart + visibleIndex
                    if (slot.kind === 'github_activity') return <GithubActivity key={slot.id} id={slot.id} body={slot.body}
                      author={member(slot.author)?.name ?? 'Wolfpack'} open={url => openReceipt({kind:'external',id:url})}/>
                    const searches = councilSearches.get(slot.id)
                    if (searches) return <CouncilSearchActivity key={slot.id} pack={pack} searches={searches} member={member} />
                    const handoff = handoffBatches.get(slot.id)
                    if (handoff) {
                      const errors = handoff.events.filter(event => event.kind === 'error')
                      const retryShown = new Set<string>()
                      const peers: SpecialistContact[] = [...handoff.members.values()].map(consult => {
                        const child = tasksById.get(consult.child)
                        const lead = tasksById.get(consult.continuation)
                        const contact = contactByChild.get(consult.child)
                        const delivery = outbox.get(contact?.body.id)?.state
                        const stopped = child?.state === 'cancelled' || cancelledRoots.has(child?.root)
                        const retry = [child, lead].find(task => task && ['blocked', 'interrupted'].includes(task.state))
                        const canRetry = !!retry && !retryShown.has(retry.id) && !stopped && !consult.unavailable
                        if (canRetry) retryShown.add(retry.id)
                        const answer = handoff.events.find(event => event.kind === 'orchestration_receipt' && event.body.target?.id === consult.answer)
                        return {
                          id:consult.child,
                          agent: member(consult.member) ?? data?.removed.find((a: Row) => a.id === consult.member),
                          thread: contact?.body.pair ?? child?.thread,
                          answer: !!consult.answer, answerEvent: answer?.body.target?.id,
                          delivered: delivery === 'persisted',
                          unavailable: consult.unavailable ?? (delivery === 'unknown' ? 'Delivery unconfirmed' : undefined),
                          state: child?.state, criteria: child?.criteria, background: !!consult.background,
                          recovery: canRetry ? {
                            label: 'Retry ' + (member(retry.owner)?.name ?? 'agent') + '’s reply',
                            run: () => act('retry', {id:retry.id}),
                          } : undefined,
                          followup: !stopped && lead?.state === 'completed' && forwardedTasks.has(lead.id)
                            ? {label:'Get ' + (member(lead.owner)?.name ?? 'the lead') + '’s take', run:()=>act('finishConsultation',{thread,id:consult.child})}
                            : !stopped && lead?.state === 'waiting_for_teammate' && retry && retry.id === child?.id && !consult.answer
                              ? {label:'Continue with available replies',run:()=>act('finishWithReplies',{id:lead.id,thread})}
                              : undefined,
                        }
                      })
                      return <TeamConsultation key={slot.id} id={slot.id} peers={peers} open={nav}
                        aliases={handoff.events.slice(1).map(event=>event.id)}
                        errors={errors.map(event=>String(event.body.text ?? '')).filter(Boolean)} />
                    }
                    if (slot.kind==='orchestration_receipt') {
                      const receipts = mergeReceipts.get(slot.id)
                      return receipts ? <MergeReceipts key={slot.id} receipts={receipts} open={openReceipt} />
                        : <ReceiptLine key={slot.id} receipt={slot.body} open={openReceipt} />
                    }
                    const live = slot.kind==='live_message' ? liveMessages.get(slot.id) : undefined
                    const taskId = live?.source?.startsWith('task/') ? live.source.slice(5) : undefined
                    const supervisor = !!live && live.source === 'build-pool/'+agent.id
                    const batchItems = taskId || supervisor ? serialIssues.filter(item=>item.batch===(supervisor?buildBatch:taskId)) : []
                    const liveTask = taskId && !batchItems.length ? liveWork.get(taskId) : undefined
                    const inlineResult = liveTask?.result ? visibleEvents.get(liveTask.result) : undefined
                    if (liveTask && !inlineResult && dockedTask(liveTask)) return null
                    const e = inlineResult ?? slot
                    const messageKey = e.body.requestKey ?? e.id
                    const followUp = followUps.get(e.id)
                    const received = e.author === 'owner' && (sentMessages.has(messageKey) || sendingKey === messageKey)
                    const nextEvent = timeline[index + 1]
                    if (liveTask?.state === 'waiting_for_user' && liveTask.pendingInput === nextEvent?.id &&
                      nextEvent?.kind === 'card' && nextEvent.body.ownerQuestion) return null
                    const appSource = e.body.appContext?.title || e.body.appAction
                    const retryStopped = conversationTurns.get(e.id)?.state === 'stopped'
                    const retryConversation = e.kind === 'error' && conversationTurns.get(e.body.conversationTurn)?.state === 'failed'
                    const renderEntry = (content: React.ReactNode) => {
                      if (!content && !live && !batchItems.length && !appSource && !retryStopped && !retryConversation) return null
                      return <article
                      id={slot.id}
                      key={slot.id}
                      {...(e.kind==='live_message' ? {} : messageActions.props(e))}
                      className={
                        'entry ' +
                        (previousTimeline.current.thread === thread &&
                        !previousTimeline.current.ids.has(slot.id)
                          ? 'arriving '
                          : '') +
                        (e.author === 'owner' ? 'mine ' : '') +
                        (e.body.sending ? 'sending ' : '') +
                        (council && e.kind === 'text' && member(e.author) ? 'council-voice ' : '') +
                        'entry-' +
                        e.kind
                      }
                      style={council && member(e.author) ? voice(member(e.author)) : undefined}
                    >
                      <div className="by">
                        {(!live || live.source) && member(e.author) && <Face agent={member(e.author)} />}
                        {live && !live.source ? live.app : e.author === 'owner'
                          ? operatorLaneLabel(e) ?? (['text', 'upload'].includes(e.kind) &&
                             chatTimeline[index - 1]?.author === 'owner' &&
                             ['text', 'upload'].includes(chatTimeline[index - 1].kind) ? null : 'You')
                          : (member(e.author)?.name ?? e.body.guest ?? 'Wolfpack')}{e.body.routine && <>
                            {' · '}
                            <button className="chat-routine-link" title="View in Routines" onClick={() =>
                              goWorkspace('Routines', e.body.routineId ?? data?.routineChat?.notices[e.task]?.routine ?? (e.task ? 'delivery/' + e.task : ''))
                            }>
                              {String(e.body.routine).replace(/^Scheduled reply (\d+(?: of \d+)?)$/, 'Routine · $1')}
                            </button>
                          </>}{' '}
                        {(e.teammate_topic || e.profile_field) && (
                          <Popover
                            className="remembered"
                            label={
                              e.profile_field
                                ? 'Pack profile detail'
                                : 'Remembered instruction'
                            }
                            trigger={<Bookmark size={13} />}
                          >
                            <p>
                              {e.profile_field
                                ? `Saved to ${agent.name}’s Pack profile · ${e.profile_field}`
                                : `${agent.name} uses this instruction when a teammate asks about ${e.teammate_topic}.`}
                            </p>
                            <button
                              onClick={() =>
                                act('unshareRelay', { thread, id: e.id })
                              }
                            >
                              {e.profile_field
                                ? 'Remove from profile'
                                : 'Forget instruction'}
                            </button>
                          </Popover>
                        )}
                        <time>
                          {displayTime(e.at)}
                        </time>
                        {received && <SentCheck />}
                        {e.author === 'owner' && e.id !== pendingReply?.id && conversationTurns.get(e.id)?.state === 'queued'
                          && <span role="status">Queued</span>}
                      </div>
                      {inlineResult && <span id={inlineResult.id} aria-hidden="true"/>}
                      {!liveTask && e.kind==='text' && e.author!=='owner' && <DeliveryStatus task={e.body} />}
                      {liveTask && <ConversationTask key={liveTask.id} pack={pack} task={liveTask} {...activityExpansion(liveTask.id)} replyComplete={!!inlineResult} execution={tasksById.get(liveTask.id)} act={act} paused={!!data?.pack.paused}
                        error={visibleEvents.get(liveTask.errorEvent)?.body.text}
                        switchModel={visibleEvents.get(liveTask.errorEvent)?.body.providerLimit === 'antigravity'
                          ? () => M('Conversation binding') : undefined}
                        details={()=>goWorkspace('Tasks',liveTask.id)} jump={id=>nav(thread,id)}/>}
                      {!!batchItems.length && <IssueBatchCard supervisor={supervisor} openBuilders={supervisor ? ()=>apps.open({app:'wolfpack.builders',title:'Builders',placement:'side'}) : undefined} items={batchItems} events={batchDetails.filter(event=>event.task===taskId || batchItems.some(item=>item.worker===event.task || item.reviewTask===event.task || item.quietTasks?.includes(event.task)))}
                        pack={pack} member={agent.id} act={act} error={E} openChat={nav} openTask={id=>goWorkspace('Tasks',id)}/>}
                      {live && !liveTask && !batchItems.length && <LiveMessage message={live} pack={pack} act={act} openChat={nav} fail={E}/>}
                      {e.body.appContext?.title && <small className="app-event-source"><PanelRight size={13}/> {e.body.appContext.title}</small>}
                      {e.body.appAction && <small className="app-event-source"><PanelRight size={13}/> {apps.list?.apps.find(a=>a.id===e.body.app)?.title??'Agent app'}</small>}
                      {content}
                      {followUp && <div className="work-status chat-reply-progress task-follow-up">
                        <ActivityPhrase activity={followUp.state} />
                        {followUp.revision > followUp.appliedRevision && <small>Update saved</small>}
                      </div>}
                      {e.kind === 'text' && messageActions.reaction(e.id)}
                      {retryStopped &&
                        <Button onClick={()=>act('conversationRetry',{thread,id:e.id})}>Retry stopped reply</Button>}
                      {retryConversation &&
                        <Button onClick={()=>act('conversationRetry',{thread,id:e.body.conversationTurn})}>Retry conversation</Button>}
                    </article>
                    }
                    return renderEntry(e.kind==='live_message' ? null : e.kind==='council_assessments' ? (
                        <CouncilAssessments agents={agents} members={councilMembers} docked={e.body.session === councilSession?.id}
                          assessments={(data?.councilAssessments ?? []).filter((a: Row) => a.session === e.body.session)}
                          positions={(data?.councilPositions ?? []).filter((x: Row) => x.session === e.body.session)}
                          temperatures={(data?.councilTemperatures ?? []).filter((x: Row) => x.session === e.body.session)}/>
                      ) : e.kind==='council_timeline' ? (
                        <CouncilTimeline agents={agents} members={councilMembers}
                          posts={(data?.councilPosts ?? []).filter((x: Row) => x.session === e.body.session)}
                          temperatures={(data?.councilTemperatures ?? []).filter((x: Row) => x.session === e.body.session)}/>
                      ) : e.kind==='council_position' ? (
                        <CouncilPosition body={e.body} members={councilMembers}/>
                      ) : e.kind==='council_answer' ? (
                        <CouncilAnswer body={e.body}/>
                      ) : e.kind==='council_ruling' ? (
                        <CouncilRuling body={e.body}/>
                      ) : e.kind==='council_hearing' ? (
                        <>
                          <CouncilHearingNote body={e.body}/>
                          {e.body.state === 'open' && <div className="council-docket-inline"><CouncilDocket hearing={(data?.councilHearings ?? []).find((x: Row) => x.id === e.body.hearing) ?? e.body}
                            docket={(data?.councilDocket ?? []).filter((x: Row) => x.hearing === e.body.hearing)} members={councilMembers}/></div>}
                        </>
                      ) : e.kind==='council_sitting' ? (
                        <CouncilSitting number={e.body.number} title={e.body.title}/>
                      ) : e.kind==='council_report' ? (
                        (data?.councilReports ?? []).filter((r: Row) => r.id === e.body.report).map((r: Row) =>
                          <CouncilReport key={r.id} report={r} pack={pack} fail={E} verdict={r.session === councilSession?.id ? () => setVerdict(thread) : undefined}/>)
                      ) : e.kind==='coding_tool' ? <CodingResult pack={pack} member={e.author} id={e.body.id} label={e.body.summary}/> : e.kind === 'upload' ? (
                        <ChatAttachments
                          event={e}
                          pack={pack}
                          sendStored={async () => {
                            if (await act('sendStoredAttachment', {thread: e.thread, event: e.id})) followAfterSend(e.thread)
                          }}
                          sendToChief={centerAccess.chief && pack!==commandCenterPack && e.author==='owner' ? () => setIntakeLink({
                            pack, thread:e.thread, event:e.id, sender:'You', kind:'upload',
                            text:e.body.files.map((file: Row) => file.name).join(', '),
                          }) : undefined}
                          addText={addPreviewToDraft}
                        />
                      ) : ['card','approval','report'].includes(e.kind) ? decisionContent(e, true) : e.kind === 'contact' ? (
                        (() => {
                          const round = peersByChild.get(e.task)
                          if (round) {
                            const lead = tasks.find(t => t.id === (round.find(c=>!c.background) ?? round[0]).continuation)
                            const peers = round.map(c => {
                              const contact = contactByChild.get(c.child)
                              const id = c.member
                              return {
                                agent: member(id) ?? data?.removed.find((a: Row) => a.id === id),
                                thread: contact?.body.pair,
                                delivered: data?.outbox.some((o: Row) => o.id === contact?.body.id && o.state === 'persisted'),
                                answer: !!c.answer, state: tasks.find(t=>t.id===c.child)?.state,
                                criteria: tasks.find(t=>t.id===c.child)?.criteria, background: !!c.background, unavailable: c.unavailable ?? (!c.answer && lead?.state === 'cancelled' ? 'Job stopped' : undefined),
                              }
                            })
                            return <div className="handoff">
                              <TeamConsultation peers={peers} open={nav}/>
                              {lead && ['interrupted','blocked'].includes(lead.state) &&
                                <button className="followup-action" onClick={() => act('retry',{id:lead.id})}>Retry {member(lead.owner)?.name}’s reply</button>}
                              {lead?.state === 'waiting_for_teammate' && lead.id !== currentTask?.id &&
                                <button className="followup-action" onClick={() => act('finishWithReplies',{id:lead.id,thread})}>Finish with available replies</button>}
                            </div>
                          }
                          const consult = data?.consultations.find(
                            (c: Row) => c.child === e.task,
                          )
                          const agent = member(e.body.to)?.name ?? 'teammate'
                          const delivery = data?.outbox.find(
                            (o: Row) => o.id === e.body.id,
                          )?.state
                          const child = tasks.find((t) => t.id === e.task)
                          const report = data?.reports.find((r: Row) => r.task === e.task && r.status === 'proposed')
                          const continuation = tasks.find(
                            (t) => t.id === (consult?.continuation ?? child?.parent),
                          )
                          const blocked = [child, continuation].find(
                            (t) =>
                              t && ['blocked', 'interrupted'].includes(t.state),
                          )
                          const stopped =
                            child?.state === 'cancelled' ||
                            data?.roots.find((r: Row) => r.id === child?.root)
                              ?.cancelled
                          return (
                            <div className="handoff">
                              <button
                                className="activity"
                                title="Open teammate conversation"
                                onClick={() => nav(e.body.pair)}
                              >
                                <Face agent={member(e.body.to)} />
                                {e.body.heldLabel
                                  ? delivery === 'persisted'
                                    ? agent + ' saved your message'
                                    : 'Sending a message to ' + agent
                                  : consult?.unavailable
                                    ? agent + ' · ' + consult.unavailable
                                  : report ? 'Review ' + agent + '’s report'
                                  : consult && child && blocked?.id === child.id
                                      ? 'No reply from ' + agent
                                    : delivery === 'persisted'
                                      ? consult?.background ? 'Assigned to ' + agent : 'Asked ' + agent
                                      : 'Contacting ' + agent + ' about it'}
                                <ArrowUpRight size={14} />
                                {['unknown', 'expired', 'cancelled'].includes(
                                  delivery!,
                                ) && (
                                  <small>
                                    {delivery === 'unknown'
                                      ? 'Delivery unconfirmed'
                                      : delivery}
                                  </small>
                                )}
                              </button>
                              {continuation?.state === 'completed' &&
                                !stopped &&
                                forwardedTasks.has(continuation.id) && (
                                  <button
                                    className="followup-action"
                                    onClick={() =>
                                      act('finishConsultation', {
                                        thread,
                                        id: consult!.child,
                                      })
                                    }
                                  >
                                    Get {member(continuation.owner)?.name}’s
                                    take
                                  </button>
                                )}
                              {consult && !consult.unavailable && blocked && !stopped && (
                                <button
                                  className="followup-action"
                                  onClick={() =>
                                    act('retry', { id: blocked.id })
                                  }
                                >
                                  Retry {member(blocked.owner)?.name}’s reply
                                </button>
                              )}
                              {consult && !consult.unavailable && !consult.answer && child && blocked?.id === child.id &&
                                continuation?.state === 'waiting_for_teammate' && !stopped && (
                                  <button className="followup-action" onClick={() =>
                                    act('finishWithReplies', {id: continuation.id, thread})}>
                                    Continue without {agent}
                                  </button>
                                )}
                            </div>
                          )
                        })()
                      ) : e.kind==='text' && (e.body.chiefReceipt || e.body.chiefReleaseGoal) ? (
                        <div className="agent-msg">
                          <ChatReply text={e.body.text} before={null} initiallyExpanded sharedOnly={false} agentReply pack={pack} member={agent?.id} onError={E}/>
                          <button className="followup-action" onClick={()=>{
                            const target = e.body.chiefReleaseGoal || e.body.chiefReceipt
                            if (target.pack === commandCenterPack) void enterCenter(()=>openCenterChat(target),true)
                            else openCenterChat(target)
                          }}>
                            {e.body.chiefReleaseGoal ? 'Open release watcher' : e.body.chiefReceipt.council && e.body.chiefReceipt.verified ? 'Open Council report' : e.body.chiefReceipt.verified ? 'Open verification' : 'Open destination task'}
                          </button>
                        </div>
                      ) : e.kind === 'outcome' &&
                        e.body.pair &&
                        e.body.artifact ? (
                        (() => {
                          const teammate = member(
                            e.body.from ??
                              tasks.find((t) => t.id === e.task)?.owner,
                          )
                          const report = data?.reports.find(
                            (r: Row) =>
                              r.id === e.body.artifact.id &&
                              r.version === e.body.artifact.version,
                          )
                          return (
                            <button
                              className="peer-reply"
                              onClick={() => nav(e.body.pair)}
                            >
                              <span>
                                <Face agent={teammate} />
                                {teammate?.name ?? 'Teammate'} replied{' '}
                                <ArrowUpRight size={13} />
                              </span>
                              {report && !e.body.workReport && (
                                <span className="reply-excerpt">
                                  {report.content}
                                </span>
                              )}
                            </button>
                          )
                        })()
                      ) : e.kind === 'dossier' ? (
                        <DossierUpdate body={e.body} />
                      ) : e.kind === 'text' && e.body.routine && data?.routineChat?.notices[e.task!] ? (
                        <RoutineNotice receipts={data.githubTriage} navigate={nav} agents={agents} draftInvestigation={draftInvestigation} event={e} notice={data.routineChat.notices[e.task]} dashboard={data.routineChat.dashboard} pack={pack} history={()=>goWorkspace('Routines',data.routineChat.notices[e.task].routine)} onError={E}/>
                      ) : e.kind === 'text' ? (
                        <ChatReply text={e.body.text} full={!!council} initiallyExpanded={!liveTask && e.body.defaultView==='full'} agentReply={e.author!=='owner'} pack={pack} member={agent?.id} sharedOnly={!!ch?.peer || !!data?.groups.some((g:Row)=>g.id===thread)} onError={E} before={<>
                          {Array.from(new Set(String(e.body.text).split('\n').filter(line=>line.startsWith('Project document: ')).map(line=>line.slice(18)))).map(path=><Button key={path} onClick={()=>goWorkspace('Runbooks',path)}>Open {path}</Button>)}
                          {e.body.quote && (() => {
                            const quote = e.body.quote
                            if (quote.sender) return <blockquote className="copied-quote">
                              <strong>{quote.sender}</strong>
                              {quote.external && quote.delivery === 'unverified' && <small> · Delivery unverified</small>}
                              <div>{quote.text}</div>
                            </blockquote>
                            const sender = quote.author === 'owner' ? 'You' : member(quote.author)?.name ?? 'Wolfpack'
                            const source = events.find(event => event.kind === 'text' && event.id === quote.id)
                            const snippet = quoteSnippet(String(source?.body.text ?? quote.text ?? ''))
                            const content = <><strong>{sender}</strong><span>{snippet}</span></>
                            return source
                              ? <button type="button" className="message-quote sent-quote" onClick={() => nav(thread, source.id)}
                                  aria-label={`Jump to original message from ${sender}: ${snippet}`}>{content}</button>
                              : <blockquote className="message-quote sent-quote">{content}</blockquote>
                          })()}
                          {e.body.residentWin && (e.body.procedure || e.body.sourceThread) && <div className="pack-operation-buttons">
                            {e.body.procedure && <Button onClick={()=>goWorkspace('Knowledge',e.body.procedure)}>Open recovery steps</Button>}
                            {e.body.sourceThread && <Button onClick={()=>nav(e.body.sourceThread)}>Open affected chat</Button>}
                          </div>}
                          {(!e.body.quote?.pack || e.body.quote.pack === pack) && e.body.quote?.thread && e.body.quote?.event && <Button onClick={()=>nav(e.body.quote.thread,e.body.quote.event)}>Open original message</Button>}
                          {pack === commandCenterPack && e.body.chiefIntake && e.body.quote?.event && <Button onClick={()=>void openChiefIntakeSource(e.id)}>Open original message</Button>}
                          {!!e.watch_observation && <small className="forwarded-by">Watch update · {displayTime(e.at)}</small>}
                          {messageFiles.has(e.id) && <ChatAttachments event={messageFiles.get(e.id)!} pack={pack} addText={addPreviewToDraft}/>}
                          {e.body.forwardedFrom && (
                            <small className="forwarded-by">
                              Forwarded from{' '}
                              {member(e.body.forwardedFrom)?.name ?? 'teammate'}
                            </small>
                          )}
                        </>}>
                          {e.author !== 'owner' && !ch?.peer && !data?.groups.some((g: Row) => g.id === thread) &&
                            <ReplyActions key={e.id} event={e} latest={e.id === latestReply} onError={E}
                              openToolkit={()=>goWorkspace('Toolkit')} openWorkspace={()=>goWorkspace('Edit Pack')}
                              send={async (text, key) => !!(await act('message', {thread, text, key}))}/>}
                          {auditThread === thread && (e.body.auditReport || e.body.auditorUpdate) && (
                            <Button onClick={() => apps.open({app:homebaseAuditApp,title:'Homebase audit',placement:'side'})}>Open homebase audit <ArrowUpRight size={14} /></Button>
                          )}
                          {e.body.workBrief && <WorkHandoff key={e.id} pack={pack} thread={thread} event={e.id}/>}
                          {!!e.hasSources && (
                            <NoteSources
                              pack={pack}
                              thread={thread}
                              event={e.id}
                            />
                          )}
                          {recoverableMessage(e)}
                          {e.relay_label && (
                            <div className="relay-permission">
                              Available when{' '}
                              {e.relay_audience ?? 'a Pack teammate'} asks{' '}
                              <button
                                onClick={() =>
                                  act('unshareRelay', { thread, id: e.id })
                                }
                              >
                                Stop sharing
                              </button>
                            </div>
                          )}
                          {e.body.draft && (
                            <Button onClick={() => askTeammate(e)}>
                              Review question
                            </Button>
                          )}
                        </ChatReply>
                      ) : (() => {
                        const text = e.body.text === legacyAccountError ? 'Codex stopped before returning a complete reply.' :
                          e.body.text === 'Root job budget exhausted' ? 'This task reached its model-call or runtime allowance.' : e.body.text ??
                          (e.kind === 'switch' ? 'Conversation binding changed to ' + e.body.to.provider + ' / ' + e.body.to.model
                            : e.kind === 'decision' ? 'Design decision saved' : '')
                        const repairAgent = e.body.repairAgent && member(e.body.repairAgent)
                        const continueTask = (e.body.budgetLimit || e.body.text === 'Root job budget exhausted') &&
                          tasks.some(t => t.id === e.task && ['blocked','interrupted'].includes(t.state))
                        const recoverTask = latestBlockedError?.id === e.id
                        if (!String(text).trim() && !e.watch_action && !repairAgent && !e.body.repairWorkspace && !continueTask && !recoverTask) return null
                        return <p
                          className={
                            'message ' + (e.kind === 'error' ? 'failure' : '')
                          }
                        >
                          {e.watch_action && <span className="watch-task-error">
                            <strong>{e.watch_action}</strong>
                            <time>{displayTime(e.at)}</time>
                            <button onClick={() => goWorkspace('Tasks',e.task)}>View task</button>
                          </span>}
                          {repairAgent && <Button onClick={() => inspect(repairAgent)}>Agent details</Button>}
                          {e.body.repairWorkspace && <Button onClick={() => { E(''); goWorkspace('Edit Pack') }}>Repair Pack</Button>}
                          {text}
                          {continueTask && <Button onClick={() => act('retry', { id: e.task })}>Continue task</Button>}
                          {recoverTask && <span className="chat-next-actions" role="group" aria-label="Task recovery">
                            {e.body.providerLimit === 'antigravity' && agent &&
                              <Button onClick={() => M('Conversation binding')}>Switch work model</Button>}
                            {!e.body.budgetLimit && e.body.text !== 'Root job budget exhausted' &&
                              <Button onClick={() => act('retry', { id: e.task, thread, attempt: currentTask?.epoch })}>{canRetryAccountError(e.body.text) ? 'Retry this message' : 'Retry task'}</Button>}
                            <Button onClick={() => goWorkspace('Tasks', e.task)}>View task</Button>
                          </span>}
                        </p>
                      })())
                  }))}
                  {apps.current?.placement==='inline' && appView}
                  {council && councilSession?.phase === 'assessing' && (
                    <article className="entry entry-council_assessments">
                      <CouncilAssessments live docked agents={agents} members={councilMembers} murmurs={councilMurmurs}
                        streams={(data?.councilStreams ?? []).filter((x: Row) => x.thread === thread)} temperatures={councilTemperatures}
                        assessments={(data?.councilAssessments ?? []).filter((a: Row) => a.session === councilSession.id)}/>
                    </article>
                  )}
                  {council && councilSession?.phase !== 'assessing' && <CouncilStreams agents={agents} members={councilMembers}
                    streams={(data?.councilStreams ?? []).filter((s: Row) => s.thread === thread)}/>}
                  {dockedWork.map(({ slot, task }) => (!ownerChat || directWork?.slot.id === slot.id) && (
                    <article key={slot.id} id={slot.id} className="entry entry-live_message entry-docked">
                      <div className="by">{member(slot.author) && <Face agent={member(slot.author)} />}{member(slot.author)?.name ?? 'Wolfpack'}</div>
                      <ConversationTask key={task.id} pack={pack} task={task} {...activityExpansion(task.id)} execution={tasksById.get(task.id)} act={act} paused={!!data?.pack.paused} liveReply={ownerChat}
                        error={visibleEvents.get(task.errorEvent)?.body.text}
                        details={()=>goWorkspace('Tasks',task.id)} jump={id=>nav(thread,id)}/>
                    </article>
                  ))}
                  {directRuntimeReply && (
                    <div className="entry entry-docked">
                      <ConversationTask key={directRuntimeReply.id} pack={pack} task={directRuntimeReply} {...activityExpansion(directRuntimeReply.id)} execution={directRuntimeReply} act={act} liveReply
                        details={()=>goWorkspace('Tasks',directRuntimeReply.id)} jump={id=>nav(thread,id)}/>
                    </div>
                  )}
                  {ownerChat && !directWork && pendingReplyProgress}
                  <div className="transcript-end" aria-hidden="true" />
                </div>
                </div>
                {councilHasResults && !showCouncilResults && (
                  <div className="actions"><Button onClick={() => setTranscriptReport('')}>Show results</Button></div>
                )}
                <div className="chat-composer-dock">
                <div className="chat-footer-rows">
                {(!followingLatest || jumpingToLatest) && timeline.length > 0 && ch.surface !== 'slack' && (
                  <button type="button" className="chat-jump-latest" aria-label="Jump to latest" title="Jump to latest"
                    onClick={() => {
                      jumpToLatest()
                      composer.current?.focus({ preventScroll: true })
                    }}>
                    <ArrowDown size={16} aria-hidden="true" />
                  </button>
                )}
                {status && !directRuntimeReply && !(directWork && (status === 'Working' || status === 'Pack paused')) &&
                  (!pendingReply || teamWaiting || data?.pack.paused) && (
                  <div className="work-status">
                    <Face
                      agent={member(currentTask?.owner) ?? agent}
                      busy={
                        !data?.pack.paused && currentTask?.state === 'running'
                      }
                    />
                    {status === 'Working' ? <ActivityPhrase activity="running" /> : <span role="status">{status}</span>}
                    {teamWaiting && !data?.pack.paused && <button className="followup-action" onClick={() =>
                      act('finishWithReplies', {id:currentTask!.id,thread})}>Finish with available replies</button>}
                  </div>
                )}
                {waitingForReceipt && <div className="work-status" role="status">{fileBatch ? 'Uploading…' : 'Sending…'}</div>}
                {!ownerChat && pendingReplyProgress}
                {data?.resident?.thread===thread && <PackResidentPanel state={data.resident} paused={!!data.pack.paused}
                  act={act} openChat={nav} openProcedure={id=>goWorkspace('Knowledge',id)}/>}
                {messageActions.undo}
                </div>
                {!ch?.peer && !group && <AppLauncher apps={apps} browse={manageApps}/>}
                {ch.surface === 'slack' ? <div className="work-status">Continue this conversation in Slack.</div> : <div className={'composer' + (council ? ' council-composer' : '') + (droppingToChat ? ' drop-target' : '')}>
                  {droppingToChat && <DropHint inline/>}
                  {filesLoading && <div role="status">{fileReadError ? 'Could not load the saved attachment draft. Switch chats and return before sending. ' + fileReadError : 'Checking saved attachments…'}</div>}
                  {fileStageErrors[draftScope] && <div role="status">Could not save your attachment selection. {fileStageErrors[draftScope]} Select the files again or{' '}
                    <button type="button" onClick={() => setFileStageErrors(errors => ({ ...errors, [draftScope]: '' }))}>Keep previous draft</button>.
                  </div>}
                  {pendingFile && (pendingFile.rejected
                    ? <div role="status">Wolfpack didn’t send this attachment. Your caption and files are still saved.{' '}
                      <button type="button" disabled={!!sendingKey || fileChanging.includes(draftScope)} onClick={() => void editRejectedAttachment()}>Edit unsent attachment</button>
                    </div>
                    : <div role="status">This attachment send is unconfirmed. Send checks its receipt first and can only retry the original caption, files, task settings and selected item.</div>)}
                  {(apps.attachment || replyDraft || fileBatch) && <div className="composer-draft-tray" role="group" aria-label="Draft context">
                  {apps.attachment && <div className="app-draft-chip">
                    <PanelRight size={15} aria-hidden="true" />
                    <div className="draft-record-title" tabIndex={0} title={`${apps.attachment.source} · ${apps.attachment.title}`}>
                      <small>{apps.attachment.source}</small><strong>{apps.attachment.title}</strong>
                    </div>
                    <button type="button" onClick={() => { apps.detach(); composer.current?.focus({ preventScroll: true }) }}
                      title="Remove selected item from message" aria-label="Remove selected item from message"><X size={16} aria-hidden="true" /></button>
                  </div>}
                  {replyDraft && (() => {
                    const copied = replyDraft.copiedQuote
                    const sender = copied?.sender ?? (replyDraft.author === 'owner' ? 'You' : member(replyDraft.author)?.name ?? 'Wolfpack')
                    const label = copied ? `Quote from ${sender}` : `Reply to ${sender}`
                    const snippet = quoteSnippet(String(replyDraft.body.text ?? ''))
                    const canJump = !copied && timeline.some(event => event.kind === 'text' && event.id === replyDraft.id)
                    const quote = <><strong title={label}>{label}</strong><span title={snippet}>{snippet}</span></>
                    return <div className="composer-reply" role="group" aria-label={copied ? 'Quoted message' : 'Reply preview'}>
                      <Reply className="composer-reply-icon" size={18} aria-hidden="true" />
                      {canJump
                        ? <button type="button" className="message-quote" title="Jump to original message"
                            onClick={() => jumpToChatMessage(replyDraft.id)}>{quote}</button>
                        : <div className="message-quote" tabIndex={0}>{quote}</div>}
                      <button type="button" className="composer-reply-close" aria-label={copied ? 'Remove quote' : 'Cancel reply'}
                        title={copied ? 'Remove quote (Esc)' : 'Cancel reply (Esc)'}
                        onClick={() => { setReplyDraft(); composer.current?.focus({ preventScroll: true }) }}>
                        <X size={18} aria-hidden="true" />
                      </button>
                    </div>
                  })()}
                  {fileBatch && <DraftAttachments files={fileBatch.files} busy={!!pendingFile || fileChanging.includes(draftScope) || sendingFiles.includes(draftScope)} remove={removeFile}/>}
                  </div>}
                  <Popover
                    className="attachments"
                    label="Attach and chat actions"
                    trigger={<><Paperclip size={15} aria-hidden="true" /><span>Attach</span></>}
                  >
                    {localSetup && !!thread && data?.workshop?.alpha === thread && (
                      <Button onClick={() => void (async () => {
                        const folder = await api.command('pickHomebase') as string | null
                        if (!folder) return
                        const text = ('Existing project at ' + folder + '. ' + draft).trim() + ' '
                        S(text)
                        setOwnerInput(pack, 'draft:' + thread, text)
                        composer.current?.focus()
                      })().catch(e => E((e as Error).message))}>
                        <Folder /> Project folder…
                      </Button>
                    )}
                    {!ch?.peer && !group && <Button onClick={manageApps}><PanelRight/>Agent apps</Button>}
                    <Button
                      onClick={() => act('form', { thread, kind: 'choice' })}
                    >
                      <Images />
                      Review variants
                    </Button>
                    {api.onPointSelection && <>
                      <Button onClick={() => pick('pointChat')}><MousePointer2 /> Point &amp; Chat</Button>
                      <Button onClick={() => pick('selectScreenRegion')}><Images /> Select Screen Region…</Button>
                    </>}
                    {api.macWindowControls && !ch?.peer && !group && !ch?.surface &&
                      <Button onClick={() => M('Use a Mac window')}><AppWindow /> Use a Mac window…</Button>}
                    <Button disabled={filesLoading || !!pendingFile || fileChanging.includes(draftScope)} onClick={() => filePicker.current?.click()}>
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
                          const text =
                            '/goal ' + draft.replace(/^\/goal(?:\s+|$)/i, '')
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
                      <Button onClick={() => {
                        const text = '/goal release: help'
                        S(text)
                        setOwnerInput(pack, 'draft:' + thread, text)
                        composer.current?.focus()
                      }}>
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
                          const text =
                            '/note ' + draft.replace(/^\/note(?:\s+|$)/i, '')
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
                    {ch.root && !data?.conversationWork?.some((task:Row)=>task.root===ch.root) && (
                      <Button onClick={() => act('cancel', { root: ch.root })}>
                        Cancel current task
                      </Button>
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
                  <textarea
                    onPaste={event => {
                      const copiedQuote = pastedMessage(event.clipboardData)
                      if (!copiedQuote) return
                      event.preventDefault()
                      setReplyDraft({ copiedQuote, body: { text: copiedQuote.text } })
                    }}
                    ref={composer}
                    data-thread={thread}
                    onFocus={messageActions.clear}
                    aria-label="Message"
                    value={composerValue}
                    readOnly={!!pendingFile}
                    placeholder={council ? 'Message the council, @name a member, or paste a GitHub issue link…' : groupRoom ? 'Message ' + groupRoom.title + '…' : 'Message ' + agent.name + '…'}
                    onChange={(e) => {
                      S(e.target.value)
                      setOwnerInput(pack, 'draft:' + thread, e.target.value)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && replyDraft && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        setReplyDraft()
                        return
                      }
                      if (
                        e.key === 'Enter' &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing
                      ) {
                        e.preventDefault()
                        void submit()
                      }
                    }}
                  />
                  <div className="send">
                    <Button
                      variant="default"
                      onClick={() => void submit()}
                      disabled={(!draft.trim() && !fileBatch) || !!pendingFile?.rejected || !!sendingKey || filesLoading || !!fileStageErrors[draftScope] || fileChanging.includes(draftScope)}
                    >
                      <ArrowUp size={16} aria-hidden="true" />
                      <span>Send</span>
                    </Button>
                  </div>
                  {groupSetting?.progress
                    ? <p className="group-composer-hint group-build-progress" role="status"><span aria-hidden="true" className={groupSetting.progress === 'Build complete' ? 'build-dot done' : 'build-dot'} />{groupSetting.progress}</p>
                    : groupSetting?.hint && <p className="group-composer-hint">{groupSetting.hint}</p>}
                </div>}
                </div>
              </>
            )}
          </>
        ) : null}
        {pack && data && workspacePage && workspacePage!=='Chats' && workspacePage!=='Add agent' && workspacePage!=='Command Center' && (
          <div className={workspacePage==='Project library'||workspacePage==='Runbooks'?'panel library-panel':workspacePage==='Issues'?'panel issues-panel':'panel'} style={page==='Chats' || page==='Pack notifications' ? {display:'none'} : undefined}>
            {workspacePage==='Apps' ? <AppsWorkspace key={pack} apps={apps} thread={appThreads.some((t:Row)=>t.id===thread)?thread:''} threads={appThreads} switchThread={T}
              repair={(id,brief)=>{const key='draft:'+id;const prior=ownerInput(pack, key)??'';const next=prior.endsWith(brief)?prior:[prior,brief].filter(Boolean).join('\n\n');setOwnerInput(pack,key,next);if(id===thread)S(next);nav(id)}}
              agentName={id=>member(id)?.name??id} chat={nav} addAgent={()=>M('Add agent')}/> : workspacePage==='Dashboard'||workspacePage==='Network' ? <PackDashboard key={pack} pack={pack} info={data.pack} agents={agents} network={workspacePage==='Network'} go={goWorkspace} chat={nav}/> : workspacePage === 'Issues' ? (
              <RepositoryIssues key={JSON.stringify([pack,connection.url,connection.role,data.pack.workspace.homebase,issueSource.remote?.name,issueSource.remote?.repository])} pack={pack} home={data.pack.workspace.homebase ?? ''} remote={issueSource.remote} refreshRemote={issueSource.refresh} agents={appThreads.map(({ id, title }) => ({ thread: id, name: title }))} chat={nav}/>
            ) : workspacePage === 'Routines' ? (page === 'Routines' && data && <Routines key={pack+destination.key} initial={destination.page==='Routines' ? destination.section : undefined} pack={pack} agents={data.agents} paused={!!data.pack.paused} addAgent={()=>goWorkspace('Add agent')} personalThreads={data.threads.filter((t: Row) => !t.peer && !t.surface && !data.groups.some((g: Row) => g.id === t.id))} chat={nav}/>) : workspacePage === 'Task inbox' ? (
              <TaskInbox key={pack} updates={data.taskInbox ?? []} agents={agents} openTask={id=>goWorkspace('Tasks',id)} openWatch={id=>goWorkspace('Routines',id)} fail={E}/>
            ) : workspacePage === 'Tasks' ? (
              <>
                <Button
                  onClick={() => act('pause', { paused: !data?.pack.paused })}
                >
                  {data?.pack.paused ? 'Resume Pack' : 'Pause Pack'}
                </Button>
                {!taskList.length && <p>No tasks yet.</p>}
                {[...taskList].reverse().map((t) => (
                  <section className="card" id={'task-'+t.id} ref={node=>{if(node && destination.page==='Tasks' && destination.section===t.id && node.dataset.opened!==String(destination.key)){node.dataset.opened=String(destination.key);node.scrollIntoView({block:'center'})}}} key={t.id}>
                    <span className="eyebrow">
                      {member(t.owner)?.name} ·{' '}
                      {t.state === 'completed' &&
                      taskReplied.has(t.id + '/' + t.owner)
                        ? 'Replied'
                        : t.state.replaceAll('_', ' ')}{' '}
                      ·{' '}
                      {(() => {
                        const root = taskRoots.get(t.root)
                        if (!root) return null
                        return root.requests + (root.request_limit == null ? '' : '/' + root.request_limit * root.budget_windows) + ' model calls or native turns used'
                      })()}
                    </span>
                    <h3 className="task-card-title">{t.display_title ?? t.input}</h3>
                    {t.display_title && t.display_title !== t.input && <details className="task-original-brief">
                      <summary>Assignment brief</summary>
                      <p>{t.input}</p>
                    </details>}
                    {destination.page==='Tasks' && destination.section===t.id && data?.conversationWork?.some((task:Row)=>task.id===t.id) &&
                      <ConversationTaskHistory pack={pack} task={data.conversationWork.find((task:Row)=>task.id===t.id)!}/>}
                    {destination.page==='Tasks' && destination.section===t.id && <TaskThinking task={t.id} running={t.state==='running'} act={(op, args) => api.command(op, { pack, ...args })}/>}
                    {t.criteria !== 'Answer the owner’s instruction' && (
                      <p>{t.criteria}</p>
                    )}
                    <Button onClick={() => nav(t.thread)}>Open chat</Button>{' '}
                    {t.state === 'completed' && t.owner !== data.workshop?.dexter && taskReplied.has(t.id + '/' + t.owner) && (
                      <Button onClick={() => setReviewTask(t.id)}>Review with Dexter</Button>
                    )}
                    {consultations.some(
                      (c) => c.child === t.id && c.answer && !c.continuation,
                    ) &&
                      !taskRoots.get(t.root)
                        ?.cancelled && (
                        <Button
                          onClick={() => {
                            const origin = taskList.find((x) => x.id === t.parent)
                            if (origin)
                              void act('finishConsultation', {
                                id: t.id,
                                thread: origin.thread,
                              })
                          }}
                        >
                          Resume in owner chat
                        </Button>
                      )}
                    {['blocked', 'interrupted'].includes(t.state) && (
                      <Button onClick={() => act('retry', { id: t.id })}>
                        Resume task
                      </Button>
                    )}{' '}
                    {!['completed', 'cancelled'].includes(t.state) && (
                      <Button onClick={() => act('cancel', { root: t.root })}>
                        Cancel task
                      </Button>
                    )}
                  </section>
                ))}
              </>
            ) : workspacePage === 'Edit Pack' ? (
              data && <EditPack key={pack} pack={pack} data={data} drafts={packDrafts.current} showCoding={destination.section==='coding-tools'}
                go={goWorkspace} icon={() => setPickerPack(pack)} inspect={inspect}
                addAgent={() => M('Add agent')} pause={() => act('pause', {paused: !data.pack.paused})}
                save={async (draft) => {
                  await api.command('editPack', { pack, name: draft.name, workspace: draft.workspace })
                  await directory()
                  await refresh()
                }} />
            ) : workspacePage === 'Team' ? (
              data && <RecommendedTeam lastModel={data.lastAgentModel} design={()=>M('Add agent','design')} graph={()=>goWorkspace('Toolkit','Graph')} key={pack+':'+data.pack.workspace.homebase} pack={pack} homebase={data.pack.workspace.homebase} agents={data.agents} edit={()=>goWorkspace('Edit Pack')} chat={nav}/>
            ) : workspacePage === 'Toolkit' ? (
              <Toolkit
                configureCoding={()=>goWorkspace('Edit Pack','coding-tools')}
                addAgent={()=>M('Add agent')}
                key={pack + (destination.page === 'Toolkit' ? destination.key : '')}
                openNote={id=>goWorkspace('Knowledge',id)}
                initialMember={agent?.id}
                initialTab={destination.page==='Toolkit' ? destination.section : undefined}
                pack={pack}
                agents={data?.agents ?? []}
                threads={(data?.threads ?? []).filter(
                  (h: Row) => !h.surface && !data?.groups.some((g: Row) => g.id === h.id),
                )}
                openChat={nav}
              />
            ) : workspacePage === 'Runbooks' ? (
              <Runbooks key={pack+data.pack.workspace.homebase+(destination.page==='Runbooks'?destination.key:'')} pack={pack} homebase={data.pack.workspace.homebase} initial={destination.page==='Runbooks'?destination.section:''} chat={nav} garden={id=>goWorkspace('Project library','garden/'+id)} edit={()=>goWorkspace('Edit Pack')}/>
            ) : workspacePage === 'Project library' ? (
              <ProjectLibrary chat={nav} returnToChief={returnToChief} key={pack+data.pack.workspace.homebase} pack={pack} name={data.pack.name} agents={agents} section={destination.page==='Project library'?destination.section:''}
                open={path=>goWorkspace('Project library',path)} edit={()=>goWorkspace('Edit Pack')} homebase={data.pack.workspace.homebase} runbooks={path=>goWorkspace('Runbooks',path ?? '')}
                cite={(id,path,text)=>draftInvestigation(id,projectDocumentDraft(path,text),'document')}/>
            ) : workspacePage === 'Knowledge' && destination.section?.startsWith('docs/') ? (
              <ProjectDocsBrowser key={pack + destination.key} pack={pack} path={destination.section.slice(5)} agents={agents}
                open={path => goWorkspace('Knowledge', 'docs/' + path)} cite={(id,path,text) => draftInvestigation(id,projectDocumentDraft('docs/' + path,text),'document')} />
            ) : workspacePage === 'Knowledge' ? (
              <KnowledgeVault key={pack + (destination.page==='Knowledge' ? destination.key : '')} pack={pack} initialId={destination.page==='Knowledge' ? destination.section : undefined} paneVisible={page==='Knowledge'} go={goWorkspace} />
            ) : workspacePage === 'Secrets' ? (
              <>
                <section className="card">
                  <h3>Personal vaults</h3>
                  <p>Save cards, phone numbers, addresses and other secrets behind your Mac’s biometric lock.</p>
                  <div className="env-actions">
                    <Button onClick={() => void openVault('global')}>Open global secrets</Button>
                    {pack !== commandCenterPack && (
                      <Button onClick={() => void openVault('pack')}>Open {data?.pack.name} secrets</Button>
                    )}
                  </div>
                </section>
                <h3>Agent credentials</h3>
                {!data?.grants.length && (
                  <p>Request a credential from an agent’s conversation.</p>
                )}
                {data?.grants.map((g: Row) => (
                  <section className="card" key={g.ref}>
                    <h3>{g.scope}</h3>
                    <p>
                      {member(g.member)?.name} ·{' '}
                      {g.enabled ? 'Authorized' : 'No standing grant'}
                    </p>
                    {!!g.enabled &&
                      ['openai', 'anthropic', 'openrouter', 'vercel-token-pass'].includes(
                        g.scope,
                      ) && (
                        <div className="env-actions">
                          <Button
                            disabled={keyChecks[g.ref] === 'Checking…'}
                            onClick={async () => {
                              setKeyChecks((x) => ({
                                ...x,
                                [g.ref]: 'Checking…',
                              }))
                              try {
                                const result = await api.checkSavedKey(
                                  pack,
                                  g.ref,
                                )
                                setKeyChecks((x) => ({ ...x, [g.ref]: result }))
                              } catch {
                                setKeyChecks((x) => ({
                                  ...x,
                                  [g.ref]: 'Couldn’t verify',
                                }))
                              }
                            }}
                          >
                            Check with provider
                          </Button>
                          <small role="status">{keyChecks[g.ref]}</small>
                        </div>
                      )}
                    {!!g.enabled && (
                      <Button onClick={() => act('revoke', { id: g.ref })}>
                        Revoke
                      </Button>
                    )}
                  </section>
                ))}
              </>
            ) : (
              data && <Settings editPack={()=>goWorkspace('Edit Pack')} editIcon={()=>setPickerPack(pack)}
                changeColor={async colorTheme => {
                  await api.command('packThemeSet', {pack, colorTheme})
                  await Promise.all([directory(), refresh()])
                }} key={pack + (destination.page==='Settings' ? destination.key : '')} initialSection={destination.page==='Settings' && (destination.section==='Agents' || destination.section==='Archived') ? destination.section : 'General'}
                archived={archivedRows} restoreArchived={async (kind, row) => {
                  if (await act(kind === 'group' ? 'groupSetArchived' : 'councilSetArchived', { thread: row.id, archived: false })) nav(row.open)
                }} pack={pack} data={data} act={act} inspect={inspect}
                modal={M} registering={modal === 'Register executable'} thread={thread}
                fail={E} />
            )}
          </div>
        )}
        {Object.entries(agentBuilders).map(([id, session]) => {
          const visible = id === pack && !!data && page === 'Add agent'
          const background = () => goWorkspace(session.returnTo.page, session.returnTo.section)
          return <div className="panel" key={id} hidden={!visible}>
            <NewAgent pack={id} visible={visible} onProgress={builderProgress}
              homebase={id === pack ? data?.pack.workspace.homebase ?? session.homebase : session.homebase}
              initial={session.initial} portraitIndex={session.portraitIndex}
              background={background} cancel={() => { removeBuilder(id); background() }}
              create={async (op,args) => {
                const result = await api.command(op, {...args,pack:id})
                localStorage.setItem('last-new-agent-model',JSON.stringify(args.binding))
                if (active.current === id) {
                  await refresh().catch(error => { if (active.current === id) E(error.message) })
                  if (active.current === id && builderOnScreen.current === id) nav(result)
                }
                removeBuilder(id)
              }}/>
          </div>
        })}
        <div className="builder-snackbars" data-chat={page === 'Chats'}>
          {Object.entries(agentBuilders).map(([id, session]) => {
            if (session.phase === 'empty' || (id === pack && page === 'Add agent')) return null
            const packName = packs.find(p => p.id === id)?.name ?? session.packName
            return <div className="builder-snackbar" key={id}>
              <div role="status">
                <strong>{builderStatus[session.phase]}</strong>
                <small>{packName}{session.name && ` · ${session.name}`}</small>
              </div>
              <Button aria-label={`Reopen agent builder for ${packName}`} onClick={() => {
                if (id !== pack) selectPack(id)
                setModal('')
                closeTools()
                goWorkspace('Add agent')
              }}>Reopen</Button>
            </div>
          })}
        </div>
      </main>
      {reviewTask && <ReviewExecution pack={pack} task={reviewTask} close={()=>setReviewTask('')} openWorkshop={()=>{setReviewTask('');void openWorkshop().catch(e=>E(e.message))}}/>}
      {apps.current && apps.current.placement!=='inline' && appView}
      {details && data && (
        <AgentDetails
          key={pack + ':' + details.id}
          pack={pack}
          openChat={nav}
          openRoutine={id => goWorkspace('Routines', id)}
          suggest={(source, recipient, question) => {
            if (!data.agents.some((a: Row) => a.id === recipient)) return
            if (source !== thread) nav(source)
            askTeammate({ body: { draft: { recipient, question } } })
          }}
          apps={manageApps}
          agent={details}
          canConfigureRecovery={!connection.role || connection.role === 'admin'}
          data={data}
          act={act}
          close={() => {
            setInspected('')
            appRoot.current
              ?.querySelector<HTMLButtonElement>('.rail-agent.selected')
              ?.focus()
          }}
        />
      )}
      {groupPanelOpen && groupRoom && <GroupRoomDetails key={groupPanelKey}
        title={groupRoom.title} members={groupRoom.members} coordinator={ch?.owner} thread={thread} act={act} appearance={groupAppearance}
        model={agent ? bind.model : undefined}
        changeModel={agent && connection.role !== 'viewer' && connection.role !== 'member' ? () => M('Conversation binding') : undefined}
        editable={connection.role !== 'viewer'}
        canInvite={connection.role !== 'viewer' && connection.role !== 'member'}
        format={groupSetting?.format ?? 'open'} hint={groupSetting?.hint} formats={data?.groupFormats}
        guests={(data?.groupGuests ?? []).filter((guest: Row) => guest.thread === thread && guest.state !== 'closed')}
        error={err}
        remove={connection.role !== 'viewer' && connection.role !== 'member' ? async () => {
          const removed = thread
          if (!await act('groupSetArchived', { thread: removed, archived: true })) return false
          const next = data?.threads.find((t: Row) => t.owner === ch?.owner && !t.peer && !t.surface && !data.groups.some((g: Row) => g.id === t.id))
            ?? data?.threads.find((t: Row) => t.id !== removed && !t.peer && !t.surface && !data.groups.some((g: Row) => g.id === t.id))
          selectInspection('')
          if (next) nav(next.id)
          return true
        } : undefined}
        close={() => { selectInspection(''); document.getElementById('group-details-trigger')?.focus({ preventScroll: true }) }} />}
      {councilPanelOpen && council && <CouncilDetails key={pack+':'+council.series}
        council={council} settings={currentCouncilSettings} members={councilMembers} agents={agents}
        output={currentCouncilOutput} proposal={draft} initialTab={councilDetailsTab}
        running={['assessing','debating','reporting'].includes(councilSession?.phase)}
        editable={connection.role!=='viewer' && connection.role!=='member'} error={err} act={act}
        openLink={url=>openReceipt({kind:'external',id:url})}
        openSitting={id=>{nav(id);setInspected(councilPanelKey);setCouncilDetailsTab('Issue output')}}
        close={()=>{selectInspection('');document.getElementById('council-settings-trigger')?.focus()}}/>}
      {messageActions.actions}
      {data && decision && <Dialog label="Babysitting decision" close={()=>setDecisionId('')}>
        <div className="modal">
          <Card key={decision.id} card={decision} pack={pack} packName={data.pack.name} agent={agent?.name ?? ''}
            act={async(op,args)=>{const result=await act(op,args);if(result)setDecisionId('');return result}} fail={E}/>
          {err && <p role="alert">{err}</p>}
          <Button onClick={()=>setDecisionId('')}>Close</Button>
        </div>
      </Dialog>}
      {modal === 'Conversation binding' && agent && (
        <ModelPicker
          key={thread}
          pack={pack}
          active={bind}
          initial={intent}
          agent={agent}
          grants={data?.grants ?? []}
          close={() => M('')}
          apply={applyModel}
          connect={connectModel}
        />
      )}
      {removing && removing.pack === pack && (
        <Dialog
          label={'Delete ' + removing.name + '?'}
          close={() => {
            if (!confirmingRemoval) setRemoving(null)
          }}
        >
          <div className="modal delete-member">
            <Face agent={removing} />
            <h2>Delete {removing.name}?</h2>
            <p>
              This removes {removing.name} from the roster, hides their chats
              and stops work in those conversations. Wolfpack keeps their
              history and files. You can restore them in Settings.
            </p>
            {err && <p className="failure">{err}</p>}
            <div className="actions">
              <Button
                autoFocus
                disabled={confirmingRemoval}
                onClick={() => setRemoving(null)}
              >
                Cancel
              </Button>
              <Button
                className="delete-action"
                disabled={confirmingRemoval}
                onClick={async () => {
                  setConfirmingRemoval(true)
                  if (await act('removeMember', { id: removing.id }))
                    setRemoving(null)
                  setConfirmingRemoval(false)
                }}
              >
                Delete {removing.name}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {modal==='Create group' && <CreateGroup agents={agents} close={()=>M('')} error={err} create={async members=>{const result=await act('group',{members});if(result){M('');nav(result)}}}/>}
      {modal==='Create council' && <CreateCouncil agents={agents} close={()=>M('')} error={err} create={async council=>{const result=await act('council',council);if(result){M('');nav(result)}}}/>}
      {modal==='Seat interviews' && <SeatInterviews close={()=>M('')} canCreate={connection.role!=='viewer'}/>}
      {modal==='Use a Mac window' && <Dialog label={modal} close={()=>M('')}>
        <div className="modal">
          <h2>Use a Mac window</h2>
          <p>Finish your request in chat, then bring the app you want to share to the front. Review window access and input on this Mac.</p>
          <div className="actions">
            {['Mac window','Calculator','TextEdit'].map(name=><Button key={name} onClick={()=>{
              const prefix = name==='Mac window' ? 'Use a Mac window to ' : 'Use '+name+' in a Mac window to '
              const text = prefix+draft.replace(/^(?:Use (?:Calculator|TextEdit) in a Mac window|Use a Mac window) to /,'')
              S(text)
              setOwnerInput(pack,'draft:'+thread,text)
              M('')
              requestAnimationFrame(()=>{
                composer.current?.focus()
                composer.current?.setSelectionRange(text.length,text.length)
              })
            }}>{name==='Mac window' ? 'Use the frontmost app' : name}</Button>)}
            <Button onClick={()=>M('')}>Cancel</Button>
          </div>
        </div>
      </Dialog>}
      {!!modal && modal !== 'Conversation binding' && modal !== 'Create group' && modal !== 'Create council' && modal !== 'Seat interviews' && modal !== 'Use a Mac window' && (
        <Dialog label={modal} close={() => { if (!creatingPack.current) M('') }}>
          <form aria-label={modal} className={'modal' + (modal==='New Pack' ? ' pack-editor' : '')} onSubmit={save}>
            <h2>{modal}</h2>
            {modal === 'New Pack' && (
              <label>
                Name
                <input autoFocus name="name" required maxLength={80} />
              </label>
            )}
            {modal === 'New Pack' && <WorkspaceFields creating key={modal + pack} initial={pack ? undefined : { homebase: firstRunHomebase, instructionMode: 'none', instructionText: '', instructionFile: '' }} />}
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
                    'toolkit.sentry', 'toolkit.context7', 'toolkit.railway',
                    'account.x.password', 'account.x.chat-pin',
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
                  <select
                    name="recipient"
                    defaultValue={consultDraft?.recipient}
                    required
                  >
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
                  <textarea
                    name="question"
                    defaultValue={consultDraft?.question}
                    autoFocus
                    required
                    maxLength={4000}
                  />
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
            {modal === 'Register executable'
              ? <div role="alert" aria-atomic="true">{err && <p className="failure">{err}</p>}</div>
              : err && <p className="failure">{err}</p>}
            <div className="actions">
              <Button variant="default" disabled={modal === 'New Pack' && packPending}>
                {modal === 'New Pack'
                  ? packPending ? 'Creating Pack…' : 'Create Pack'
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
      )}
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
      {projectChoice && pack === commandCenterPack && centerAccess.chief &&
        page === projectChoice.from && thread === projectChoice.thread && (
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
          invite={() => { setPalette(false); setInviting(true) }}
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
      {chiefForwardHere && chiefForward && <ChiefForward key={chiefForward.event} link={chiefForward}
        close={() => setChiefForward(undefined)} openChat={receipt => {
          setChiefForward(undefined)
          openCenterChat(receipt)
          setChiefReturn({pack:receipt.pack,thread})
        }} />}
      {data && !modal && !palette && !removing && !uploads && <>
        <QuickAgent key={pack} pack={pack} agents={agents} threads={personalThreads} events={data.events}
          pinnedWolves={pinnedWolves} openPinnedChat={openWolfChat}
          chat={page==='Chats'} link={intakeLink?.pack===pack ? intakeLink : undefined} suspended={!!point}
          discardLink={()=>setIntakeLink(undefined)} jump={nav} sent={()=>void refresh()}
          openChief={centerAccess.chief && pack!==commandCenterPack ? openCenterChat : undefined}/>
        {point && <QuickAgent key={point.id} pack={pack} agents={agents} threads={personalThreads} events={data.events}
          chat={page==='Chats'} point={point} discardPoint={()=>setPointSelection(current=>current?.id===point.id ? undefined : current)}
          jump={nav} sent={()=>void refresh()}
          openChief={centerAccess.chief && pack!==commandCenterPack ? openCenterChat : undefined}/>}
      </>}
      {dropping && !fileTarget && !droppingToChat && <DropHint credential={dropping === 'credential'} />}
    </div>
    </div></OpenItemContext.Provider>
    </>
  )
}
createRoot(document.getElementById('root')!).render(<ServerConnectionGate><App /></ServerConnectionGate>)
