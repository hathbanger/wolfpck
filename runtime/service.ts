import { recoveryPolicies, setRecoveryPolicy } from './subscription-recovery.ts'
import { modelPlacementPolicies, modelPlacementReceipts, setModelPlacementPolicy } from './model-placement.ts'
import { swarmCriteria, swarmStatus } from './swarm-state.ts'
import { adoptReviewReadyWatch, reviewReadyPolicy, setReviewReadyPolicy } from './apps/watch-review-ready.ts'
import { slackChannelInput, slackDMFilesInput } from './slack-attachments.ts'
import { externalConversations } from './external-conversations.ts'
import { peopleDirectory, peoplePending, createPersonInvite, rememberPerson, reviewFact, reviewPerson } from './people.ts'
import { saveSlackForwards, slackForwardsInput } from './slack-forwarding.ts'
import { recordModelEvaluation } from './workshop/model-evaluations.ts'
import { CommandCenterCosts } from './command-center-cost.ts'
import { commandCenterHome, mobileActivityOutcomes, mobileNavigation, setPackAlpha, setPackSecond } from './command-center-home.ts'
import { CommandCenterWork } from './command-center-work.ts'
import { assertCouncilActive, councilSeriesSettings, saveCouncilSettings, setCouncilArchived } from './council-settings.ts'
import { councilIssueOutputEnabled, queueCouncilIssuePost, resolveCouncilIssue } from './council-outputs.ts'
import { telegramOwnerAnswer, telegramOwnerMessage, telegramOwnerReplies, telegramOwnerSource, telegramRepository } from './telegram-owner.ts'
import { commandCenterPack } from './command-center-id.ts'
import { deploymentDrainMessage } from './deployment-maintenance.ts'
import { chiefNotifications } from './chief-notifications.ts'
import { reportNotificationAuthor, reportNotifications } from './report-notifications.ts'
import { answerNotifications, answerNotice, directAnswer, directAnswerForPush } from './answer-notifications.ts'
import { alphaReplyAccess, chiefChat, chiefConnectorMessage, chiefConnectorReplies, chiefTelegramAnswer, chiefMessage, linkCommandCenter, commandCenterState, refreshCommandCenterBrief, routineOutcomes, setupCommandCenter, syncAlphaReceipts, syncChiefReceipts } from './command-center.ts'
import { answerSlackQuestion, slackConversation, slackDMReplies, slackDMVerdict } from './slack-dm.ts'
import { acknowledgeSlackChannelReport, slackChannelMessage, slackChannelReplies, slackChannelReports, slackChannelScope, slackUser } from './slack-channel.ts'
import { activityTranscript, withGithubActivity } from './github-activity.ts'
import { actionReceipts } from './orchestration-receipts.ts'
import { setMessageReaction } from './message-reactions.ts'
import { conversationModes, isPersonalAgentChat, setConversationMode } from './conversation-profile.ts'
import { remotePathAllowed } from './path-policy.ts'
import { routineLeadershipReports, syncRoutineLeadershipReports } from './routine-page-reports.ts'
import { audienceRule } from './page-access.ts'
import { grantPageAccess, listPages, packPageAccess, revokePage, publicBase, setPackPageAccess, setPageAccess } from './pages.ts'
import { dispatchPlan } from './page-work.ts'
import { agentInteract, assignPageLead, embedPoll, operatorRoom, pageInteract } from './page-interactions.ts'
import { readOwnerReportPage } from './owner-report-page.ts'
import { pricingSchema, setLightModel, setTaskTier, spendReport, usageReport } from './model-usage.ts'
import { recordPublicTaskUpdate, recordThought, taskFeedActivity, taskFeedHistory, taskFeedHistoryOutcomes, taskFeedRefreshLimit, taskTrace } from './task-trace.ts'
import { quietWatchCheck, visibleTask } from './task-visibility.ts'
import { decideAssignmentApproval } from './assignment-approval.ts'
import { buildInfo } from './version.ts'
import {liveMessageView,runLiveMessageAction} from './live-messages.ts'
import { hostPermissionCommand } from './host-permissions.ts'
import {syncExistingConversationLiveMessages} from './conversation-work.ts'
import {askLeadToRecoverIssue,enableParallelIssueBuilds,recoverIssueBuildWorkflow,retireLegacyIssueBuilders,retryIssueBuild,serialIssueBatchView,syncExistingIssueBatchLiveMessages} from './issue-batches.ts'
import { buildersAppId,issueBuilderLead,issueBuilderMessage,issueBuildersView } from './issue-builder-view.ts'
import { addNativeReviewProof,reviewBots,setIssueReviewBots,setIssueReviewsRequired } from './issue-autonomy.ts'
import { routeGithubSignal } from './watch-signals.ts'
import {packResidentState,provisionPackResident,scanPackResident,setPackResidentMonitoring} from './pack-resident.ts'
import { intakeMessage } from './intake-links.ts'
import { chiefForwardOptions, chiefForwardReply } from './chief-forward.ts'
import { validPackColor } from './pack-colors.ts'
import { chiefIntake, chiefIntakeOptions, chiefIntakeRecovery, chiefIntakeSource } from './chief-intake.ts'
import { externalForwardOptions, externalForwardSend } from './external-forward.ts'
import { copiedChatQuote } from './issue-chat-context.ts'
import {acceptConversationMessage, answerPage, answerTelegramDM, applyDirectTaskControl, conversationModelSettings, FastConversation, fastConversationEnabled, retryConversationTurn, setConversationModel, usesAntigravity, warmConversationModels} from './fast-conversation.ts'
import {conversationTaskEvents, conversationTasks, conversationTasksById, requestConversationCancellation, steerConversationWork, trackConversationWork} from './conversation-work.ts'
import { repositoryIssueAction } from './repository-issue-actions.ts'
import { cachedIssueRemote, repositoryIssues, repositoryIssueDetail, repositoryIssueOptions } from './repository-issues.ts'
import {enableCleanup} from './library-cleanup.ts'
import {visitLibrary} from './library-visits.ts'
import { libraryGarden, gardenStatus, tendLibrary, indexFinishedGardening, codeGardenRound, codeGardenPreview, runbookCleanupRound, librarySweep, dispatchLibrarySweep } from './library-garden.ts'
import { scanGarden } from './garden-scan.ts'
import { runbookInput } from './runbooks.ts'
import {runbookPlan, libraryRuns, startRunbook, lastRunStates, saveRunbookSchema} from './library-runs.ts'
import { importOwnerInputs, ownerInputState, saveOwnerInput } from './owner-inputs.ts'
import { librarianDesk, librarianQuestions, librarianAsk, librarianHistory } from './librarian.ts'
import { projectLibrary, libraryDocument, libraryImage, summarizeDocuments, maxCardBatch } from './project-library.ts'
import { projectDocs } from './project-docs.ts'
import { interviewState, interviewTurn, applyInterview } from './agent-interview.ts'
import { therapyCommand, therapyCommands } from './agent-therapy.ts'
import { installWorkshopBabysitting } from './workshop/miniapps.ts'
import { setBabysittingMonitor } from './workshop/babysitting.ts'
import { dispatchMemoryReviews, memoryVerdict, recordMemoryFeedback, undoMemoryReview } from './workshop/memory-reviews.ts'
import { dispatchAutonomy, setAutonomy } from './workshop/autonomy.ts'
import { impactReportRoutes, setImpactReport, syncImpactReports } from './workshop/impact-reports.ts'
import { ownerHandoff, syncOwnerHandoffs } from './workshop/owner-handoffs.ts'
import { dispatchSkillScout, queueScoutExample, setSkillScout, skillScoutState } from './workshop/skill-scout.ts'
import { DependencyWatches, aegisThread } from './workshop/dependency-watches.ts'
import { HomebaseAudits, auditorThread, installHomebaseAuditor } from './workshop/homebase-audit.ts'
import { installPermissionsResident, permissionsResident } from './workshop/permissions-resident.ts'
import { installModelAdvisor } from './workshop/model-advisor.ts'
import { installReviews, previewReview, submitReview, decide } from './workshop/reviews.ts'
import { improvementsState } from './workshop/activity.ts'
import { crewFeed, crewKinds } from './workshop/crew-feed.ts'
import { skillCatalog, inspectVersion, releaseSkill, portableSkill } from './workshop/skills.ts'
import { installSkillTables } from './workshop/skills.ts'
import { latestWorkshopBuild, masonNewPackPrompt, workshopAlpha, workshopAlphaThread } from './workshop/alpha.ts'
import { setOnboardingHost } from './workshop/onboarding.ts'
import { connectWorkshop, createWorkshop, developmentCheckout, sourceCheckout, workshopOf, workshopIdentity, workshopPacks } from './workshop/workspace.ts'
import { bindAppLayout, appsCommand, messageAppSelection, saveMessageSelection, startPullRequestWatch } from './apps/runtime.ts'
import { packGuide, guideSource } from './knowledge-guide.ts'
import { githubLinkStates } from './github-link-states.ts'
import { clearDeckItem, deckState, restoreDeckItem, resumeDeckItem, sweepDeck } from './deck.ts'
import { designAgent } from './agent-design.ts'
import { packDashboard } from './pack-dashboard.ts'
import { setCapacityHiringPolicy } from './pack-capacity-hire.ts'
import { acceptSentryPrReviewReceipt } from './sentry-pr-reviews.ts'
import { chiefReleaseGoalCommand, syncChiefReleaseGoals } from './chief-release-goals.ts'
import { chiefTaskAmendment, isChiefTaskAmendment } from './chief-task-amendments.ts'
import { continueOwnerGoal, namedOwnerGoal, registerOwnerGoal } from './durable-goals.ts'
import { acceptDen, addressDen, bindDenMessage, createDen, denApproval, packDens } from './dens.ts'
import { dispatchReleaseGoal, isReleaseGoalCommand, releaseGoalCommand } from './release-goals.ts'
import { chatRoutineList, closeStaleRoutineTicks, dispatchChatRoutine, stopChatRoutine } from './chat-routines.ts'
import { checkWorkWatchNow } from './work-watches.ts'
import { controlOwnerRoutine, createOwnerRoutine, createDenRoutines } from './owner-routines.ts'
import { acceptSlackReportRequest, loadSlackReportRecovery, slackReportIngress } from './slack-report-ingress.ts'
import { settleSlackReport, slackReportConnector, slackReportDestination, slackReportJobs, slackReportOutcome, slackReportQueue } from './slack-report-routines.ts'
import { githubRoutine, sentryRoutine } from './routine-kinds.ts'
import { inboxUpdates, pendingNotificationItems, pendingNotifications, reviewUpdates } from './pack-inbox.ts'
import { taskInboxView } from './task-inbox.ts'
import { desktopMessages } from './desktop-messages.ts'
import { ownerNotificationAllowed } from './notification-policy.ts'
import { recoverWatches, resumeWatchReads, dispatchWatch, stopWatch, packWatchList, packPullRequestWatches, setPullRequestWatchPaused, setPullRequestWatchMerge, chatMergeStatuses } from './github-watches.ts'
import {startManagement,connection} from './management.ts'
import { terminalChat } from './terminal-chat.ts'
import { wateringHoleCommand } from './watering-hole.ts'
import { markOperatorSend } from './operator-lane.ts'
import { endHearing, hearingSnapshot, openHearing } from './council-hearing.ts'
import { archivedGroups, endGroupGuest, formats as groupFormats, onBuildProgress, groupRoomSnapshot, createGroupThread, guestCall, guestPeerMessage, inviteGroupGuest, setGroupAppearance, setGroupArchived, setGroupFormat } from './group-room.ts'
import { recoverRoutines, dispatchRoutine, routineState, routineChatState, saveRoutine, pauseRoutine } from './routines.ts'
import { actOnGithubFinding, githubTriageReceipts } from './github-triage-actions.ts'
import { workBrief, publicBrief } from './work-handoffs.ts'
import { answerPublicIssue, isPublicIssueAnswer } from './public-issue-handoff.ts'
import { finishWithReplies } from './parallel-consultations.ts'
import { catalog as toolCatalog, toolId, type Row } from './toolkit/contracts.ts'
import { patchAgentProfile, saveTeammateProfile, workExamples } from './teammate-profile.ts'
import { checkoutRemotes } from './team-evidence.ts'
import { discoverProjectFacts } from './toolkit/project.ts'
import { startFirstAssignment, firstAssignments } from './first-assignment.ts'
import { TeamAudits, teamReview, addRecommendedTeam, resetRecommendation } from './team-audit.ts'
import { gameIconFile } from './game-icon-path.ts'
import {
  captureAgentWorkspace,
  discoverInstructions,
  selectInstructions,
  linkedContext,
} from './agent-instructions.ts'
import {
  resolveWorkspace,
  workspaceForPack,
  patchPackWorkspace,
  saveWorkspace,
  storedWorkspace,
  markdown,
} from './pack-config.ts'
import { provisionServerWorkspace } from './server-workspace.ts'
import { documentReview, decideDocument } from './document-proposals.ts'
import { approvedRoot, queue as queueToolkitIndex } from './toolkit/sources.ts'
import { access, agentPrincipal, connectedDeliveryAuthorized, bindDiagnostics, maintain, toolkitCommand, syncHomebase, summary as toolkitSummary } from './toolkit/host.ts'
import { closeAllBrowsers } from './toolkit/browser.ts'
import { retireSerena } from './toolkit/coding/serena.ts'
import { readWorking, editWorking } from './working-note.ts'
import { citationDetails, citationSegments } from './source-context.ts'
import { readMemory, saveMemory, shareMemory } from './private-memory.ts'
import { attachConnectorImages, connectorImageInput, slackImageInputs, attachFiles, attachmentSendReceipt, recordAttachmentSend, readAttachment, sendStoredAttachment } from './chat-uploads.ts'
import { attachCouncilIssues, readCouncilIssue } from './council-issues.ts'
import { loadSeat } from './council-seat.ts'
import { createCouncilWatch, listCouncilWatches, revokeCouncilWatch } from './council-watch.ts'
import { attachCouncilFiles, councilMurmurs, councilSittings, councilStreams, createCouncil, isCouncil, openSession, opensRound, requestReport, startAssessment } from './council.ts'
import { agentColors, agentGlasses, agentPatterns } from './agent-colors.ts'
import { randomUUID as uuid } from 'node:crypto'
import type { SQLInputValue } from 'node:sqlite'
import { resumeBehaviorDecision, suspendCare } from './apps/watch-care.ts'
import {
  mkdirSync,
  readdirSync,
  existsSync,
  statSync,
  accessSync,
  constants,
  realpathSync,
} from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, delimiter, isAbsolute } from 'node:path'
import { execFileSync } from 'node:child_process'
import { z } from 'zod'
import { Pack, bindingSchema, uid, digest } from './store.ts'
import { iosShareCatalog, parseIOSShare } from './ios-sharing.ts'
import { Engine } from './engine.ts'
import { secretRequest, gallery, importDesigns, noteOp, scopes } from './interactions.ts'
import { isXAccountSecret } from './secrets.ts'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import {
  InMemoryCredentialStore,
  InMemoryModelsStore,
} from '@earendil-works/pi-ai'
import { localChatModels, supportedEfforts } from './providers.ts'
import { catalogModel, catalogProvider, tokenPassModels } from './token-pass.ts'
import { checkClaudeCodeModel, claudeCodeModels } from './claude-code.ts'
import { antigravityModels, checkAntigravityModel, installedAntigravity } from './antigravity.ts'
import { accountModels, assertAccountIdle, guardedCodexVersion } from './codex-account.ts'
import { accountReadUnavailable, canRetryAccountError } from './account-errors.ts'
import { codexServer, includesInstruction, workspaceFlags } from './codex.ts'
import { commandError, forkHost, type Host } from './host.ts'
import { packRevisions, snapshotCache } from './pack-revisions.ts'
import { syncKeys, syncSeq } from './sync-feed.ts'
import { snapshotEvents } from './snapshot-events.ts'
import { volatileGeneration } from './volatile-state.ts'
import { RuntimeChildren } from './runtime-children.ts'
import { extensionWorkers, loadExtensions, ownerIntent, refreshExtensions, startOwnerIntent } from './extensions/registry.ts'
import { sweepProcesses, trackProcessGroups } from './process-hygiene.ts'
import { extensionServiceCommand } from './extensions/commands.ts'

// Keep the existing command implementation at its original indentation so this
// lifecycle change does not obscure the commands in a whitespace-only diff.
export async function startRuntime(base: string, host: Host, onChildExit?: (code: number | null) => void,
  makeEngine: (packs: Set<Pack>, broker: ConstructorParameters<typeof Engine>[1]) => Engine = (packs, broker) => new Engine(packs, broker),
): Promise<void> {
const children = new RuntimeChildren(onChildExit)
return children.run(async () => {
if (!isAbsolute(base)) throw Error('Absolute storage root required')
mkdirSync(base, { recursive: true, mode: 0o700 })
const packs = new Set(
  readdirSync(base)
    .filter(
      (id) =>
        z.uuid().safeParse(id).success &&
        existsSync(join(base, id, 'state.sqlite')),
    )
    .map((id) => new Pack(base, id)),
)
let workshop = connectWorkshop(packs)
const commandCenterCosts = new CommandCenterCosts()
let commandCenter = linkCommandCenter(packs)
const releaseProjectPacks = () => [...packs].filter(p=>p.id!==commandCenterPack && p!==workshop)
const packDirectory = (projects: Pack[]) => projects.map(p => ({ id: p.id, ...p.one('select * from pack') }))
await loadExtensions(join(base,'..')).catch(error => console.error('Extensions:', error instanceof Error ? error.message : 'could not load'))
const extensionWork = extensionWorkers(() => packs)
const revisions = packRevisions({
  packs: () => packs,
  workshop: () => workshop,
  volatile: volatileGeneration,
  shared: (w: Pack) => workshopNews(w),
  publish: (pack, rev) => host.changed(pack, rev),
  data: (pack) => host.data?.(pack),
  onOpen: (p: Pack) => refreshing.request(p, 'warm'),
  onMove: (p: Pack) => refreshing.request(p, 'settle'),
})
const projectSnapshotEvents = snapshotEvents<Pack>()
const projectFullEvents = snapshotEvents<Pack>()
const snapshots = snapshotCache(revisions, (p: Pack) => buildPackSnapshot(p))
const fullSnapshots = snapshotCache(revisions, (p: Pack) => buildPackSnapshot(p, true))
const fullAtRev = new WeakMap<object, { rev: number; value: object }>()
const listCache = new WeakMap<object, object>()
const settledWork = new Set(['completed', 'cancelled', 'failed', 'interrupted', 'blocked'])
function listSnapshot(window: Row) {
  const hit = listCache.get(window)
  if (hit) return hit
  const latest = new Map<string, Row>()
  for (const event of window.events as Row[])
    if (!event.hidden && (latest.get(event.thread)?.at ?? -Infinity) <= event.at) latest.set(event.thread, event)
  const events = (window.events as Row[]).filter(event => latest.get(event.thread) === event || event.kind === 'card' || event.kind === 'approval')
  const referenced = new Set(events.map(event => event.task).filter(Boolean))
  const active = (row: Row) => !settledWork.has(row.state)
  const value = {
    ...window,
    history: 'list',
    events,
    tasks: (window.tasks as Row[]).filter(task => referenced.has(task.id) || active(task)),
    conversationWork: (window.conversationWork as Row[]).filter(active),
    conversationTurns: (window.conversationTurns as Row[]).filter(active),
    liveMessages: [], serialIssues: [], roots: [], consultations: [], outbox: [],
  }
  listCache.set(window, value)
  return value
}
function fullSnapshot(p: Pack, rev: number) {
  const full = fullSnapshots.get(p)
  const hit = fullAtRev.get(full)
  if (hit?.rev === rev) return hit.value
  const value = { ...full, rev }
  fullAtRev.set(full, { rev, value })
  return value
}
const notificationCount = snapshots.project(snapshot => snapshot.pendingNotificationItems.length, pendingNotifications)
const remotes = cachedIssueRemote()
const refreshing = snapshots.schedule({
  isOpen: p => packs.has(p),
  publish: (p, rev) => host.changed(p.id, rev),
  onError: e => console.error('Snapshot refresh failed:', e instanceof Error ? e.message : e),
  onWarm: p => { void remotes.warm(p) },
})
const snapshotLog = setInterval(() => {
  const c = snapshots.counts(), sent = snapshots.changed()
  if (c.built + c.cache_hit + c.unchanged + c.projection_hit + c.projection_read || Object.keys(sent).length) console.error('Snapshots:', JSON.stringify({ ...c, changed: sent, moved: revisions.published(), causes: revisions.causes() }))
}, 60_000)
snapshotLog.unref()
let sweeping = false
async function sweepDecks() {
  if (sweeping) return
  sweeping = true
  try {
    for (const p of packs) {
      if (p.one('select paused from pack').paused) continue
      try {
        const swept = await sweepDeck(p, (task) => p.retry(task))
        if (swept.cleared || swept.retried) console.error('Deck sweep:', JSON.stringify({ pack: p.id, ...swept }))
      } catch (e) {
        console.error('Deck sweep failed:', e instanceof Error ? e.message : e)
      }
    }
  } finally {
    sweeping = false
  }
}
setTimeout(() => void sweepDecks(), 120_000).unref()
setInterval(() => void sweepDecks(), 30 * 60_000).unref()
const processActive = (pack: string, root: string) => {
  const p = [...packs].find((x) => x.id === pack)
  return !p || !!p.one("select 1 from tasks where root=? and state='running' limit 1", root)
}
async function sweepStrayProcesses() {
  try {
    const { groups, watchers } = await sweepProcesses(processActive)
    if (groups.length || watchers.length) console.error('Process sweep:', JSON.stringify({
      groups: groups.map(g => ({ pgid: g.pgid, pack: g.pack, root: g.root, started: new Date(g.started).toISOString() })), watchers: watchers.length }))
  } catch { /* The next sweep retries. */ }
}
trackProcessGroups(join(base, '..', 'process-groups.json'))
setTimeout(() => void sweepStrayProcesses(), 5 * 60_000).unref()
setInterval(() => void sweepStrayProcesses(), 15 * 60_000).unref()
for (const p of packs) {
  if (p!==workshop && p!==commandCenter) provisionPackResident(p)
  retireLegacyIssueBuilders(p)
  recoverIssueBuildWorkflow(p)
  syncExistingConversationLiveMessages(p)
  syncExistingIssueBatchLiveMessages(p)
}
const desktopFeed = desktopMessages()
const chiefFeed = chiefNotifications()
const reportFeed = reportNotifications()
const answerFeed = answerNotifications()
for (const p of packs) { reportFeed.watch(p); answerFeed.watch(p) }
for (const p of packs) if (p !== commandCenter) desktopFeed.watch(p)
if (commandCenter) chiefFeed.watch(commandCenter)
if (workshop) {installSkillTables(workshop);installReviews(workshop);installHomebaseAuditor(workshop);installPermissionsResident(workshop);installModelAdvisor(workshop)}
const broker = host.broker.bind(host)
const homebaseAudits = new HomebaseAudits()
const dependencyWatches = new DependencyWatches()
const teamAudits = new TeamAudits({environment:homebase=>broker('projectEnvironment',{homebase})})
for (const p of packs) {recoverRoutines(p);recoverWatches(p);teamAudits.sync(p)}
bindDiagnostics(async (op, args, signal) => {
  if (op==='desktopCapture' && args.scene==='project-library') {
    const {verifyProjectLibrary}=await import('./toolkit/project-library-proof.ts')
    return verifyProjectLibrary(args.digest, signal ?? AbortSignal.timeout(140000))
  }
  if (op !== 'desktopCapture') return broker(op, args, signal)
  const dir = await mkdtemp(join(tmpdir(), 'wolfpack-desktop-fixture-'))
  try {
    const fixture = new Pack(dir, uuid(), 'Desktop proof')
    try {
      for (const name of ['Scout', 'Rivet'])
        fixture.agent(name, name === 'Rivet' ? 'Desktop engineer' : 'Issue intake', name[0], {provider:'ollama',model:'fixture'})
      let uploads,activity
      if (args.scene === 'sent-attachments') {
        const thread = fixture.one("select h.id from threads h join agents a on a.id=h.owner where a.name='Rivet' and h.peer is null").id
        const event = attachFiles(fixture,{thread,key:uuid(),caption:'Review the attached pattern.',files:[
          {name:'pattern.png',bytes:'iVBORw0KGgoAAAANSUhEUgAAAKAAAABQCAIAAAARP+ljAAAA4UlEQVR42u3csQkAIAxFwUzjVFbOKriTVXZIEUQO7D+8a4Nxzyy/sXb52e3ZDaEBCw1YaMCAAdsFbBewXcCAhQYsNGChAdsFbBewXcCAhQYsNGChAQNuBRbr713AgIUGLDRgwIDtArYL2C5gwEIDFhqw0IDtArYL2C5gwEIDFhqw0IAB9wKL5apSaMBCAwYM2C5gu4DtAgYsNGChAQsN2C5gu4DtAgYsNGChAQsNGDBgu/7Jsuuq0i5gwEIDFhqw0IDtArYL2C5gwEIDFhqw0IDtArYL2C5gwEIDFhqw0A/uJkLLRfzavtcpAAAAAElFTkSuQmCC'},
          {name:'notes.txt',bytes:Buffer.from('Fixture note.').toString('base64')},
        ]})
        const {files} = JSON.parse(fixture.one('select body from events where id=?',event).body)
        uploads = {thread,event,files:files.map(({hash}: {hash:string}) => readAttachment(fixture,{thread,event,hash}))}
      }
      if (args.scene==='task-activity') {
        const thread=fixture.one("select h.id from threads h join agents a on a.id=h.owner where a.name='Rivet' and h.peer is null").id
        const title='Review the desktop activity feed.'
        const task=fixture.message(thread,title)
        trackConversationWork(fixture,thread,task,title)
        const claimed=fixture.claim()!
        const run=uuid(),at=Date.now()-40000
        fixture.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,thread,task)
        const addTool=(tool:string,outcome:string,offset:number)=>fixture.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
          values(?,'agent',?,'fixture',?,?,?,?,'fixture',0,?,?,?)`,uuid(),claimed.owner,thread,run,claimed.root,tool,at+offset,outcome==='running' ? null : at+offset+100,outcome)
        recordPublicTaskUpdate(fixture,task,'Older update outside the recent feed.',at)
        const milestones = ['Found the renderer source.', 'Opened the chat component.', 'Read the activity styles.', 'Checked the feed schema.', 'Verified the public updates.', 'Matched the exact task.', 'The history is ready to inspect.']
        milestones.forEach((text, index) => recordPublicTaskUpdate(fixture,task,text,at+100+index*100))
        addTool('source.read','ok',1000)
        recordPublicTaskUpdate(fixture,task,'I found the activity feed in the current renderer.',at+2000)
        addTool('code.inspect','ok',3000)
        addTool('browser.verify','failed',4000)
        addTool('computer.run','ok',5000)
        recordPublicTaskUpdate(fixture,task,'Checking the exact task link next.',at+6000)
        addTool('desktop.verify','ok',7000)
        addTool('github.pull_request','ok',8000)
        recordThought(fixture,task,run,'Private fixture thought excluded from the feed.',at+9000)
        activity={task,title,items:taskFeedActivity(fixture,task),history:taskFeedHistory(fixture,task),labels:[
          'Older update outside the recent feed.',...milestones,'Read project files','I found the activity feed in the current renderer.','Inspected the code','Website check · failed','Ran a local command',
          'Checking the exact task link next.','Checked the desktop app','Finished the pull request step',
        ]}
      }
      const snapshot = buildPackSnapshot(fixture)
      return await broker(op, {...args, fixture: {uploads,activity,packs:[{id:fixture.id, name:'Desktop proof'}], snapshot, kit:{tools:toolkitSummary(fixture,undefined,true).tools}}}, signal)
    } finally { fixture.db.close() }
  } finally { await rm(dir, {recursive:true, force:true}) }
})
bindAppLayout(async (views, signal) => {
  const result = await broker('appLayout', {views}, signal)
  if (result.problem) throw Error(result.problem)
})
const engine = makeEngine(packs, broker)
const packCreations = new Map<string, { fingerprint: string; result: Promise<string> }>()
let drainExpires = 0
const draining = () => drainExpires > Date.now()
const syncSlackReportRequests = slackReportIngress(broker,loadSlackReportRecovery(base),Date.now,()=>!draining())
const conversation = new FastConversation(packs,broker,(pack,root)=>engine.stop(pack,root),undefined,()=>!draining(),
  (pack,ids)=>engine.stopTaskAttempts(pack,ids))
const str = (v: unknown, max = 16000) =>
  z.string().trim().min(1).max(max).parse(v)
function registrationPath(value: unknown) {
  const parsed = z.string().trim().min(1).max(1024).safeParse(value)
  if (!parsed.success || !isAbsolute(parsed.data))
    throw Error('Enter the full absolute path to the executable file (up to 1,024 characters).')
  const path = parsed.data
  let isFile: boolean
  try {
    isFile = statSync(path).isFile()
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR')
      throw Error('No file exists at that path. Check the spelling or choose the correct file.')
    if (code === 'EACCES' || code === 'EPERM')
      throw Error('Wolfpack cannot access that file. Choose a file Wolfpack can access.')
    throw Error('Wolfpack could not check that path. Choose another executable file or try again.')
  }
  if (!isFile) throw Error('That path is not a regular file. Choose the executable file itself, not its folder.')
  try {
    accessSync(path, constants.X_OK)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR')
      throw Error('No file exists at that path. Check the spelling or choose the correct file.')
    if (code === 'EACCES' || code === 'EPERM')
      throw Error('Wolfpack cannot execute that file. Choose an executable file or ask its owner to check its execute permissions.')
    throw Error('Wolfpack could not check whether that file is executable. Choose another file or try again.')
  }
  return path
}
const groupTitle = z.string().trim().max(80).refine(title => !/[\r\n]/.test(title), 'Use a single line for the group name')
setOnboardingHost({ command: (action, args) => handleCommand(action, args), pack: id => findPack(id) })
onBuildProgress(p => void refreshHomebaseIndex(p).catch(() => {}))
async function refreshHomebaseIndex(p: Pack) {
  const before = p.rows('select source from kit_homebase_index where id=1')[0]?.source
  await syncHomebase(p)
  const source = p.rows('select source from kit_homebase_index where id=1 and excluded=0')[0]?.source
  if (source && source === before) queueToolkitIndex(p, source)
}
function findPack(id: string) {
  const p = [...packs].find((x) => x.id === id)
  if (!p) throw Error('Select a Pack')
  return p
}
function assistantPaths() {
  return ['pi', 'codex', 'claude', 'gemini', 'agy'].map((name) => {
    const path = name === 'agy' ? (() => {
      try { return installedAntigravity() } catch { return undefined }
    })() : (process.env.PATH ?? '')
      .split(delimiter)
      .map((d) => join(d, name))
      .find((f) => {
        try {
          accessSync(f, constants.X_OK)
          return statSync(f).isFile()
        } catch {
          return false
        }
      })
    let version = ''
    if (path)
      try {
        version = execFileSync(path, ['--version'], {
          timeout: 3000,
          env: { PATH: process.env.PATH, HOME: process.env.HOME },
          stdio: ['ignore', 'pipe', 'ignore'],
          encoding: 'utf8',
        })
          .trim()
          .slice(0, 100)
      } catch {}
    return {
      name,
      path,
      version,
      tier:
        name === 'codex' && version === `codex-cli ${guardedCodexVersion}`
          ? 'Explicit native checkpoint'
          : name === 'claude' && version ? 'Claude Code model on the host'
          : name === 'agy' && version ? 'Gemini tasks on the host' : 'Discovery only',
    }
  })
}
let discovery: ReturnType<typeof assistantPaths> | undefined
let piModels: ReturnType<typeof ModelRuntime.create> | undefined
function catalog() {
  return (piModels ??= ModelRuntime.create({
    modelsPath: null,
    credentials: new InMemoryCredentialStore(),
    modelsStore: new InMemoryModelsStore(),
    allowModelNetwork: false,
  }))
}

async function checkWorkEffort(binding: z.infer<typeof bindingSchema>) {
  if (!binding.effort) return
  const {provider,model,effort} = binding
  const options = provider === 'codex-account' ? await accountModels()
    : provider === 'claude-code' ? await claudeCodeModels() : undefined
  const supported: readonly string[] = options
    ? options.find(option => option.id === model)?.efforts ?? []
    : ['openai', 'anthropic', 'openrouter', 'vercel-token-pass'].includes(provider)
      ? supportedEfforts((await catalog()).getModel(catalogProvider(provider), catalogModel(provider, model)) ?? {reasoning:false})
      : []
  if (!supported.includes(effort))
    throw Error('This work model does not expose the selected reasoning effort. Choose a supported effort or the provider default.')
}

// The enclosing creation transaction commits the membership and its initial tool access together.
function saveInitialToolAccess(p: Pack, member: string, excluded: unknown, desktopVerification: unknown) {
  if (desktopVerification === true) p.run("delete from kit_denials where member=? and resource='desktop.verify'", member)
  if (excluded === undefined) return
  const ids = z.array(z.string()).max(Object.keys(toolCatalog).length).parse(excluded).map(toolId)
  for (const id of new Set(ids))
    p.run('insert or ignore into kit_denials(member,resource) values(?,?)', member, id)
}

// A GitHub watch poll that is queued, running, or finished without posting anything. Polls are most of a busy
// Pack's tasks and change several times a minute; one that replies, errors or stops shows in the snapshot.

function workshopNews(w: Pack): number {
  return w.one('select count(*) n from workshop_inbox_updates n left join inbox_reviewed r on r.event=n.event where r.event is null and not exists(select 1 from hidden_messages h where h.event=n.event)').n
}

const snapshotWindow = 60
const finishedTask = "('completed','cancelled','failed')"
const visibleEvent = `(not exists(select 1 from issue_build_chat b where b.task=e.task) and not exists(select 1 from issue_build_tasks b where b.task=e.task)
  or (e.kind in ('card','text') and json_extract(e.body,'$.routedBuildQuestion')=1))
  and (json_extract(e.body,'$.pair') is null or json_extract(e.body,'$.pair') in (select id from active_threads))`
const recentEvents = `select seq,thread,n from (select e.rowid seq,e.thread,row_number() over (partition by e.thread order by e.rowid desc) n
  from events e where e.thread in (select id from active_threads)) where n<=${snapshotWindow * 3 + 1}`
const pinnedEvents = `select e.rowid seq from events e where e.id in (select value from json_each(?))
  union select e.rowid from tasks t join events e on e.task=t.id and e.kind in ('card','approval','report') where t.state not in ${finishedTask}
  union select e.rowid from teammate_preferences x join events e on e.id=x.source
  union select e.rowid from owner_relays x join events e on e.id=x.source
  union select e.rowid from profile_facts x join events e on e.id=x.source`

function eventWindow(p: Pack, inbox: string[]) {
  const recent = p.rows(recentEvents)
  const crowded = new Set(recent.filter(row => row.n > snapshotWindow * 3).map(row => row.thread))
  const candidates = JSON.stringify(recent.filter(row => row.n <= snapshotWindow * 3).map(row => row.seq))
  const threads = new Map<string, Row[]>()
  const visible = p.rows(`select e.rowid seq,e.thread,e.id from events e where e.rowid in (select value from json_each(?)) and ${visibleEvent} order by e.rowid desc`, candidates)
  for (const row of visible) {
    const rows = threads.get(row.thread) ?? []
    rows.push(row)
    threads.set(row.thread, rows)
  }
  const seqs = p.rows(pinnedEvents, JSON.stringify(inbox)).map(row => row.seq as number)
  const cursors: Record<string, string> = {}
  for (const [thread, rows] of threads) {
    const shown = rows.slice(0, snapshotWindow)
    seqs.push(...shown.map(row => row.seq))
    if (rows.length > snapshotWindow || crowded.has(thread)) cursors[thread] = shown.at(-1)!.id
  }
  return { seqs, cursors }
}

function snapshotEventRows(p: Pack, scope: string, ...params: SQLInputValue[]) {
  return p.rows(
    `select e.*,exists(select 1 from segments s join tasks t on t.id=s.task where ${citationSegments}) hasSources,exists(select 1 from hidden_messages hm where hm.event=e.id) as hidden,exists(select 1 from relay_decisions rd where rd.source=e.id) as relay_recorded,(select topic from teammate_preferences where source=e.id) as teammate_topic,(select group_concat(field, ', ' order by field) from profile_facts where source=e.id) as profile_field,
          exists(select 1 from github_watch_checks poll where poll.task=e.task) as watch_observation,
          case when e.kind='error' then (
            select json_extract(r.operation,'$.action') || coalesce(
              ' · ' || case json_extract(w.snapshot,'$.kind') when 'pull_request' then 'PR #' else 'Issue #' end || w.number,'')
            from app_requests r left join watch_details d on 'github:'||d.provider_id=json_extract(r.operation,'$.id')
            left join github_watches w on w.id=d.watch or 'watch:'||w.id=json_extract(r.operation,'$.id')
            where r.task=e.task and r.thread=e.thread and r.app in ('babysitting','pr-desk') limit 1
          ) end as watch_action,c.result as sent_task,l.label as relay_label,a.name as relay_audience from events e left join owner_relays l on l.source=e.id left join agents a on a.id=l.audience join active_threads h on h.id=e.thread left join commands c on c.id=e.id
    where ${visibleEvent} and ${scope} order by e.rowid`,
    ...params,
  )
}

function referencedTasks(p: Pack, events: Row[], open: boolean) {
  const ids = JSON.stringify([...new Set(events.map(event => event.task).filter(Boolean))])
  const tasks = p.rows(
    `select t.*${p === workshop ? ',exists(select 1 from dexter_jobs j where j.task=t.id) as automaticReview' : ''} from tasks t
    where t.thread in (select id from active_threads) and not ${quietWatchCheck}
    and (${open ? `t.state not in ${finishedTask} or ` : ''}t.id in (select value from json_each(?1))
      or t.id in (select parent from tasks where id in (select value from json_each(?1)))
      or t.id in (select continuation from consultations where child in (select value from json_each(?1)))
      or t.id in (select child from consultations where continuation in (select value from json_each(?1))))
    order by t.rowid`,
    ids,
  )
  const roots = p.rows('select * from roots where id in (select value from json_each(?))', JSON.stringify([...new Set(tasks.map(task => task.root))]))
  return { tasks, roots }
}

function allTasks(p: Pack) {
  const tasks = p.rows(
    p === workshop
      ? `select t.*,exists(select 1 from dexter_jobs j where j.task=t.id) as automaticReview from tasks t where t.thread in (select id from active_threads) and not ${quietWatchCheck} order by t.rowid`
      : `select * from tasks t where t.thread in (select id from active_threads) and not ${quietWatchCheck} order by t.rowid`,
  )
  const roots = p.rows(
    `select * from roots where id in (select t.root from tasks t where t.thread in (select id from active_threads) and not ${quietWatchCheck})`,
  )
  return { tasks, roots }
}

function taskHistory(p: Pack) {
  return {
    ...allTasks(p),
    replied: p.rows("select distinct e.task,e.author from events e join agents a on a.id=e.author where e.kind='text' and e.task is not null")
      .map(row => row.task + '/' + row.author),
  }
}

const searchText = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

function messageSearch(p: Pack, a: Record<string, any>) {
  const query = z.string().max(500).parse(a.query).trim()
  const terms = searchText(query).split(/\s+/).filter(Boolean)
  const limit = z.number().int().min(1).max(100).optional().parse(a.limit) ?? 40
  if (query.length < 2 || !terms.length) return { matches: [] }
  const rows = p.rows(`select e.id,e.thread,e.author,e.at,e.body,exists(select 1 from hidden_messages hm where hm.event=e.id) hidden,c.result sent_task
    from events e join active_threads h on h.id=e.thread left join commands c on c.id=e.id
    where e.kind='text' and ${visibleEvent} order by e.rowid desc`)
  const parsed: Row[] = rows.map(row => ({ ...row, body: JSON.parse(row.body) }))
  const sent = JSON.stringify([...new Set(parsed.filter(row => row.sent_task && row.body.draft).map(row => row.sent_task))])
  const edited = new Set(p.rows('select request from consultations where child in (select value from json_each(?))', sent).map(row => row.request))
  const matches: { id: string; thread: string; author: string; at: number; text: string }[] = []
  for (const row of parsed) {
    if (matches.length >= limit) break
    const { body } = row
    if (row.hidden || body.heldReceipt || edited.has(row.id) || (body.draft && row.sent_task) || body.forwardedFrom || typeof body.text !== 'string') continue
    const line = body.text.replace(/\s+/g, ' ').trim()
    const searchable = searchText(line)
    if (terms.every(term => searchable.includes(term))) matches.push({ id: row.id, thread: row.thread, author: row.author, at: row.at, text: line })
  }
  return { matches }
}

function syncChanges(p: Pack, a: Record<string, any>) {
  const since = z.number().int().nonnegative().parse(a.since)
  const { seq, reset, keys } = syncKeys(p, since)
  if (reset) return { reset: true, seq }
  const archived = new Set([...councilSittings(p,'archived').map(sitting=>sitting.id),...archivedGroups(p).map(group=>group.id)])
  const live = (rows: Row[]) => rows.filter(row => !archived.has(row.thread))
  const eventIds = keys.event ?? []
  const rows = eventIds.length ? snapshotEventRows(p, `e.id in (select value from json_each(?)) and ${visibleEvent}`, JSON.stringify(eventIds)) : []
  const events = live(rows.map(row => ({ ...row, body: JSON.parse(row.body) })))
  const present = new Set(p.rows('select id from events where id in (select value from json_each(?))', JSON.stringify(eventIds)).map(row => row.id))
  const work = referencedTasks(p, (keys.task ?? []).map(task => ({ task })), false)
  const cards = (keys.card ?? []).length ? p.rows('select * from cards where id in (select value from json_each(?)) and task in (select id from tasks where thread in (select id from active_threads))', JSON.stringify(keys.card))
    .map(c => ({ ...c, scope: JSON.parse(c.scope), answer: c.answer ? JSON.parse(c.answer) : null })) : []
  const turns = (keys.turn ?? []).length ? p.rows('select id,thread,member,state,queued,diagnostics from conversation_turns where id in (select value from json_each(?))', JSON.stringify(keys.turn))
    .map(row => ({ ...row, diagnostics: JSON.parse(row.diagnostics ?? 'null') })) : []
  return {
    seq,
    events,
    removedEvents: eventIds.filter(id => !present.has(id)),
    tasks: live(work.tasks),
    roots: work.roots,
    cards,
    conversationWork: live(conversationTasksById(p, keys.work ?? [])),
    conversationTurns: turns,
    liveMessages: (keys.live ?? []).length ? live(liveMessageView(p, keys.live, null)) : [],
  }
}

function threadHistory(p: Pack, a: Record<string, any>) {
  const thread = uid(a.thread)
  p.one('select id from active_threads where id=?', thread)
  const limit = z.number().int().min(1).max(500).optional().parse(a.limit) ?? snapshotWindow
  const position = (id: string, label: string) => {
    const row = p.rows('select rowid seq from events where id=? and thread=?', uid(id), thread)[0]
    if (!row) throw Error(label)
    return row.seq as number
  }
  const before = a.before === undefined ? Number.MAX_SAFE_INTEGER : position(a.before, 'This conversation history is no longer available.')
  const page = p.rows(`select e.rowid seq from events e where e.thread=? and e.rowid<? and ${visibleEvent} order by e.rowid desc limit ?`, thread, before, limit)
  const through = a.through === undefined ? Number.MAX_SAFE_INTEGER : position(a.through, 'This message is no longer available.')
  const lowest = Math.min(page.at(-1)?.seq ?? before, through)
  const rows = snapshotEventRows(p, 'e.thread=? and e.rowid>=? and e.rowid<?', thread, lowest, before)
  const events = activityTranscript(rows.map(row => ({ ...row, body: JSON.parse(row.body) })), {}, [])
  const ids = rows.map(row => row.id)
  const older = rows.length > 0 && !!p.rows(`select 1 from events e where e.thread=? and e.rowid<? and ${visibleEvent} limit 1`, thread, lowest).length
  return {
    thread, events, ...referencedTasks(p, events, false),
    liveMessages: liveMessageView(p, ids, null),
    historyBefore: older ? rows[0].id : null,
  }
}

function buildPackSnapshot(p: Pack, full = false) {
    const councils = councilSittings(p)
    const archivedCouncils = councilSittings(p,'archived')
    const removedGroups = archivedGroups(p)
    const archivedThreads = new Set([...archivedCouncils.map(sitting=>sitting.id),...removedGroups.map(group=>group.id)])
    const updates = inboxUpdates(p)
    const window = full ? undefined : eventWindow(p, updates.map(update => update.id))
    const events = window
      ? projectSnapshotEvents(p, snapshotEventRows(p, 'e.rowid in (select value from json_each(?))', JSON.stringify(window.seqs)), archivedThreads)
      : projectFullEvents(p, snapshotEventRows(p, '1'), archivedThreads)
    const work = window ? referencedTasks(p, events, true) : allTasks(p)
    const cursors = window?.cursors ?? {}
    const since = Object.fromEntries(events.filter(event => cursors[event.thread] === event.id).map(event => [event.thread, event.at]))
    return withGithubActivity({
      workshopNews: workshop ? workshopNews(workshop) : 0,
      resident: packResidentState(p),
      serialIssues: serialIssueBatchView(p),
      liveMessages: window ? liveMessageView(p, events.map(event => event.id), since) : liveMessageView(p),
      workshop: workshopOf(p) === p ? {...workshopIdentity(p), auditor:auditorThread(p), alpha:workshopAlphaThread(p), permissions:permissionsResident(p)} : null,
      sidebarOrder: JSON.parse(p.rows("select value from owner_inputs where key='sidebar-agent-order'")[0]?.value ?? '[]'),
      nextPortraitIndex: p.one('select coalesce(max(rowid),0) n from agents').n,
      lastAgentModel: JSON.parse(p.rows('select binding from roster_agents order by portrait_index desc limit 1')[0]?.binding || 'null'),
      inboxUpdates: updates,
      pendingNotificationItems: pendingNotificationItems(p),
      taskInbox: taskInboxView(p),
      issueBatchTasks: p.rows("select b.task from issue_batches b join tasks t on t.id=b.task where t.state='waiting_for_teammate'").map(row=>row.task),
      firstAssignments: firstAssignments(p),
      routineChat: routineChatState(p),
      githubTriage: githubTriageReceipts(p),
      chatMergeStatuses: chatMergeStatuses(p),
      orchestration: actionReceipts(p),
      consultations: p.rows(
        `select c.*,t.owner member,exists(select 1 from background_assignments b where b.child=c.child) background,
        (select invocation from goal_consultations g where g.child=c.child) invocation from consultations c join tasks t on t.id=c.child join active_threads h on h.id=t.thread
        union all select c.child,c.request,c.continuation,null,null,coalesce(c.unavailable,'Agent removed'),child.owner,exists(select 1 from background_assignments b where b.child=c.child),
        (select invocation from goal_consultations g where g.child=c.child) from consultations c
        join tasks parent on parent.id=c.continuation join active_threads h on h.id=parent.thread
        join tasks child on child.id=c.child where child.thread not in (select id from active_threads) and exists(select 1 from consultations sibling where sibling.continuation=c.continuation and sibling.child!=c.child)`,
      ),
      reports: p.rows(
        "select * from reports r where not exists(select 1 from consultations c where c.child=r.task) and exists(select 1 from events e where e.kind='report' and e.thread in (select id from active_threads) and json_extract(e.body,'$.id')=r.id)",
      ),
      switches: p.rows(
        'select * from switches where thread in (select id from active_threads)',
      ),
      groups: p.rows(
        `select g.*,coalesce(n.title,'') title from groups g left join group_titles n on n.thread=g.id where g.id in (select id from active_threads)`,
      ).filter(group=>!archivedThreads.has(group.id)),
      archivedGroups: removedGroups,
      councils,
      archivedCouncils,
      councilSettings: Object.fromEntries([...new Set(councils.map(sitting=>sitting.series))]
        .map(series=>[series,councilSeriesSettings(p,series)])),
      councilIssueOutputs: p.rows('select * from council_issue_outputs order by rowid'),
      councilMembers: p.rows(
        'select council,id,kind,name,lens,chair,decider from council_members where council in (select id from active_threads) order by chair desc,rowid',
      ),
      councilMurmurs: councilMurmurs(p),
      councilStreams: councilStreams(p),
      ...hearingSnapshot(p),
      ...groupRoomSnapshot(p),
      councilPosts: p.rows('select session,member,text,at from council_posts order by at,rowid'),
      councilTemperatures: p.rows('select session,member,value,note,at from council_temperatures order by at,rowid'),
      councilPositions: p.rows('select session,member,target,finding,position,reason from council_positions order by at,rowid'),
      councilSessions: p.rows(
        "select id,council,objective,case when phase='assessing' and exists(select 1 from council_debates d where d.session=council_sessions.id) then 'debating' else phase end phase,(select round from council_debates d where d.session=council_sessions.id) round,(select rounds from council_debates d where d.session=council_sessions.id) rounds,opened from council_sessions where council in (select id from active_threads) order by opened,rowid",
      ),
      councilTurns: p.rows(
        'select c.session,c.member,c.kind,t.state from council_turns c join tasks t on t.id=c.task where c.attempt=(select max(attempt) from council_turns x where x.session=c.session and x.member=c.member and x.kind=c.kind)',
      ),
      councilAssessments: p
        .rows('select session,member,stance,body from council_assessments')
        .map((a) => ({ ...a, body: JSON.parse(a.body) })),
      councilReports: p.rows(
        'select id,session,version,markdown,at from council_reports order by at,rowid',
      ),
      councilBriefs: p.rows('select report,body from council_briefs').map((b) => ({ report: b.report, ...JSON.parse(b.body) })),
      councilArtifacts: p.rows(
        'select id,council,name,lines,pages,event,at from council_artifacts where council in (select id from active_threads) order by at,rowid',
      ),
      pack: { ...p.one('select * from pack'), id: p.id, workspace: storedWorkspace(p) },
      memberInstructions: p.rows(
        'select member,path from member_instructions order by position',
      ),
      agents: p.rows(
        "select a.id,a.name,a.avatar,a.role,a.binding,a.portrait_index,a.color,a.pattern,a.glasses,d.id denId,d.name denName,d.mission denMission,coalesce(x.specialties,'') specialties,coalesce(x.ownership,'') ownership,coalesce(x.description,'') description,coalesce(x.dayToDay,'') dayToDay,(select id from private_revisions r where r.member=a.id order by r.rowid desc limit 1) memory_version,(select id from working_revisions w where w.member=a.id order by rowid desc limit 1) working_version from roster_agents a left join teammate_profiles x on x.member=a.id left join den_members dm on dm.member=a.id left join dens d on d.id=dm.den order by a.portrait_index",
      ).map(agent=>p===commandCenter && agent.id===chiefChat(p)?.member ? {...agent,chief:true} : agent),
      removed: p.rows(
        'select a.id,a.name,a.role,a.avatar,a.color,a.pattern,a.glasses,a.rowid-1 as portrait_index,m.removed_at from removed_members m join agents a on a.id=m.member order by m.removed_at desc',
      ),
      threads: p.rows(`select h.id,h.owner,h.peer,h.root,h.binding,
        case when s.thread is not null then 'slack' end surface
        from threads h left join slack_conversations s on s.thread=h.id
        where h.id in (select id from active_threads) order by h.rowid`).filter(thread=>!archivedThreads.has(thread.id)),
      messageReactions: p.rows('select r.event,r.emoji,r.device from message_reactions r join events e on e.id=r.event join active_threads h on h.id=e.thread order by r.event,r.emoji,r.device'),
      hiddenEvents: p.rows('select m.event from hidden_messages m join events e on e.id=m.event join active_threads h on h.id=e.thread').map(row => row.event),
      events,
      eventHistory: cursors,
      syncSeq: syncSeq(p),
      conversationWork: conversationTasks(p).filter(task=>!archivedThreads.has(task.thread)),
      groupRecipients: true,
      designReviewImports: true,
      groupNames: true,
      conversationModels: conversationModelSettings(p),
      subscriptionRecovery: recoveryPolicies(p),
      modelPlacement: modelPlacementPolicies(p),
      modelPlacementReceipts: modelPlacementReceipts(p),
      conversationModes: conversationModes(p),
      conversationTurns: p.rows(`select id,thread,member,state,queued,diagnostics from conversation_turns
        where state!='completed' or id in (select id from conversation_turns order by rowid desc limit 100)
        order by rowid desc`).map(row=>({...row,diagnostics:JSON.parse(row.diagnostics ?? 'null')})),
      tasks: work.tasks.filter(task=>!archivedThreads.has(task.thread)),
      roots: work.roots,
      outbox: p.rows('select id,state,tries from outbox'),
      operations: p
        .rows(
          'select * from operations where task in (select id from tasks where thread in (select id from active_threads))',
        )
        .map((o) => {
          const args = JSON.parse(o.args)
          if (o.kind !== 'team.assignment') return { ...o, args }
          const { member, question, criteria, homebase, child, decision } = args
          const rule = !!p.rows('select 1 from assignment_approval_rules where operation=?', o.id).length
          return { ...o, args: { member, question, criteria, homebase, child, decision, rule } }
        }),
      cards: p
        .rows(
          'select * from cards where task in (select id from tasks where thread in (select id from active_threads))',
        )
        .map((c) => ({
          ...c,
          scope: JSON.parse(c.scope),
          answer: c.answer ? JSON.parse(c.answer) : null,
        })),
      grants: p.rows(
        'select * from grants where member in (select id from active_agents)',
      ),
    })
}

const slackWorkspace = z.string().regex(/^T[A-Z0-9]+$/)

const drainReads = new Set(['answerNotificationRead','reportNotificationAuthorRead','connectedMessageGuard','iosShareCatalog','attachmentSendStatus','hostPermissions','packs','snapshot','sync','history','messageSearch','taskHistory','version','workshopInfo','workshopDependencyState','workshopDependencyItems','packNotificationCounts','slackDMReplies','slackChannelReplies','commandCenter','commandCenterHome','commandCenterCost','peopleDirectory','externalConversations','externalForwardOptions','chiefForwardOptions','chiefIntakeOptions','chiefIntakeSource','chiefIntakeStatus','chiefConnectorReplies','telegramOwnerReplies'])
let foreground = 0
const commandCenterWork = new CommandCenterWork()
const command = async (action: string, args: Record<string, any>, attachmentSession?: string) => {
  if (action === 'deploymentDrain') {
    const mode = z.enum(['begin','status','cancel']).parse(args.mode)
    if (mode === 'begin' && !draining()) drainExpires = Date.now() + 45 * 60_000
    if (mode === 'cancel') drainExpires = 0
    const expires = draining() ? drainExpires : null
    const active = engine.inFlight + conversation.inFlight + foreground + extensionWork.inFlight
    const tasks = expires === null ? [] : [...engine.active.values()].map(({ p, t, abort }) => ({
      pack: p.id, thread: t.thread, task: t.id, attempt: t.epoch,
      steerable: !abort.signal.aborted && !!engine.deploymentSteering.current(p, t.id, t.epoch),
    }))
    return { expires, active, ready: expires !== null && active === 0, tasks,
      otherActive: { engine: engine.inFlight - engine.active.size, conversation: conversation.inFlight,
        foreground, extensions: extensionWork.inFlight } }
  }
  if (action === 'ownerTasks') {
    const p = findPack(uid(args.pack)), thread = uid(args.thread)
    return engine.ownerTasks(p, thread, args.operation, draining(), engine.deploymentSteering,
      (id, text, operator): Promise<unknown> => command('conversationSteer', { pack: p.id, thread, id, text, operator }))
  }
  if (drainReads.has(action)) return children.run(() => handleCommand(action, args, attachmentSession))
  if (draining()) {
    // Reject before calling the command handler, including before any acceptance
    // or deduplication lookup. Only opt-in composers consume this receipt.
    if (args.composerSendReceipt === true && (action === 'message' || action === 'chiefMessage' || action === 'attachFiles' && args.send === true))
      return { composerSend: 'rejected-before-acceptance', message: deploymentDrainMessage }
    throw Error(deploymentDrainMessage)
  }
  foreground++
  try { return await children.run(() => handleCommand(action, args, attachmentSession)) }
  finally { foreground-- }
}

async function handleCommand(action: string, a: Record<string, any>, attachmentSession?: string) {
  if (action==='connectedMessageGuard') return connectedDeliveryAuthorized(findPack(uid(a.authorization?.pack)),a)
  if (action === 'iosShareCatalog' || action === 'iosShareDelivery') {
    const center = a.chief === true ? commandCenter : undefined
    const catalog = iosShareCatalog(releaseProjectPacks(), center)
    if (action === 'iosShareCatalog') return catalog
    const { pack, thread, member, key, text, files } = parseIOSShare(a.input, uid(a.device))
    const target = catalog.find(r => r.pack === pack && r.thread === thread && r.member === member)
    if (!target) throw Error('This conversation is no longer available for sharing.')
    if (files.length) return handleCommand('attachFiles', { pack, thread, key, caption: text, files, send: true })
    if (ownerIntent(undefined,text) || isReleaseGoalCommand(text) || /^\s*\/goal\b/i.test(text))
      throw Error('Open the conversation in Wolfpack to run this command.')
    if (target.chief) return handleCommand('chiefMessage', { pack, thread, key, text, incomingShare: true })
    return handleCommand('message', {
      pack, thread, key, text, client: 'ios', desktopConnected: a.desktopConnected === true, incomingShare: true,
    })
  }
  if (action === 'chiefIntakeStatus' || action === 'chiefIntakeCancel')
    return chiefIntakeRecovery(commandCenter,a,action === 'chiefIntakeCancel')
  if (action === 'handOffAssignment') {
    if (!workshop) throw Error('Workshop is unavailable.')
    return ownerHandoff(workshop, packs, { pack: uid(a.pack), task: uid(a.task), note: a.note === undefined ? undefined : str(a.note, 1200) })
  }
  if (action === 'chiefIntakeOptions' || action === 'chiefIntakeSend' || action === 'chiefIntakeSource') {
    const sources = [...packs].filter(project => project.id !== commandCenterPack)
    if (action === 'chiefIntakeSource') return chiefIntakeSource(commandCenter, sources, a)
    const project = sources.find(project => project.id === a.pack)
    if (!project) throw Error('The source Pack is unavailable.')
    return action === 'chiefIntakeOptions' ? chiefIntakeOptions(project, commandCenter, a) : chiefIntake(project, commandCenter, a)
  }
  if (action === 'externalConversations') return externalConversations(dirname(base),releaseProjectPacks(),a)
  if (action === 'externalForwardOptions') return externalForwardOptions(dirname(base),commandCenter,releaseProjectPacks(),a)
  if (action === 'externalForwardSend') return externalForwardSend(dirname(base),commandCenter,releaseProjectPacks(),a)
  if (action === 'peopleFactReview') return reviewFact(dirname(base), a)
  if (action === 'peopleInvite') {
    const root = dirname(base)
    let person = typeof a.person === 'string' ? uid(a.person) : undefined
    if (!person) {
      const target = [...packs].find(p => p !== workshop && p.id !== commandCenterPack && p.id === a.pack)
      if (!target) throw Error('Choose the Pack this teammate works with.')
      person = rememberPerson(root, target.id, { person: a.name, email: a.email ?? '', github: a.github ?? '' },
        { source: 'owner', label: 'You, in People' }).person.id
    }
    const invite = createPersonInvite(root, person)
    return { url: `${publicBase()}/invite/${invite.token}`, expires: invite.expires, name: invite.name }
  }
  if (action === 'peopleDirectory' || action === 'peopleReview') {
    const choices = [...packs].filter(p=>p!==workshop && p.id!==commandCenterPack)
      .map(p=>({id:p.id,name:p.one('select name from pack').name as string}))
      .sort((a,b)=>a.name.localeCompare(b.name))
    return action === 'peopleDirectory' ? peopleDirectory(dirname(base), choices) : reviewPerson(dirname(base),a,choices)
  }
  if (action.startsWith('hostPermissions')) return hostPermissionCommand(action, a)
  if ((action==='packs' || action==='commandCenter') && a.navigationOnly===true) {
    const chief = action==='commandCenter' ? chiefChat(commandCenter) : undefined
    return {...mobileNavigation(releaseProjectPacks(), action === 'commandCenter' ? workshop ?? undefined : undefined),...(chief && {chief:{pack:commandCenterPack,thread:chief.thread}})}
  }
  if (action==='commandCenterCostEvidence') {
    if (!workshop) throw Error('Workshop is unavailable.')
    return recordModelEvaluation(workshop,uid(a.task),a.evaluation,z.string().regex(/^[0-9a-f]{48}$/).parse(a.report))
  }
  if (action==='commandCenterCost') return commandCenterCosts.read(dirname(base), workshop)
  if (action==='commandCenterHome' || action==='commandCenter' && a.home===true) {
    const projects = [...packs].filter(p=>p!==workshop && p.id!==commandCenterPack)
    const summaries = a.workSummaries===true
    const home = await commandCenterHome(projects,!summaries,a.recentChats===true)
    const active = summaries ? commandCenterWork.read(projects,home.work,!draining()) : undefined
    if (active?.refresh) {
      foreground++
      void active.refresh.finally(()=>{ foreground-- })
    }
    const rows = summaries && a.activityFeed!==true ? [] : routineOutcomes(projects)
    const center = commandCenterState(action==='commandCenter' ? commandCenter : undefined,rows)
    return {
      ...center,
      ...home,
      ...(a.activityFeed===true && {
        outcomes:center.outcomes.map(outcome=>{
          const source=rows.find(row=>row.id===outcome.id && row.pack===outcome.pack)
          return {...outcome,name:outcome.name==='Scheduled routine' ? source?.name ?? outcome.name : outcome.name}
        }),
        verifiedOutcomes:mobileActivityOutcomes(projects),
      }),
      work:active?.work ?? home.work,
      ...(action==='commandCenter' && {externalConversations:true,peoplePending: peoplePending(dirname(base),projects.map(p=>p.id)) }),
    }
  }
  if (action === 'chiefNotificationTarget') {
    const chief = chiefChat(commandCenter)
    return chief ? { pack: commandCenterPack, thread: chief.thread } : null
  }
  if (action === 'commandCenter' || action === 'commandCenterBrief') {
    const outcomes = routineOutcomes(packs)
    if (action === 'commandCenter') return commandCenterState(commandCenter,outcomes)
    if (!commandCenter || !chiefChat(commandCenter)) throw Error('Set up Chief before requesting a brief.')
    await refreshCommandCenterBrief(commandCenter,outcomes)
    return commandCenterState(commandCenter,outcomes).highlights
  }
  if (action==='chiefConnectorMessage' || action==='chiefConnectorReplies' || action==='chiefTelegramAnswer') {
    if (!commandCenter) throw Error('Set up Chief first.')
    const source = z.string().regex(/^(?:slack:T[A-Z0-9]+:[UW][A-Z0-9]+|telegram:[1-9]\d{0,15}:[1-9]\d{0,15})$/).parse(a.source)
    if (action==='chiefTelegramAnswer') {
      if (!source.startsWith('telegram:')) throw Error('Answer this question in Chief’s Telegram chat.')
      return chiefTelegramAnswer(commandCenter,source,z.array(z.uuid()).max(64).parse(a.origins),uid(a.key),
        z.string().regex(/^[0-9a-f]{8}-[1-9]\d*$/).parse(a.reference),str(a.answer,4000))
    }
    if (action==='chiefConnectorReplies')
      return chiefConnectorReplies(commandCenter,source,z.array(z.uuid()).max(64).parse(a.origins))
    const image = source.startsWith('telegram:') ? connectorImageInput.optional().parse(a.image) : undefined
    const images = source.startsWith('slack:') ? slackImageInputs.parse(a.images) : image && [image]
    const forwards = source.startsWith('slack:') ? slackForwardsInput.parse(a.forwards) : undefined
    const files = source.startsWith('slack:') ? slackDMFilesInput.parse(a.files) : undefined
    return chiefConnectorMessage(commandCenter,source,uid(a.key),str(a.text),a.replyTo ? uid(a.replyTo) : undefined,images,forwards,files)
  }
  if (action === 'commandCenterSetup') {
    commandCenter = setupCommandCenter(base,packs)
    connectWorkshop(packs)
    chiefFeed.watch(commandCenter)
    reportFeed.watch(commandCenter)
    answerFeed.watch(commandCenter)
    return {pack:commandCenterPack,thread:chiefChat(commandCenter)!.thread}
  }
  if (action === 'chiefForwardOptions') return chiefForwardOptions(commandCenter,releaseProjectPacks(),a)
  if (action === 'chiefForwardReply') return chiefForwardReply(commandCenter,releaseProjectPacks(),a)
  if (action === 'chiefMessage') {
    if (!commandCenter) throw Error('Set up Chief in Command Center.')
    const center = commandCenter
    const thread = uid(a.thread)
    const text = str(a.text)
    if (isChiefTaskAmendment(text)) {
      return chiefTaskAmendment(center,packs,{
        pack:uid(a.pack),thread,key:uid(a.key),text,authenticatedOwner:a.connectedOwner===true,
        directComposer:!a.replyTo && !a.copiedQuote && !a.linkedMessage && !a.incomingShare &&
          !a.draft && !a.recipient && !a.groupRecipient && !a.appSelection,
      })
    }
    if (isReleaseGoalCommand(text)) {
      if (a.connectedOwner !== true || a.draft || a.recipient || a.groupRecipient || a.appSelection)
        throw Error('Only the authenticated owner can manage a release goal from Chief’s personal chat.')
      if (uid(a.pack) !== center.id) throw Error('Open Chief’s chat from Command Center.')
      return chiefReleaseGoalCommand(center,releaseProjectPacks,thread,uid(a.key),text)
    }
    // Only the synchronous, read-only settings validation can attest that this
    // attempt never reached acceptance. Do not infer this from an RPC error.
    const settings = () => ({
      replyTo: a.replyTo ? uid(a.replyTo) : undefined,
      selected: messageAppSelection(center,thread,a.appSelection),
    })
    let validated: ReturnType<typeof settings>
    try {
      validated = settings()
    } catch (error) {
      if (a.composerSendReceipt !== true) throw error
      return { composerSend: 'rejected-before-acceptance', message: commandError(error) }
    }
    const { replyTo, selected } = validated
    return center.tx(()=>{
      const task = chiefMessage(center,thread,uid(a.key),text,{
        replyTo,fresh:a.fresh===true,ownerComposer:a.incomingShare !== true && !selected && !a.copiedQuote && !a.linkedMessage && !a.draft,
        reportAuthorized:a.connectedOwner === true,
        authenticatedDirectOwner:a.connectedOwner === true && a.pack === center.id &&
          !replyTo && !a.copiedQuote && !a.linkedMessage && !a.incomingShare &&
          !a.draft && !a.recipient && !a.groupRecipient && !selected,
      })
      if (selected) saveMessageSelection(center,thread,task,selected)
      return task
    })
  }
  if (action === 'workshopInfo') return {id:workshop?.id,thread:workshop && workshopIdentity(workshop)?.thread,checkout:sourceCheckout(developmentCheckout) ? developmentCheckout : ''}
  if (action === 'workshopLatestBuild') return workshop ? latestWorkshopBuild(workshop) : null
  if (action === 'workshopAlpha' || action === 'workshopNewPack') {
    if (!workshop) {
      workshop = createWorkshop(base,packs)
      desktopFeed.watch(workshop)
      reportFeed.watch(workshop)
      answerFeed.watch(workshop)
      installSkillTables(workshop)
      installReviews(workshop)
      installHomebaseAuditor(workshop)
      installPermissionsResident(workshop)
      installModelAdvisor(workshop)
      teamAudits.sync(workshop)
      await syncHomebase(workshop)
      await installWorkshopBabysitting(workshop)
    }
    if (action === 'workshopNewPack') return {pack:workshop.id,since:Date.now(),...masonNewPackPrompt(workshop)}
    return {pack:workshop.id,...workshopAlpha(workshop)}
  }
  if (action === 'workshopCreate') {
    const source = a.homebase ? str(a.homebase,4096) : undefined
    if (source && !remotePathAllowed(existsSync(source) ? realpathSync(source) : source)) throw Error('This location is outside the folders this server lets browsers and phones use.')
    workshop = createWorkshop(base,packs,source,a.adopt ? uid(a.adopt) : undefined)
    desktopFeed.watch(workshop)
    reportFeed.watch(workshop)
    answerFeed.watch(workshop)
    installSkillTables(workshop)
    installReviews(workshop)
    installHomebaseAuditor(workshop)
    installPermissionsResident(workshop)
    installModelAdvisor(workshop)
    teamAudits.sync(workshop)
    await syncHomebase(workshop)
    await installWorkshopBabysitting(workshop)
    return workshop.id
  }
  if (action === 'packNotificationCounts') {
    const projects = releaseProjectPacks()
    const counts = Object.fromEntries(projects.map(p => [p.id, notificationCount(p)]))
    return a.includeDirectory === true ? { counts, packs: packDirectory(projects) } : counts
  }
  if (action === 'agentMailSettings') {
    const p = findPack(uid(a.pack))
    if (a.action === 'assign' && a.inbox !== null)
      p.one('select 1 from active_agents where id=?', uid(a.member))
    return broker('agentMailAdmin', {...a,pack:p.id})
  }
  if (action === 'version') return buildInfo()
  if (action === 'packs') {
    const projects = releaseProjectPacks()
    return packDirectory(a.ownerChatDirectory && workshop ? [...projects, workshop] : projects)
  }
  if (action === 'modelCostPacks') return packDirectory([...packs])
  if (action === 'discovery') {
    const installed = (discovery ??= assistantPaths())
    return a.pack
      ? [
          ...installed,
          ...findPack(uid(a.pack)).rows(
            "select name,path,'Registered only' as tier from registrations",
          ),
        ]
      : installed
  }
  if (action === 'firstRun')
    return (await import('./first-run.ts')).firstRunState([...packs].filter(p => p !== workshop).map(p => p.id), undefined, id => {
      try { return (findPack(id).rows("select s.thread from group_settings s join active_threads t on t.id=s.thread where s.format='build' order by s.at desc limit 1")[0] as { thread?: string } | undefined)?.thread }
      catch { return undefined }
    })
  if (action === 'firstRunChecklist') {
    const existing = a.pack ? findPack(uid(a.pack)) : undefined
    let homebase = false
    if (existing) homebase = !!storedWorkspace(existing).homebase
    else if (a.homebase) {
      try { homebase = !!resolveWorkspace({ homebase: a.homebase }, base).settings.homebase }
      catch {}
    }
    return (await import('./first-run.ts')).firstRunChecklist(homebase)
  }
  if (action === 'previewPackWorkspace') {
    const existing = a.pack && findPack(uid(a.pack))
    const { settings, text } = existing ? workspaceForPack(existing, a) : resolveWorkspace(a, base)
    return {
      homebase: settings.homebase,
      file: settings.instructionFile,
      preview: text.slice(0, 1200),
    }
  }
  if (action === 'createPack') {
    const name = str(a.name, 80), request = a.request === undefined ? undefined : uid(a.request).toLowerCase()
    const id = request ?? uuid()
    if (id===commandCenterPack) throw Error('Open Command Center to set up its workspace.')
    const requested = a.workspace ?? {}
    const fingerprint = digest(JSON.stringify([name, a.starters === true, requested.repositoryUrl,
      requested.homebase, requested.instructionMode, requested.instructionText, requested.instructionFile]))
    if (request) {
      const active = packCreations.get(id)
      const saved = [...packs].find(pack => pack.id === id)
      if (active || saved) {
        const prior = active?.fingerprint ?? saved?.rows("select result from commands where id='pack:creation'")[0]?.result
        if (prior !== fingerprint) throw Error('This request already belongs to a different Pack setup.')
        return active?.result ?? id
      }
      if (existsSync(join(base, id))) throw Error('This Pack could not be opened. Check the server before retrying setup.')
    }
    const create = async () => {
      const clone = requested.repositoryUrl ? await provisionServerWorkspace(base, id, requested) : undefined
      const { settings } = clone ?? resolveWorkspace(requested, base)
      let p: Pack | undefined
      try {
        p = new Pack(base, id, name)
        saveWorkspace(p, name, settings, request ? fingerprint : undefined)
      } catch (error) {
        p?.db.close()
        await clone?.discard()
        await rm(join(base, id), { recursive: true, force: true })
        throw error
      }
      packs.add(p)
      desktopFeed.watch(p)
      reportFeed.watch(p)
      answerFeed.watch(p)
      connectWorkshop(packs)
      provisionPackResident(p)
      await syncHomebase(p)
      teamAudits.sync(p)
      return p.id
    }
    if (!request) return create()
    const result = create()
    packCreations.set(id, { fingerprint, result })
    try { return await result }
    finally { packCreations.delete(id) }
  }
  if (action.startsWith('extension'))
    return extensionServiceCommand(action,a,{root:join(base,'..'),packs:()=>packs,findPack})
  const p = findPack(uid(a.pack))
  if (action === 'answerNotificationRead') return directAnswerForPush(p,uid(a.thread),uid(a.event),a.manual===true)
  if (action === 'reportNotificationAuthorRead') {
    const thread = uid(a.thread), event = uid(a.event)
    const report = z.string().regex(/^[a-f0-9]{64}$/).parse(a.report)
    const sender = reportNotificationAuthor(p,thread,event,report)
    return sender ? {pack:p.id,thread,event,report,sender} : null
  }
  if (action === 'answerNotificationNotify') {
    const answer = directAnswer(p,uid(a.thread),uid(a.event),true)
    if (!answer) throw Error('This direct owner answer is unavailable.')
    host.notice(answerNotice(answer))
    return {event:answer.event,thread:answer.thread}
  }
  if (action === 'wateringHole') {
    if (p===workshop || p.id===commandCenterPack) throw Error('Choose a regular Pack')
    if (a.operation?.action==='say' || a.operation?.action==='consult' || a.operation?.action==='read' && a.operation.task===undefined) {
      const room=wateringHoleCommand(p,{action:'status'},a.wateringDevice,a.wateringBase,a.expected)
      if (!room?.page || !('member' in room) || !room.member) throw Error('This Pack’s Watering Hole is closed')
      const guest=a.operation.action==='consult' ? findPack(uid(a.operation.pack)) : undefined
      if (guest && (guest===workshop || guest.id===commandCenterPack)) throw Error('Choose a project Pack')
      return operatorRoom(p,room.page,room.member,a.wateringDevice,a.operation,request=>answerPage(guest ?? p,broker,request),guest)
    }
    return wateringHoleCommand(p,a.operation,a.wateringDevice,a.wateringBase,a.expected)
  }
  if (action === 'pageLeadSet') return assignPageLead(p,z.string().regex(/^[\da-f]{48}$/u).parse(a.id),uid(a.member))
  // Deliberately absent from runtimeCommands. Only the server's signed-in viewer route calls this.
  if (action === 'hostedAgentInteract') {
    return agentInteract(p,a.id,a.room,a.identity,a.operation,request=>answerPage(p,broker,request))
  }
  if (action === 'pageEmbedPoll') {
    embedPoll(p,a.id,a.poll,a.remove===true)
    return {embedded:a.remove!==true}
  }
  if (action === 'hostedPageInteract') {
    return pageInteract(p,z.string().regex(/^[\da-f]{48}$/u).parse(a.id),
      {ownerPage:false,viewer:a.viewer,owner:a.owner===true,session:a.session},a.operation,request=>answerPage(p,broker,request))
  }
  if (action === 'ownerPageRead' || action === 'ownerPageAsk') {
    const scope = a.ownerPageDeviceRead === true ? { thread: uid(a.thread) } : undefined
    const page = readOwnerReportPage(p, z.string().regex(/^[\da-f]{48}$/u).parse(a.id), scope)
    if (!page) throw Error('This owner Page is unavailable.')
    const dialogue = await pageInteract(p,a.id,{ownerPage:true,scope},
      action === 'ownerPageAsk' ? {action:'ask',text:a.text,key:a.key} : {action:'read'},
      request=>answerPage(p,broker,request))
    return {...page,...dialogue}
  }
  if (action === 'telegramOwnerMessage' || action === 'telegramOwnerReplies' || action === 'telegramOwnerAnswer') {
    if (p.id === commandCenterPack || workshopIdentity(p)) throw Error('Choose a project Pack.')
    const scope = {
      member: uid(a.member),
      source: telegramOwnerSource.parse(a.source),
      repository: telegramRepository.parse(a.repository),
      level: z.enum(['read','work']).optional().parse(a.level),
    }
    if (action === 'telegramOwnerMessage') return telegramOwnerMessage(p,scope,uid(a.key),str(a.text,4000),connectorImageInput.optional().parse(a.image),z.string().max(3500).optional().parse(a.connectedReply))
    const origins = z.array(z.uuid()).max(64).parse(a.origins)
    if (action === 'telegramOwnerReplies') return telegramOwnerReplies(p,scope,origins)
    return telegramOwnerAnswer(p,scope,origins,uid(a.key),z.string().regex(/^[0-9a-f]{8}-[1-9]\d*$/).parse(a.reference),str(a.answer,4000))
  }
  if (action === 'telegramDMAnswer') {
    if (p===commandCenter) throw Error('Use the private Chief bot.')
    return answerTelegramDM(p, broker, a)
  }

  if (action === 'slackDMReplies')
    return slackDMReplies(p,uid(a.thread),z.array(z.uuid()).min(1).max(64).parse(a.origins),
      slackWorkspace.optional().parse(a.team),true,a.includeVerdicts===true)
  if (action === 'slackDMVerdict')
    return slackDMVerdict(p,uid(a.thread),slackWorkspace.parse(a.team),uid(a.origin),uid(a.reply),uid(a.report))
  if (action === 'slackRoutineReportQueue' || action === 'slackRoutineReportClaim' || action === 'slackRoutineReportSettle') {
    if (p.id === commandCenterPack || workshopIdentity(p)) throw Error('Choose a project Pack.')
    if (action === 'slackRoutineReportQueue') return slackReportQueue(p,slackReportConnector.parse(a.connector))
    const target = slackReportDestination.parse(a.destination)
    if (action === 'slackRoutineReportSettle') return settleSlackReport(p,target,uid(a.tick),z.number().int().min(1).max(5).parse(a.attempt),slackReportOutcome.parse(a.result))
    return slackReportJobs(p,target,Date.now(),uid(a.tick))
  }
  if (action === 'slackChannelReports' || action === 'slackChannelReportDelivered') {
    if (p.id === commandCenterPack || workshopIdentity(p)) throw Error('Choose a project Pack.')
    const scope = slackChannelScope.omit({root:true}).parse(a)
    if (action === 'slackChannelReports') return slackChannelReports(p,scope)
    return acknowledgeSlackChannelReport(p,scope,uid(a.id),z.enum(['confirmed','unavailable','uncertain']).parse(a.status))
  }
  if (action === 'slackChannelMessage' || action === 'slackChannelReplies' || action === 'slackChannelResultAccess') {
    if (p.id === commandCenterPack || workshopIdentity(p)) throw Error('Choose a project Pack.')
    const scope = slackChannelScope.parse(a)
    if (action === 'slackChannelResultAccess') {
      const origin = uid(a.origin), reply = uid(a.reply)
      return slackChannelReplies(p,scope,[origin]).some(row=>row.id===reply && row.origin===origin) && alphaReplyAccess(p,origin)?.available===true
    }
    if (action === 'slackChannelReplies')
      return slackChannelReplies(p,scope,z.array(z.uuid()).min(1).max(64).parse(a.origins)).map(reply=>{
        const access = alphaReplyAccess(p,reply.origin,false)
        return access ? {...reply,ownerResult:true,...(!access.available && {text:'The earlier handoff result is no longer available for this Slack request.'})} : reply
      })
    return slackChannelMessage(p,{...scope,user:slackUser.parse(a.user),app:z.string().regex(/^A[A-Z0-9]+$/).parse(a.app)},uid(a.key),str(a.text,4000),slackChannelInput.parse(a))
  }

  if (action === 'setMessageReaction') return setMessageReaction(p.db, a)
  if (action === 'reviewProof') return addNativeReviewProof(p,a.proof)
  if (action === 'githubSignal') return routeGithubSignal(p,a.signal)
  if (action === 'issueBuilders') return issueBuildersView(p,uid(a.thread),a.build===undefined?undefined:uid(a.build))
  if (action === 'issueBuilderMessage') return issueBuilderMessage(p,uid(a.thread),uid(a.build),str(a.text,1600),uid(a.request))
  if (action === 'issueBatchParallel') return enableParallelIssueBuilds(p,uid(a.batch),a.slots)
  if (action === 'issueBatchReviewBots') return setIssueReviewBots(p,uid(a.batch),z.array(z.enum(reviewBots)).max(2).parse(a.bots))
  if (action === 'issueBatchReviews') return setIssueReviewsRequired(p,uid(a.batch),z.boolean().parse(a.required))
  if (action === 'issueBuildRetry') return retryIssueBuild(p,uid(a.batch),str(a.issue,1000),
    a.build===undefined ? undefined : {previousBuild:uid(a.build),ownerResume:true})
  if (action === 'packResidentScan') {
    scanPackResident(p,Date.now(),true)
    return packResidentState(p)
  }
  if (action === 'packResidentMonitoring') return setPackResidentMonitoring(p,z.boolean().parse(a.enabled))
  if (action === 'ownerInputState') return ownerInputState(p)
  if (action === 'saveOwnerInput') return saveOwnerInput(p, a.entry)
  if (action === 'importOwnerInputs') return importOwnerInputs(p, a.entries)
  if (action === 'agentSkills') {
    const member = uid(a.member)
    p.one('select id from active_agents where id=?', member)
    return skillCatalog(p, member, [member])
  }
  if (action === 'reviewPreview') return previewReview(p, uid(a.task))
  if (action === 'reviewSubmit') return submitReview(p, uid(a.task), str(a.digest, 64))
  if (['workshopDependencyState','workshopDependencyScan','workshopDependencyItems','workshopDependencySourceSave','workshopDependencySourceRemove'].includes(action)) {
    const thread = p === workshop && aegisThread(p)
    if (!thread || a.thread !== thread) throw Error('Open Aegis in Workshop.')
    if (action === 'workshopDependencyScan') void dependencyWatches.scan(p, packs)
    if (action === 'workshopDependencySourceSave') return dependencyWatches.saveSubject(p,packs,uid(a.source),str(a.label,200),str(a.url,2048))
    if (action === 'workshopDependencySourceRemove') return dependencyWatches.removeSubject(p,uid(a.id))
    if (action === 'workshopDependencyItems') return dependencyWatches.items(p, a.query === undefined ? '' : str(a.query, 200), a.offset === undefined ? 0 : z.number().int().nonnegative().parse(a.offset))
    return dependencyWatches.state(p)
  }
  if (['workshopAuditState','workshopAuditScan','workshopAuditBrief'].includes(action)) {
    const thread = p === workshop && auditorThread(p)
    if (!thread || a.thread !== thread) throw Error('Open the Auditor in Workshop.')
    if (action === 'workshopAuditScan') await homebaseAudits.scan(p, packs)
    if (action === 'workshopAuditBrief') return homebaseAudits.brief(p, findPack(uid(a.source)), uid(a.recipient), str(a.home,4096), z.number().int().parse(a.checked))
    return homebaseAudits.state(p, packs)
  }
  if (action.startsWith('workshop')) {
    if (p !== workshop || a.thread !== workshopIdentity(p)?.thread)
      throw Error('Open Improvements in Dexter’s Workshop conversation.')
    switch (action) {
      case 'workshopState':
        return {...improvementsState(p), impactReports:impactReportRoutes(p), unavailableReviewSources:p.rows('select pack from dexter_sources order by pack').filter(row=>![...packs].some(source=>source.id===row.pack)), overdueReviews:p.rows(`select r.id,r.pack,t.state,j.retries from improvement_reviews r join dexter_jobs j on j.task=r.task join tasks t on t.id=r.task where r.status='submitted' and r.created<=? and t.state in ('blocked','interrupted') order by r.created,r.id`,Date.now()-48*3600000), scout:skillScoutState(p), monitorPaused:!!p.one('select paused from pack').paused, sources:[...packs].filter(source=>source!==commandCenter).map(source => ({
          id:source.id,name:source===p?'Workshop':source.one('select name from pack').name,
          babysitting:source.rows("select enabled,version from app_installs where app='babysitting' and version is not null")[0],
          monitor:p.rows('select checked from dexter_babysitting_sources where pack=?',source.id)[0],
          paused:!!source.one('select paused from pack').paused,
          enabled:!!p.rows('select 1 from dexter_sources where pack=?',source.id).length,
        }))}
      case 'workshopCrewFeed': {
        const o = z.object({ before:z.number().int().nonnegative().optional(), since:z.number().int().nonnegative().optional(), limit:z.number().int().min(1).max(200).optional(),
          kind:z.enum(crewKinds).optional(), pack:z.string().max(200).optional(), q:z.string().max(200).optional(), offset:z.number().int().min(-1440).max(1440).optional() }).parse({
          before:a.before, since:a.since, limit:a.limit, kind:a.kind||undefined, pack:a.team||undefined, q:a.q||undefined, offset:a.offset })
        return crewFeed(p, workshopPacks(p).filter(source=>source!==commandCenter), o)
      }
      case 'workshopImpactReports':
        return setImpactReport(p,findPack(uid(a.source)),z.boolean().parse(a.enabled))
      case 'workshopBabysitting':
        setBabysittingMonitor(p,findPack(uid(a.source)),z.boolean().parse(a.enabled))
        return true
      case 'workshopAutonomy':
        setAutonomy(p,findPack(uid(a.source)),z.boolean().parse(a.enabled))
        return true
      case 'workshopSkillScout':
        if (a.run===true) return dispatchSkillScout(p,Date.now(),true)
        setSkillScout(p,z.boolean().parse(a.enabled))
        return true
      case 'workshopMemoryFeedback':
        return recordMemoryFeedback(p,uid(a.event),uid(a.version),memoryVerdict.parse(a.verdict))
      case 'workshopUndoMemory':
        return undoMemoryReview(p, uid(a.event))
      case 'workshopScoutExample':
        return queueScoutExample(p,uid(a.event))
      case 'workshopDecide':
        return decide(p, uid(a.id), z.enum(['approve', 'reject', 'changes']).parse(a.decision), z.string().max(1200).parse(a.note ?? ''), a.canary)
      case 'workshopInspect':
        return inspectVersion(p, a.key)
      case 'workshopPackage':
        return portableSkill(p, a.key)
      case 'workshopRelease':
        return p.tx(() => {
          releaseSkill(p, a.key, z.number().int().positive().parse(a.generation), z.enum(['disabled', 'active']).parse(a.status))
          return true
        })
      case 'workshopFeedback': {
        const detail = str(a.detail, 800)
        const invocation = uid(a.invocation)
        p.run(`insert into improvement_feedback(invocation,detail,at) select ?,?,?
          where not exists(select 1 from improvement_feedback where invocation=? and detail=?)`,
          invocation, detail, Date.now(), invocation, detail)
        return true
      }
    }
  }
  if (action.startsWith('apps')) {
    const state = await appsCommand(p, action, a)
    const buildLead = action==='appsList' && a.thread && issueBuilderLead(p,a.thread)
    if (buildLead) state.apps.unshift({
      id:buildersAppId,system:true,title:'Builders',description:'Open build conversations and follow test output.',
      version:'1',enabled:true,builder:buildLead,capabilities:[],pins:[a.thread],versions:[],activity:[],jobs:0,watches:0,
    })
    const identity = p === workshop && workshopIdentity(p)
    if (action === 'appsList' && identity && a.thread === identity.thread) {
      state.apps.unshift({
        id: 'workshop.improvements', system: true, title: 'Improvements',
        description: 'Review proposed skills, revisions and evidence.',
        version: '1', enabled: true, builder: identity.dexter, capabilities: [],
        pins: [a.thread], versions: [], activity: [], jobs: 0, watches: 0,
      })
    }
    if (action === 'appsList' && identity && a.thread && a.thread === aegisThread(p)) {
      state.apps.unshift({
        id: 'workshop.dependencies', system: true, title: 'Dependency intelligence',
        description: 'Watch Pack dependencies, advisories, releases and models.',
        version: '1', enabled: true, builder: p.one('select owner from threads where id=?', a.thread).owner,
        capabilities: [], pins: [a.thread], versions: [], activity: [], jobs: 0, watches: 0,
      })
    }
    if (action === 'appsList' && identity && a.thread && a.thread === auditorThread(p)) {
      state.apps.unshift({
        id: 'workshop.homebase-audit', system: true, title: 'Homebase audit',
        description: 'Review cleanup findings and scan your Pack homebases.',
        version: '1', enabled: true, builder: p.one('select owner from threads where id=?', a.thread).owner,
        capabilities: [], pins: [a.thread], versions: [], activity: [], jobs: 0, watches: 0,
      })
    }
    return state
  }
  if (action === 'managementConnection') return connection(p,a.enable===undefined?undefined:z.boolean().parse(a.enable))
  if (action === 'inboxReview') return reviewUpdates(p,a.events,a.reviewed)
  if (action === 'githubTriageAction') return actOnGithubFinding(p,a)
  if (action === 'packPullRequestWatches') return packPullRequestWatches(p,a.expanded === undefined ? undefined : uid(a.expanded))
  if (action === 'startPullRequestWatch') return startPullRequestWatch(p,a)
  if (action === 'setPullRequestWatchPaused') return setPullRequestWatchPaused(p,uid(a.id),
    z.string().regex(/^\d+(?:\.[0-9a-f]{16})?$/).parse(a.revision),z.boolean().parse(a.paused))
  if (action === 'setPullRequestWatchMerge') return setPullRequestWatchMerge(p,uid(a.id),
    z.string().regex(/^[0-9a-f]{64}$/).parse(a.revision),z.boolean().parse(a.enabled))
  if (action === 'routineState') {
    if (a.overview === true) {
      const delivery = a.delivery ? p.rows('select routine from chat_routine_ticks where task=?', uid(a.delivery))[0] : null
      return {
        presets: { [sentryRoutine]: routineState(p, sentryRoutine), [githubRoutine]: routineState(p, githubRoutine) },
        watches: packWatchList(p, -1),
        chatRoutines: chatRoutineList(p, undefined, undefined, -1),
        selected: delivery?.routine,
      }
    }
    return {...routineState(p,a.routine), watches:packWatchList(p), chatRoutines:chatRoutineList(p)}
  }
  if (action === 'workWatchCheckNow') return checkWorkWatchNow(p,uid(a.id),uid(a.thread))
  if (action === 'routineLeadershipReports') return routineLeadershipReports(p,uid(a.id),z.boolean().optional().parse(a.enabled))
  if (action === 'chatRoutineControl') return controlOwnerRoutine(p,uid(a.id),a.control)
  if (action === 'chatRoutineStop') {stopChatRoutine(p,uid(a.id));return true}
  if (action === 'watchStop') {stopWatch(p,uid(a.id));return true}
  if (action === 'watchCheck') {
    const task=dispatchWatch(p,Date.now(),uid(a.id))
    if (!task) throw Error('This watch already has a check pending, is stopped, or the Pack is paused.')
    return task
  }
  if (action === 'routineSave') return saveRoutine(p,a.settings)
  if (action === 'packDens' || action === 'denCreate' || action === 'denRoutineCreate') {
    if (p===workshop || p.id===commandCenterPack) throw Error('Choose a project Pack.')
    if (action==='packDens') return a.den===undefined ? packDens(p) : addressDen(p,str(a.den,60))
    if (action==='denCreate') return p.tx(()=>createDen(p,uid(a.alpha),uid(a.request),a.plan))
    return createDenRoutines(p,addressDen(p,str(a.den,60)),a.routine)
  }
  if (action === 'routineCreate') return createOwnerRoutine(p,a.routine)
  if (action === 'workshopModelEvaluationRoutineCreate') return createOwnerRoutine(p,a.routine,Date.now(),true)
  if (action === 'routinePause') return pauseRoutine(p,z.boolean().parse(a.paused),Date.now(),a.routine)
  if (action === 'routineRun') return dispatchRoutine(p,Date.now(),uid(a.request),a.routine)
  if (action === 'githubLinkStates') return githubLinkStates(p,a.urls)
  if (action === 'deck') return deckState(p)
  if (action === 'deckClear') return clearDeckItem(p,uid(a.root),a.note === undefined ? 'Cleared from the deck.' : str(a.note,500))
  if (action === 'deckRestore') return restoreDeckItem(p,uid(a.root))
  if (action === 'deckResume') return resumeDeckItem(p,uid(a.root))
  if (action === 'agentInterviewState') return interviewState(p, uid(a.member))
  if (action === 'agentInterviewTurn') return interviewTurn(p, uid(a.member), a, broker)
  if (action === 'agentInterviewApply') return applyInterview(p, uid(a.member), a.revision, a.draft)
  if ((therapyCommands as readonly string[]).includes(action)) return therapyCommand(p, action, a, broker)
  if (action === 'agentDesign') return designAgent(p,a)
  if (action === 'resetTeam') {
    const members=resetRecommendation(p,uid(a.revision),z.boolean().parse(a.archive))
    for(const member of members) engine.releaseMember(p,member)
    teamAudits.sync(p)
    return teamReview(p)
  }
  if (action === 'packDashboard') {
    const view = await packDashboard(p, engine)
    if (view.sentryPrReviews) {
      const remote = await remotes.get(p, true)
      if (remote?.repository?.toLowerCase() !== view.sentryPrReviews.repository) view.sentryPrReviews = null
    }
    return p===workshop || p.id===commandCenterPack ? {...view,capacityHiring:null,leadership:null} : view
  }
  if (action === 'importSentryPrReviewReceipt') {
    const remote = await remotes.get(p, true)
    if (!remote?.repository) throw Error('Select a Pack with a configured GitHub repository.')
    return acceptSentryPrReviewReceipt(p, a.receipt, remote.repository)
  }
  if (action === 'teamReview') return teamReview(p)
  if (action === 'enterTeam') return teamAudits.enter(p)
  if (action === 'answerTeam') return teamAudits.answer(p, a.revision, a.brief)
  if (action === 'refreshTeamConnections') return teamAudits.connections(p,a.revision)
  if (action === 'retryTeam') return teamAudits.retry(p, a.revision)
  if (action === 'refreshTeam') {
    teamAudits.sync(p, true)
    return teamReview(p)
  }
  if (action === 'startFirstAssignment') return startFirstAssignment(p, a.member, a.revision)
  if (action === 'addRecommendedTeam')
    return addRecommendedTeam(p, a.revision, a.picks, a.binding, z.boolean().default(false).parse(a.startAssignments))
  if (action === 'packIcon') {
    const icon = z.string().regex(/^Gi[A-Za-z0-9]{1,100}$/).parse(a.icon)
    if (!existsSync(new URL('../dist/game-icons/'+gameIconFile(icon),import.meta.url))) throw Error('Choose an icon from the Game Icons collection.')
    p.run('update pack set icon=?',icon)
    return true
  }
  if (action === 'issueRemote') return remotes.get(p, a.fresh === true)
  if (action === 'repositoryIssueAction') return repositoryIssueAction(p,a)
  if (action === 'repositoryIssueOptions') return repositoryIssueOptions(p,a)
  if (action === 'repositoryIssueDetail') return repositoryIssueDetail(p,a)
  if (action === 'repositoryIssues') return repositoryIssues(p,a)
  if (action === 'reviewReadyAdopt') return adoptReviewReadyWatch(p,z.string().url().max(350).parse(a.target),AbortSignal.timeout(20000))
  if (action === 'reviewReadySettings' || action === 'reviewReadySave') {
    const policy = action === 'reviewReadySave'
      ? await setReviewReadyPolicy(p, z.object({repository:z.string(),preChecks:z.array(z.string()),postChecks:z.array(z.string()),advisoryChecks:z.array(z.string()).optional()}).nullable().parse(a.policy), AbortSignal.timeout(10000))
      : reviewReadyPolicy(p)
    return policy ? {repository:policy.repository,preChecks:policy.preChecks,postChecks:policy.postChecks,advisoryChecks:policy.advisoryChecks ?? []} : null
  }
  if (action === 'packProjectOverview') {
    const dir = storedWorkspace(p).homebase
    if (!dir) return { remotes: [], facts: [] }
    if ((await approvedRoot(p, dir).catch(() => null)) !== dir)
      throw Error('Check the saved homebase path and choose an accessible project directory.')
    const [remotes, facts] = await Promise.all([
      checkoutRemotes(dir, AbortSignal.timeout(10000)),
      discoverProjectFacts(dir, dir, homebase => broker('projectEnvironment', {homebase})),
    ])
    if (storedWorkspace(p).homebase !== dir) throw Error('Homebase changed. Refresh project details.')
    return { remotes, facts }
  }
  if (action === 'packThemeSet') {
    if (p === workshop || p.id === commandCenterPack) throw Error('Choose a project Pack.')
    if (!validPackColor(a.colorTheme)) throw Error('Choose a Pack color from the available palette.')
    p.run('update pack set colorTheme=?', a.colorTheme)
    return a.colorTheme
  }
  if (action === 'packCapacityHiringSet') {
    if (p===workshop || p.id===commandCenterPack) throw Error('Choose a project Pack.')
    return setCapacityHiringPolicy(p,uid(a.member),z.boolean().parse(a.enabled))
  }
  if (action === 'packAlphaSet') {
    if (p===workshop || p.id===commandCenterPack) throw Error('Choose an Alpha from a project Pack.')
    return setPackAlpha(p,uid(a.member))
  }
  if (action === 'packSecondSet') {
    if (p===workshop || p.id===commandCenterPack) throw Error('Choose a Chief of Staff from a project Pack.')
    return setPackSecond(p,a.member===null ? null : uid(a.member))
  }
  if (action === 'editPack') {
    if (a.edits !== undefined) {
      const result = patchPackWorkspace(p, a.edits, homebase => {
        if (p === workshop && sourceCheckout(storedWorkspace(p).homebase) && !sourceCheckout(homebase)) throw Error('Choose the Wolfpack source checkout for Workshop.')
      })
      if (!result.conflicts.length) {
        await syncHomebase(p)
        teamAudits.sync(p)
      }
      return result
    }
    const { settings } = workspaceForPack(p, a.workspace)
    if(p===workshop && sourceCheckout(storedWorkspace(p).homebase) && !sourceCheckout(settings.homebase)) throw Error('Choose the Wolfpack source checkout for Workshop.')
    saveWorkspace(p, str(a.name, 80), settings)
    await syncHomebase(p)
    teamAudits.sync(p)
    return true
  }
  if (action === 'agentInstructionOptions') return discoverInstructions(p)
  if (action === 'previewAgentInstruction') {
    const choice = discoverInstructions(p).find((item) => item.path === a.path)
    if (!choice)
      throw Error(
        'This instruction file is no longer available. Refresh the list.',
      )
    return markdown(choice.path).text.slice(0, 1600)
  }
  if (action === 'councilSetArchived')
    return setCouncilArchived(p,uid(a.thread),z.boolean().parse(a.archived))
  if (action === 'councilSettingsSave')
    return saveCouncilSettings(p,uid(a.thread),a.name,a.settings,a.baseline)
  if (action === 'councilIssuePost') return queueCouncilIssuePost(p,uid(a.session))
  if (action === 'councilIssueRun') {
    const thread = uid(a.thread)
    assertCouncilActive(p,thread)
    const objective = str(a.objective)
    const output = await resolveCouncilIssue(p,a.output)
    if (output.mode==='post') councilIssueOutputEnabled(p)
    const issue = await readCouncilIssue(output)
    const used = p.rows('select 1 from council_sessions where council=? limit 1',thread).length>0
    const sitting = used ? openSession(p,thread,'Issue #'+output.number) : thread
    return {thread:sitting,session:startAssessment(p,sitting,objective,output,issue)}
  }
  if (action === 'councilAssess') {
    await attachCouncilIssues(p, uid(a.thread), String(a.objective ?? ''), { required: true })
    return startAssessment(p, uid(a.thread), a.objective)
  }
  if (action === 'councilReport') return requestReport(p, uid(a.thread))
  if (action === 'councilSession') return openSession(p, uid(a.thread), a.title)
  if (action === 'groupSetArchived') return setGroupArchived(p,uid(a.thread),z.boolean().parse(a.archived))
  if (action === 'groupFormat') return setGroupFormat(p,uid(a.thread),String(a.format))
  if (action === 'groupAppearance') return setGroupAppearance(p,uid(a.thread),a)
  if (action === 'groupGuestInvite') return inviteGroupGuest(p,uid(a.thread),a)
  if (action === 'groupGuestEnd') return endGroupGuest(p,uid(a.guest))
  if (action === 'groupGuestCall') return guestCall(p,uid(a.guest),a.identity,a.body)
  if (action === 'groupGuestPeer') return guestPeerMessage(p,a.message)
  if (action === 'councilHearing') return openHearing(p, join(dirname(base), 'mcp'), uid(a.thread), a.name === undefined ? undefined : String(a.name))
  if (action === 'councilHearingEnd') return endHearing(p, uid(a.thread))
  if (action === 'councilWatchCreate') return createCouncilWatch(p, { thread: a.thread, ...(a.days === undefined ? {} : { days: a.days }) })
  if (action === 'councilWatchList') return listCouncilWatches(p, uid(a.thread))
  if (action === 'councilWatchRevoke') return revokeCouncilWatch(p, String(a.id))
  if (action === 'councilIssue') {
    const attached = await attachCouncilIssues(p, uid(a.thread), String(a.issue ?? ''), { required: true })
    if (!attached.length) throw Error('Paste a GitHub issue link, owner/repo#123, or #123 for this project’s repository.')
    return attached
  }
  if (action === 'councilReportText')
    return p.one('select markdown from council_reports where id=?', uid(a.id)).markdown
  if (action === 'councilSeat') return loadSeat(p, { markdown: a.markdown, council: a.thread })
  if (action === 'council')
    return createCouncil(p, { name: a.name, chair: a.chair, members: a.members })
  if (action === 'attachmentSendStatus') {
    if (!attachmentSession) throw Error('A signed-in session is required to check this attachment.')
    const thread = uid(a.thread), key = uid(a.key)
    p.one('select id from active_threads where id=?', thread)
    return attachmentSendReceipt(p, key, thread, attachmentSession) ?? { status: 'unconfirmed' }
  }
  if (action === 'attachFiles') {
    if (attachmentSession && a.composerSendReceipt === true && a.send === true && !isCouncil(p, a.thread)) {
      const thread = uid(a.thread), key = uid(a.key)
      p.one('select id from active_threads where id=?', thread)
      const prior = attachmentSendReceipt(p, key, thread, attachmentSession)
      if (prior?.status === 'rejected') return { composerSend: 'rejected-before-acceptance', message: prior.message }
      if (prior?.status === 'accepted') throw Error('This attachment was already sent. Check its receipt.')
      // A key occupied by a different session, conversation, or legacy upload
      // is not evidence that this attempt succeeded or failed.
      if (p.rows('select 1 from commands where id=?', 'attachment-send:' + key).length ||
          p.rows('select 1 from events where id=?', key).length)
        throw Error('This attachment key cannot be retried. Check the conversation.')
      try {
        const selected = messageAppSelection(p, thread, a.appSelection)
        return attachFiles(p, a, task => {
          if (chiefChat(p)?.thread === thread) p.run('insert or ignore into chief_requests values(?)', task)
          if (selected) saveMessageSelection(p, thread, task, selected)
          recordAttachmentSend(p, key, thread, attachmentSession, { status: 'accepted', key })
        })
      } catch (error) {
        const message = commandError(error)
        // A failed retry cannot settle an earlier request still in transit.
        if (a.attachmentRetry !== true)
          recordAttachmentSend(p, key, thread, attachmentSession, { status: 'rejected', message })
        return { composerSend: 'rejected-before-acceptance', message }
      }
    }
    const selected=messageAppSelection(p,a.thread,a.appSelection)
    const event=await attachCouncilFiles(p,a,attachFiles)
    const task=p.one('select task from events where id=?',event).task
    if(task && chiefChat(p)?.thread===a.thread) p.run('insert or ignore into chief_requests values(?)',task)
    if(task&&selected)saveMessageSelection(p,a.thread,task,selected)
    return event
  }
  if (action === 'sendStoredAttachment') return sendStoredAttachment(p, a)
  if (action === 'readAttachment') return readAttachment(p, a)
  const reusableProfiles = `select (select name from pack) as packName,k.profile,a.name,a.role,a.avatar,a.color,a.pattern,a.glasses,a.portrait_index,x.specialties,x.ownership,x.description,x.dayToDay
    from kit_profiles k join active_agents a on a.id=k.member left join teammate_profiles x on x.member=a.id`
  if (action === 'toolkitProfiles') {
    const existing = new Set(
      p.rows('select profile from kit_profiles').map((x) => x.profile),
    )
    const choices = new Map()
    for (const other of packs)
      if (other !== p)
        for (const row of other.rows(
          reusableProfiles,
        )) {
          if (!existing.has(row.profile)) choices.set(row.profile, row)
        }
    return [...choices.values()]
  }
  if (action === 'toolkitReuse') {
    const profile = uid(a.profile)
    for (const other of packs)
      if (other !== p) {
        const source = other.rows(
          reusableProfiles + ' where k.profile=?',
          profile,
        )[0]
        if (source)
          return p.tx(() => {
            if (
              p.rows('select 1 from kit_profiles where profile=?', profile)
                .length
            )
              throw Error('This profile already belongs to this Pack.')
            const memberDraft = { ...source, ...a.overrides }
            const thread = p.agent(
              str(memberDraft.name, 60),
              str(memberDraft.role, 4000),
              str(memberDraft.avatar, 8),
              bindingSchema.parse(a.binding),
            )
            const member = p.one('select owner from threads where id=?', thread).owner
            saveTeammateProfile(p, member, memberDraft.specialties, memberDraft.ownership, memberDraft)
            saveInitialToolAccess(p, member, a.excludedTools, a.desktopVerification)
            p.run(
              'update kit_profiles set profile=? where member=(select owner from threads where id=?)',
              profile,
              thread,
            )
            if (a.instructionFiles?.length)
              selectInstructions(
                p,
                p.one('select owner from threads where id=?', thread).owner,
                a.instructionFiles,
              )
            return thread
          })
      }
    throw Error('Agent profile unavailable.')
  }
  if (action.startsWith('toolkit')) return toolkitCommand(p, action, a)
  if (action === 'agentArchiveImpact' || action === 'removeMember') {
    if (p===workshop && a.id===workshopIdentity(p)?.dexter) throw Error('Dexter maintains this Workshop. Edit the agent profile to adjust its configuration.')
    const id = uid(a.id)
    if (action === 'agentArchiveImpact') return p.memberArchiveImpact(id)
    const expected = a.expected === undefined ? undefined : z.string().regex(/^[a-f0-9]{64}$/).parse(a.expected)
    if (expected !== undefined) {
      if (p.rows('select 1 from removed_members where member=?', id).length) return { status: 'archived' }
      const impact = p.memberArchiveImpact(id)
      if (impact.token !== expected) return { status: 'changed', impact }
    }
    for (const turn of engine.removeMember(p, id)) conversation.stop({ pack: p, id: turn })
    return expected === undefined ? undefined : { status: 'archived' }
  }
  if (action === 'restoreMember') {
    const result = p.tx(() => {
      const id = uid(a.id)
      const { name } = p.one('select name from agents where id=?', id)
      const expected = a.expectedRemovedAt === undefined ? undefined : z.number().int().nonnegative().parse(a.expectedRemovedAt)
      const saved = p.rows('select removed_at from removed_members where member=?', id)[0]
      if (expected !== undefined) {
        if (!saved) return { status: 'restored', replies: [] as string[] }
        if (saved.removed_at !== expected) return { status: 'changed', replies: [] as string[] }
      }
      p.checkAgentName(name, id)
      const replies = saved ? p.stopMemberReplies(id) : []
      p.run('delete from removed_members where member=?', id)
      return { status: 'restored', replies }
    })
    for (const turn of result.replies) conversation.stop({ pack: p, id: turn })
    return a.expectedRemovedAt === undefined ? undefined : { status: result.status }
  }
  if (a.thread !== undefined)
    p.one('select id from active_threads where id=?', uid(a.thread))
  if (action === 'modelOptions') {
    const provider = bindingSchema.shape.provider.parse(a.provider)
    if (provider === 'antigravity') {
      try { return { models: await antigravityModels() } }
      catch (e) {
        const message = e instanceof Error ? e.message : ''
        return { models: [], issue: /^(Install Antigravity|Antigravity is available)/.test(message)
          ? message : 'Couldn’t load the Antigravity model catalog. Check the CLI and sign-in on the Wolfpack host, then refresh.' }
      }
    }
    if (provider === 'claude-code') {
      try { return { models: await claudeCodeModels() } }
      catch (e) {
        const message = e instanceof Error ? e.message : ''
        return { models: [], issue: /^(Install Claude Code|Sign in to Claude Code|Update Claude Code|Claude Code is available)/.test(message)
          ? message : 'Couldn’t check Claude Code on the Wolfpack host. Try refreshing.' }
      }
    }
    if (provider === 'codex-account') {
      try {
        return { models: await accountModels() }
      } catch (e) {
        return {
          models: [],
          issue:
            e instanceof Error &&
            (canRetryAccountError(e.message) || /^(Install Codex|Codex account chat|This Mac’s managed)/.test(e.message))
              ? e.message
              : accountReadUnavailable,
        }
      }
    }
    if (
      provider === 'codex-local' &&
      !(discovery ??= assistantPaths()).some(
        (x) => x.name === 'codex' && x.tier === 'Explicit native checkpoint',
      )
    )
      return {
        models: [],
        issue: `This Mac needs the supported Codex ${guardedCodexVersion} app-server.`,
      }
    if (provider === 'ollama' || provider === 'codex-local') {
      try {
        return { models: await localChatModels() }
      } catch {
        return {
          models: [],
          issue:
            'Couldn’t reach the Ollama model library. Start Ollama, then refresh.',
        }
      }
    }
    const library = await catalog()
    const models = (provider === 'vercel-token-pass'
      ? tokenPassModels.flatMap(id => {
        const model = library.getModel(catalogProvider(provider), catalogModel(provider, id))
        return model ? [{...model,id}] : []
      })
      : library.getModels(provider))
      .filter((m) => bindingSchema.shape.model.safeParse(m.id).success)
    return {
      models: models.map((m) => ({
        id: m.id,
        name: m.name,
        efforts: supportedEfforts(m),
        detail: m.contextWindow
          ? Intl.NumberFormat('en', {
              notation: 'compact',
              maximumFractionDigits: 1,
            }).format(m.contextWindow) + ' context'
          : '',
      })),
    }
  }
  if (action === 'workHandoff') {
    const question = p.one(`select e.task from events e join active_threads h on h.id=e.thread
      where e.id=? and e.thread=? and json_extract(e.body,'$.workBrief')=1`,uid(a.id),uid(a.thread))
    const brief = workBrief(p,question.task)
    if (!brief) throw Error('This handoff is no longer available.')
    return publicBrief(brief)
  }
  if (action === 'agentWorkExamples') {
    const member = uid(a.id)
    p.one('select id from active_agents where id=?', member)
    return workExamples(p, member, [member])
  }
  if (action === 'snapshot') {
    const known = z.number().int().positive().optional().parse(a.rev)
    const history = z.enum(['window','full','list']).optional().parse(a.history)
    const windowed = history === 'window'
    const current = await refreshing.read(p, windowed ? known : undefined)
    const snapshot = windowed ? current
      : known === current.rev ? { unchanged: true, rev: current.rev }
      : history === 'list' ? listSnapshot(current as Row) : fullSnapshot(p, current.rev)
    // Drain state is process-wide and can change without a Pack revision. Do not cache it.
    return draining() ? { ...snapshot, deploymentMaintenance: true } : snapshot
  }
  if (action === 'sync') return syncChanges(p, a)
  if (action === 'history') return threadHistory(p, a)
  if (action === 'messageSearch') return messageSearch(p, a)
  if (action === 'taskHistory') return taskHistory(p)
  if (action === 'personalChat') return terminalChat(p, uid(a.thread), a.operation, (name: string, args: Record<string, unknown>): Promise<unknown> => command(name, args), 'operator')
  if (action === 'conversationState') {
    const thread=uid(a.thread)
    return {tasks:conversationTasks(p,thread),events:conversationTaskEvents(p,thread,z.number().int().nonnegative().optional().parse(a.after) ?? 0,a.id===undefined ? undefined : uid(a.id))}
  }
  if (action === 'importDesigns' || action === 'createDesignReview')
    return importDesigns(p, a, action === 'createDesignReview')
  if (action === 'readMemory')
    return (a.working === true ? readWorking : readMemory)(
      p,
      uid(a.id),
      a.version,
    )
  if (action === 'saveMemory')
    return p.tx(() =>
      (a.working === true ? editWorking : saveMemory)(
        p,
        uid(a.id),
        a.base,
        a.text,
      ),
    )
  if (action === 'shareMemory')
    return shareMemory(
      p,
      uid(a.id),
      a.version,
      a.name,
      a.key,
      a.working === true,
    )
  if (action === 'citationDetails')
    return citationDetails(p, uid(a.id), uid(a.thread))
  if (action === 'enableLibraryCleanup') return enableCleanup(p)
  if (action === 'libraryGarden') return libraryGarden(p,a.review ? uid(a.review) : undefined)
  if (action === 'libraryGardenStatus') return gardenStatus(p,storedWorkspace(p).homebase,a.review ? uid(a.review) : '')
  if (action === 'tendLibrary') return tendLibrary(p,a)
  if (action === 'codeGardenRound')
    return codeGardenRound(p, new Date(), a.request === undefined ? undefined : { id: uid(a.request), home: str(a.home,4096) })
  if (action === 'librarySweep') return librarySweep(p).then((r) => ({ id: r.id }))
  if (action === 'codeGardenPreview') return codeGardenPreview(p)
  if (action === 'runbookCleanupRound') return runbookCleanupRound(p)
  if (action === 'runbookCatalog') {
    const home = storedWorkspace(p).homebase
    if (!home) return { home: '', runbooks: [], skipped: [], runs: {} }
    return { ...(await scanGarden('runbooks', home)), runs: lastRunStates(p, home) }
  }
  if (action === 'saveRunbookSchema') return saveRunbookSchema(p, str(a.path,4096), str(a.revision,64), z.object({ title: z.string().max(110).optional(), summary: z.string().max(300).optional(), status: z.enum(['active','retired']).optional(), owner: z.string().max(80).optional(), inputs: z.array(runbookInput).max(30) }).parse(a.meta))
  if (action === 'reindexGarden') {
    const expected=str(a.home,4096)
    if (storedWorkspace(p).homebase!==expected) throw Error('The homebase changed. Reopen the garden.')
    const source=p.rows("select id from kit_sources where kind='disk' and owner is null and location=?",expected)[0]?.id ??
      await toolkitCommand(p,'toolkitHomebase',{expected})
    if (storedWorkspace(p).homebase!==expected) throw Error('The homebase changed. Reopen the garden.')
    return queueToolkitIndex(p,source)
  }
  if (action === 'librarianDesk') return librarianDesk(p)
  if (action === 'librarianQuestions') return librarianQuestions(p)
  if (action === 'librarianHistory') return librarianHistory(p)
  if (action === 'librarianAsk') return librarianAsk(p,a)
  if (action === 'projectLibrary') return a.visit ? visitLibrary(p,uid(a.visit)) : projectLibrary(p)
  if (action === 'runbookPlan') return runbookPlan(p,str(a.path,4096))
  if (action === 'libraryRuns') return libraryRuns(p,str(a.path,4096))
  if (action === 'startRunbook') return startRunbook(p,str(a.path,4096),str(a.revision,64),uid(a.member),uid(a.request),a.inputs)
  if (action === 'summarizeDocuments') return summarizeDocuments(p,z.array(z.string().max(4096)).min(1).max(maxCardBatch).parse(a.paths))
  if (action === 'libraryDocument') return libraryDocument(p,z.string().max(4096).parse(a.path))
  if (action === 'libraryImage') return libraryImage(p,z.string().max(4096).parse(a.path))
  if (action === 'projectDocs') return projectDocs(storedWorkspace(p).homebase, z.string().max(4096).parse(a.path))
  if (action === 'knowledgeGuideSource') return guideSource(p,a)
  if (action === 'knowledgeList')
    return { ...p.knowledge.list(), searchIndex: p.semantic.status(), guide: packGuide(p) }
  if (action === 'embeddingModels') return p.semantic.models()
  if (action === 'configureSearch') {
    p.run("update kit_preferences set search_mode='manual'")
    await p.semantic.configure(
      a.model === null ? null : str(a.model, 120),
      a.rebuild === true,
    )
    p.run('update kit_settings set revision=revision+1')
    for (const src of p.rows('select id from kit_sources'))
      queueToolkitIndex(p, src.id)
    return p.semantic.status()
  }
  if (action === 'documentReview')
    return documentReview(p, uid(a.id), uid(a.thread))
  if (action === 'decideDocument') return decideDocument(p, a)
  if (action === 'knowledgeConflict') return p.knowledge.review(a.id)
  if (action === 'knowledgeDetail')
    return p.knowledge.detail(uid(a.id), a.revision)
  if (action === 'knowledgeSearch') return p.semantic.search(a.query, 100)
  if (action === 'knowledgeSave') return p.knowledge.save(a)
  if (action === 'knowledgeDismiss') return p.knowledge.dismiss(a.id)
  if (action === 'notes') return p.notes()
  if (action === 'messageText')
    return p.one(
      "select json_extract(e.body,'$.text') text from events e join active_threads h on h.id=e.thread where e.thread=? and e.id=? and e.kind='text' and not exists(select 1 from hidden_messages m where m.event=e.id)",
      uid(a.thread),
      uid(a.id),
    ).text
  if (action === 'artifact' || action === 'choiceArtifact') {
    const id = uid(a.id), version = str(a.version, 64)
    if (action === 'choiceArtifact' && !p.rows(`
      select 1 from cards c join tasks t on t.id=c.task join active_threads h on h.id=t.thread
      join events e on e.task=t.id and e.thread=t.thread and e.kind='card' and json_extract(e.body,'$.id')=c.id
      join json_each(c.scope,'$.options') as option
      where c.id=? and c.version=? and c.kind='choice' and e.id=? and t.thread=?
        and not exists(select 1 from hidden_messages m where m.event=e.id)
        and json_extract(option.value,'$.id')=? and json_extract(option.value,'$.version')=?`,
      uid(a.card), z.number().int().positive().parse(a.cardVersion), uid(a.event), uid(a.thread), id, version).length)
      throw Error('This image is unavailable in the design decision.')
    const row = p.one(
      'select bytes from artifacts where id=? and version=?',
      id,
      version,
    )
    if (digest(Buffer.from(row.bytes)) !== a.version)
      throw Error('Artifact version changed')
    return 'data:image/png;base64,' + Buffer.from(row.bytes).toString('base64')
  }
  if (action === 'credentialCheckGrant') {
    return p.one(
      "select ref,member,scope from grants where member in (select id from active_agents) and ref=? and enabled=1 and scope in ('openai','anthropic','openrouter','vercel-token-pass')",
      uid(a.id),
    )
  }
  if (action === 'secretMetadata' || action === 'secretStored') {
    const c = p.one(
      "select c.*,t.owner,t.thread,r.cancelled from cards c join tasks t on t.id=c.task join roots r on r.id=t.root where c.id=? and c.kind='secret' and t.thread in (select id from active_threads)",
      uid(a.id),
    )
    const scope = JSON.parse(c.scope)
    if (c.cancelled || scope.expires < Date.now() || c.state !== 'pending')
      throw Error('Credential request is closed or expired')
    const ref = c.id
    if (action === 'secretMetadata')
      return { pack: p.id, ref, member: c.owner, scope: scope.operation }
    p.tx(() => {
      p.run(
        "update cards set state='submitted',answer=? where id=?",
        JSON.stringify({ ref }),
        ref,
      )
      p.run('insert into grants values(?,?,?,0)', ref, c.owner, scope.operation)
      if (isXAccountSecret(scope.operation)) {
        p.run("update tasks set state='completed' where id=?", c.task)
        return
      }

      const id = uuid()
      p.run(
        "insert into operations values(?,?,?,?, 'pending')",
        id,
        c.task,
        'grant.use',
        JSON.stringify({
          ref,
          scope: scope.operation,
          member: c.owner,
          machine: 'local',
          pack: p.id,
          destination:
            scope.operation === 'connector.verify'
              ? 'local challenge verifier'
              : scope.operation,
          authority:
            scope.operation === 'connector.verify'
              ? 'one verification'
              : scope.operation === 'toolkit.context7' ? 'Retrieve public library documentation until revoked' : scope.operation === 'toolkit.sentry'
                ? 'Read project issue metadata for permitted Pack agents until revoked'
              : scope.operation === 'toolkit.railway' ? 'Read deployment metadata for the selected Railway project and environment until revoked'
                : 'model requests until revoked',
        }),
      )
      p.event(c.thread, c.task, c.owner, 'approval', { id })
      p.run("update tasks set state='waiting_for_approval' where id=?", c.task)
    })
    return { ref, status: 'saved' }
  }
  if (action === 'codexCheckpoint') {
    const ch = p.one('select * from threads where id=?', uid(a.thread))
    const cli = (discovery ??= assistantPaths()).find((x) => x.name === 'codex')
    if (cli?.tier !== 'Explicit native checkpoint' || !cli.path)
      throw Error('The tested Codex app-server is unavailable')
    const dir = join(p.dir, 'codex', ch.id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const workspace = captureAgentWorkspace(p, ch.owner)
    const cwd = workspace.manifest.homebase ?? dir
    const server = codexServer(
      cli.path,
      dir,
      cwd,
      workspaceFlags(workspace.manifest.homebase ?? undefined),
    )
    try {
      await server.init()
      const prev = p.rows(
        "select native, manifest from segments where thread=? and binding='codex-checkpoint' order by rowid desc limit 1",
        ch.id,
      )[0]
      const recorded = prev && JSON.parse(prev.manifest).workspace
      const sameWorkspace = recorded
        ? JSON.stringify(recorded) === JSON.stringify(workspace.manifest)
        : !workspace.manifest.homebase &&
          workspace.manifest.instructionMode === 'none' &&
          !workspace.files.length
      const prior = sameWorkspace ? prev?.native : undefined
      const opts = { cwd, approvalPolicy: 'never', sandbox: 'read-only' }
      const r = await server.rpc(
        prior ? 'thread/resume' : 'thread/start',
        prior ? { ...opts, threadId: prior } : opts,
      )
      await server.rpc('thread/inject_items', {
        threadId: r.thread.id,
        items: [
          {
            type: 'message',
            role: 'user',
            content: [
              {
                type: 'input_text',
                text:
                  'Wolfpack owner requested a session checkpoint.' +
                  (!prior
                    ? workspace.context +
                      workspace.files
                        .filter(
                          (f) =>
                            !includesInstruction(r.instructionSources, f.file),
                        )
                        .map((f) => linkedContext(f.text))
                        .join('')
                    : ''),
              },
            ],
          },
        ],
      })
      p.tx(() => {
        p.run(
          "insert into segments values(?,?,NULL,'codex-checkpoint',?,NULL,NULL,?)",
          uuid(),
          ch.id,
          r.thread.id,
          JSON.stringify({ workspace: workspace.manifest }),
        )
        p.event(ch.id, null, 'system', 'native', {
          text: 'Codex checkpoint · ' + r.thread.id,
        })
      })
      return r.thread.id
    } finally {
      await server.close()
    }
  }
  if (action === 'approve') {
    const op = p.one(
      'select o.*,t.thread,t.owner,r.cancelled from operations o join tasks t on t.id=o.task join roots r on r.id=t.root where o.id=?',
      uid(a.id),
    )
    if (op.kind === 'team.assignment') {
      const decision = z.enum(['once', 'always', 'deny', 'forget']).parse(a.decision)
      return decideAssignmentApproval(p, op, decision, (task, run, member) => {
        const { id, name } = p.one('select id,name from active_agents where id=?', member)
        return agentPrincipal(p, task, run, [{ id, name }])
      }, principal => access(p, principal, 'team.consult'), (child, tier) => setTaskTier(p, child, tier))
    }
    if(op.kind==='coding.edit')throw Error('Open the proposed patch in the conversation to review this exact change.')
    if (op.kind === 'note.edit')
      throw Error('Use the versioned document review to decide this change.')
    if (op.state !== 'pending' || op.cancelled) throw Error('Approval closed')
    const args = JSON.parse(op.args)
    if (a.allow !== true) {
      p.tx(() => {
        p.run("update operations set state='denied' where id=?", op.id)
        p.run("update tasks set state='blocked' where id=?", op.task)
      })
      return
    }
    p.run("update operations set state='executing' where id=?", op.id)
    try {
      if (op.kind === 'note.create') p.writeNote(op)
      else if (op.kind === 'grant.use') {
        p.one(
          'select ref from grants where ref=? and scope=? and member=?',
          args.ref,
          args.scope,
          op.owner,
        )
        if (args.scope === 'connector.verify')
          await broker('verify', {
            pack: p.id,
            member: op.owner,
            ref: args.ref,
          })
        else p.run('update grants set enabled=1 where ref=?', args.ref)
      } else throw Error('Unsupported operation')
      p.tx(() => {
        p.run("update operations set state='completed' where id=?", op.id)
        p.event(op.thread, op.task, 'system', 'outcome', {
          text: 'Approved operation completed',
          operation: op.id,
        })
        p.run(
          "update tasks set state='completed' where id=? and state='waiting_for_approval'",
          op.task,
        )
      })
    } catch (e) {
      p.run("update operations set state='unknown' where id=?", op.id)
      throw e
    }
    return
  }
  if (action === 'bind') {
    const b = bindingSchema.parse(a.binding),
      ch = p.one('select * from threads where id=?', uid(a.thread))
    await checkWorkEffort(b)
    if (
      b.provider === 'codex-local' &&
      (discovery ??= assistantPaths()).find((x) => x.name === 'codex')?.tier !==
        'Explicit native checkpoint'
    )
      throw Error('Incompatible Codex version')
    const local = ['ollama', 'codex-local', 'codex-account', 'claude-code', 'antigravity'].includes(
      b.provider,
    )
    const ref = local
      ? ''
      : p.rows(
          'select ref from grants where member=? and scope=? and enabled=1 order by rowid desc limit 1',
          ch.owner,
          b.provider,
        )[0]?.ref
    if (!local && !ref)
      throw Error('Save and authorize this provider credential first')
    if (!local) {
      if (!(await catalog()).getModel(catalogProvider(b.provider), catalogModel(b.provider, b.model)))
        throw Error('Model ID unavailable in the pinned Pi catalog')
    }
    if (b.provider === 'codex-account') {
      if (!(await accountModels()).some((model) => model.id === b.model))
        throw Error('This model is unavailable for your Codex account.')
    } else if (b.provider === 'claude-code') {
      await checkClaudeCodeModel(b.model)
    } else if (b.provider === 'antigravity') {
      await checkAntigravityModel(b.model)
    } else
      await broker('checkBinding', {
        pack: p.id,
        ref,
        binding: b,
        member: ch.owner,
      })
    return p.tx(() => {
      if (
        p.one('select binding from active_threads where id=?', ch.id)
          .binding !== ch.binding
      )
        throw Error('Binding changed during validation')
      if (ref) p.one('select ref from grants where ref=? and enabled=1', ref)
      if (
        p.rows(
          "select o.id from operations o join tasks t on o.task=t.id where t.thread=? and o.state='unknown'",
          ch.id,
        ).length
      )
        throw Error('Reconcile the unknown operation before switching')
      const active =
        [...engine.active.values()].some(
          (r) => r.p === p && r.t.thread === ch.id,
        ) ||
        p.rows(
          "select o.id from operations o join tasks t on o.task=t.id where t.thread=? and o.state='executing'",
          ch.id,
        ).length
      if (active) {
        p.run(
          'insert or replace into switches values(?,?,?)',
          ch.id,
          JSON.stringify(b),
          ref,
        )
        p.event(ch.id, null, 'owner', 'outcome', {
          text: 'Binding switch queued after the current run',
        })
      } else {
        assertAccountIdle(p.dir, ch.owner)
        p.applySwitch(ch, JSON.stringify(b))
      }
    })
  }
  if (action === 'answerInput' && typeof a.answer === 'string' && isPublicIssueAnswer(a.answer)) {
    if (a.connectedOwner !== true) throw Error('Only the authenticated owner can authorize or recover an issue-scoped handoff.')
    return answerPublicIssue(p, uid(a.id), z.number().int().parse(a.version), str(a.answer, 2000))
  }
  if (action === 'message' && a.den!==undefined && a.thread!==undefined) throw Error('Choose a Den or a chat, not both.')
  if (action === 'message' && typeof a.text === 'string' && typeof a.thread === 'string') {
    await attachCouncilIssues(p, a.thread, a.text)
    if (!a.replyTo && !a.copiedQuote && !a.recipient && !a.draft && a.text.trim() && opensRound(p, a.thread, a.text))
      return startAssessment(p, a.thread, a.text)
  }
  if (action === 'agent' && a.binding?.effort) {
    const key = a.request === undefined ? undefined : 'agent:' + uid(a.request).toLowerCase()
    if (!key || !p.rows('select 1 from commands where id=?', key).length)
      await checkWorkEffort(bindingSchema.parse(a.binding))
  }
  if (action === 'agent' && a.binding?.provider === 'antigravity') {
    const key = a.request === undefined ? undefined : 'agent:' + uid(a.request).toLowerCase()
    if (!key || !p.rows('select 1 from commands where id=?', key).length)
      await checkAntigravityModel(bindingSchema.parse(a.binding).model)
  }
  return p.tx(() => markOperatorSend(p, action, a, () => {
    switch (action) {
      case 'register': {
        const path = registrationPath(a.path)
        p.run(
          'insert or replace into registrations values(?,?)',
          path,
          str(a.name, 60),
        )
        return
      }
      case 'finishWithReplies':
        return finishWithReplies(p, uid(a.id), uid(a.thread))
      case 'finishConsultation':
        return p.followUp(uid(a.id), uid(a.thread))
      case 'recoverRelay':
        return p.recoverRelay(uid(a.thread), uid(a.id), uid(a.audience))
      case 'unshareRelay': {
        const event = p.one(
          "select id,thread from events where id=? and thread=? and author='owner'",
          uid(a.id),
          uid(a.thread),
        )
        if (
          p.run('delete from teammate_preferences where source=?', event.id)
            .changes
        )
          p.event(event.thread, null, 'system', 'outcome', {
            text: 'Stopped using this instruction in teammate replies.',
          })
        if (p.run('delete from profile_facts where source=?', event.id).changes)
          p.event(event.thread, null, 'system', 'outcome', {
            text: 'Removed the profile details saved from this message.',
          })
        if (p.run('delete from owner_relays where source=?', event.id).changes)
          p.event(event.thread, null, 'system', 'outcome', {
            text: 'Stopped sharing this saved reply.',
          })
        return
      }
      case 'group': {
        const members = [
          ...new Set(z.array(z.uuid()).min(2).max(8).parse(a.members)),
        ]
        if (members.length < 2)
          throw Error('Select at least two distinct members')
        const key = a.request === undefined ? undefined : 'group:' + uid(a.request).toLowerCase()
        const roster = JSON.stringify(members)
        const title = groupTitle.parse(a.title ?? '')
        const format = a.format === undefined ? undefined : z.enum(groupFormats).parse(a.format)
        const prior = key && p.rows('select result from commands where id=?', key)[0]?.result
        if (prior) {
          const saved = p.one(`select g.members,coalesce(n.initial_title,'') title from groups g
            left join group_titles n on n.thread=g.id where g.id=? and g.id in (select id from active_threads)`, prior)
          if (saved.members !== roster || saved.title !== title)
            throw Error('This request already belongs to a different group.')
          return prior
        }
        const id = createGroupThread(p,members,title,format)
        if (key) p.run('insert into commands values(?,?)', key, id)
        return id
      }
      case 'renameGroup': {
        const thread = uid(a.thread), title = groupTitle.parse(a.title), previous = groupTitle.parse(a.previous)
        const current = p.one(`select coalesce(n.title,'') title from groups g
          left join group_titles n on n.thread=g.id
          where g.id=? and g.id in (select id from active_threads)
          and not exists(select 1 from councils c where c.id=g.id)`, thread).title
        if (current === title) return title
        if (current !== previous) throw Error('This group name changed. Reopen it and try again.')
        p.run(`insert into group_titles(thread,title) values(?,?)
          on conflict(thread) do update set title=excluded.title`, thread, title)
        return title
      }
      case 'memberInstructions': {
        const member = uid(a.member)
        p.one('select id from active_agents where id=?', member)
        selectInstructions(p, member, a.files)
        return true
      }
      case 'agent': {
        const name = str(a.name, 60), role = str(a.role, 4000), avatar = str(a.avatar, 8)
        const binding = bindingSchema.parse(a.binding)
        const key = a.request === undefined ? undefined : 'agent:' + uid(a.request).toLowerCase()
        const fingerprint = key && digest(JSON.stringify([name, role, avatar, binding,
          a.specialties, a.ownership, a.description, a.dayToDay, a.excludedTools, a.desktopVerification, a.instructionFiles]))
        const result = key && p.rows('select result from commands where id=?', key)[0]?.result
        if (result) {
          const prior = JSON.parse(result)
          if (prior.fingerprint !== fingerprint) throw Error('This request already belongs to a different agent setup.')
          p.one('select id from active_threads where id=?', prior.thread)
          return prior.thread
        }
        const thread = p.agent(name, role, avatar, binding)
        const member = p.one('select owner from threads where id=?', thread).owner
        if (a.specialties || a.ownership || a.description || a.dayToDay)
          saveTeammateProfile(p, member, a.specialties, a.ownership, a)
        saveInitialToolAccess(p, member, a.excludedTools, a.desktopVerification)
        if (a.instructionFiles?.length)
          selectInstructions(
            p,
            p.one('select owner from threads where id=?', thread).owner,
            a.instructionFiles,
          )
        if (key) p.run('insert into commands values(?,?)', key, JSON.stringify({ fingerprint, thread }))
        return thread
      }
      case 'messageVisibility':
        return p.showMessage(
          uid(a.thread),
          uid(a.id),
          z.boolean().parse(a.visible),
        )
      case 'agentGlasses':
        p.one('select id from active_agents where id=?', uid(a.id))
        return p.run(
          'update agents set glasses=? where id=?',
          z.enum(agentGlasses).parse(a.glasses),
          uid(a.id),
        )
      case 'agentPattern':
        p.one('select id from active_agents where id=?', uid(a.id))
        return p.run(
          'update agents set pattern=? where id=?',
          z.enum(agentPatterns).parse(a.pattern),
          uid(a.id),
        )
      case 'agentOrder': {
        const order = z.array(z.uuid()).max(512).parse(a.order)
        const active = new Set(p.rows('select id from active_agents').map(row => row.id))
        if (new Set(order).size !== active.size || order.length !== active.size || order.some(id => !active.has(id)))
          throw Error('The Pack roster changed. Refresh it and reorder again.')
        p.run("insert into owner_inputs(key,value) values('sidebar-agent-order',?) on conflict(key) do update set value=excluded.value",JSON.stringify(order))
        return true
      }
      case 'agentColor':
        p.one('select id from active_agents where id=?', uid(a.id))
        return p.run(
          'update agents set color=? where id=?',
          z.enum(agentColors).parse(a.color),
          uid(a.id),
        )
      case 'agentProfileEdit':
        return patchAgentProfile(p, uid(a.id), a.changes)
      case 'profile': {
        const current = p.one(
          'select * from active_agents where id=?',
          uid(a.id),
        )
        const name = str(a.name, 60)
        if (a.memory !== undefined && a.memory !== current.memory)
          saveMemory(p, current.id, a.memoryBase, a.memory)
        if (current.name !== name) p.checkAgentName(name, current.id)
        if (['specialties','ownership','description','dayToDay'].some(field => a[field] !== undefined))
          saveTeammateProfile(p, current.id, a.specialties, a.ownership, a)
        return p.run(
          'update agents set name=?,role=?,avatar=? where id=? and id in (select id from active_agents)',
          name,
          str(a.role, 4000),
          a.avatar === current.avatar &&
            current.avatar === current.name[0]?.toUpperCase()
            ? name[0].toUpperCase()
            : str(a.avatar, 8),
          uid(a.id),
        )
      }
      case 'slackDMAnswer': {
        const answered = answerSlackQuestion(p,uid(a.thread),slackWorkspace.parse(a.team),
          z.array(z.uuid()).max(64).parse(a.origins),uid(a.key),
          z.string().regex(/^[a-f0-9]{8}-[1-9]\d{0,8}$/).optional().parse(a.reference),str(a.answer,2000),
          z.array(z.uuid()).max(64).parse(a.deliveredQuestions ?? []))
        if (answered === true) queueMicrotask(() => conversation.tick())
        return answered
      }
      case 'message':
      case 'slackDMMessage': {
        const slack = action === 'slackDMMessage'
        if (a.den!==undefined && (slack || a.thread!==undefined || p===workshop || p.id===commandCenterPack))
          throw Error('Choose a Den or a chat, not both.')
        const den = a.den===undefined ? undefined : addressDen(p,str(a.den,60))
        const home = den?.thread ?? uid(a.thread)
        if (p.id===commandCenterPack && chiefChat(p)?.thread===home)
          throw Error('Send the request from Chief’s chat in Command Center.')
        const thread = slack ? slackConversation(p, slackWorkspace.parse(a.team), home) : home
        if (!slack) p.one('select id from app_threads where id=?', thread)
        const key = uid(a.key)
        const text=str(a.text)
        bindDenMessage(p,key,thread,text,den?.id)
        const approval = denApproval.exec(text)
        if (approval) {
          if (slack || p===workshop || p.id===commandCenterPack || a.connectedOwner!==true || a.den!==undefined ||
              a.draft || a.recipient || a.groupRecipient || a.appSelection || a.replyTo || a.copiedQuote || a.incomingShare || a.linkedMessage)
            throw Error('Approve this proposal directly in the Alpha’s personal owner chat.')
          return acceptDen(p,thread,key,text,approval[1])
        }
        if (isReleaseGoalCommand(text)) {
          if (slack || a.connectedOwner !== true || a.draft || a.recipient || a.groupRecipient || a.appSelection)
            throw Error('Only the authenticated owner can manage a release goal from a personal chat.')
          return releaseGoalCommand(p,thread,key,text)
        }
        const prior = p.rows('select result from commands where id=?', key)[0]
        const swarmCommand = /^\s*\/goal\s+swarm\s*:/i.test(text)
        const swarmControl = /^\s*\/goal\s+swarm\s+(status|stop)(?:\s+(\S+))?\s*$/i.exec(text)
        if (swarmCommand || swarmControl) {
          if (slack || a.connectedOwner!==true || a.draft || a.recipient || a.groupRecipient || a.appSelection ||
              a.replyTo || a.incomingShare || !isPersonalAgentChat(p,thread) || isCouncil(p,thread))
            throw Error('Open the authenticated owner’s personal agent chat to use a Pack swarm.')
          if (prior) return prior.result
          if (swarmControl) {
            const task = swarmControl[2] ? uid(swarmControl[2]) :
              p.rows('select s.lead from swarm_sessions s join tasks t on t.id=s.lead where t.thread=? order by t.rowid desc limit 1',thread)[0]?.lead
            if (!task || !swarmStatus(p,thread,task)) throw Error('There is no matching swarm in this chat.')
            if (swarmControl[1].toLowerCase()==='stop') {
              const root = requestConversationCancellation(p,thread,task)
              if (root) queueMicrotask(()=>engine.stop(p,root))
            }
            const result = swarmStatus(p,thread,task)
            const event = p.event(thread,null,'owner','text',{text,requestKey:key},key)
            p.event(thread,null,'system','text',{text:result})
            p.run('insert into commands values(?,?)',key,event)
            return event
          }
          if (!swarmCriteria(text)) throw Error('Use /goal swarm: <objective and finish criteria>.')
        }
        const goalEvidence = /^\s*\/goal\s+evidence\s+(\S+)\s+([\s\S]+)$/i.exec(text)
        if (goalEvidence) {
          if (slack || a.connectedOwner !== true || a.draft || a.recipient || a.groupRecipient || a.appSelection)
            throw Error('Only the authenticated owner can resume a goal from its personal chat.')
          const task = continueOwnerGoal(p,thread,uid(goalEvidence[1]),key,str(goalEvidence[2],8000))
          queueMicrotask(()=>conversation.tick())
          return task
        }
        const namedGoal = !slack && a.connectedOwner===true && !a.draft && !a.recipient && !a.groupRecipient && !a.appSelection &&
          !prior ? namedOwnerGoal(p,thread,text) : undefined
        if (namedGoal) {
          const task = continueOwnerGoal(p,thread,namedGoal,key,str(text,8000))
          p.event(thread,task,'system','text',{text:'Got it. I attached your evidence to the goal and resumed it. You don’t need to do anything else.'})
          queueMicrotask(()=>conversation.tick())
          return task
        }
        const slackOrigin = () => p.one(`select id from events where thread in (?,?) and author='owner' and kind='text'
          and (id=? or json_extract(body,'$.requestKey')=?)`, thread, home, key, key).id
        if (prior) return slack ? slackOrigin() : prior.result
        if (a.draft) {
          const source = p.one(
            "select e.body,t.root,th.root active_root from events e join tasks t on t.id=e.task join threads th on th.id=e.thread where e.id=? and e.thread=? and e.kind='text'",
            key,
            uid(a.thread),
          )
          if (
            !JSON.parse(source.body).draft ||
            source.root !== source.active_root ||
            a.fresh === true
          )
            throw Error(
              'This draft belongs to an earlier task. Start a new teammate question.',
            )
        }
        if (!a.draft && !a.recipient && ownerIntent(p,text)) {
          const started = startOwnerIntent(p,{thread,key,text,surface:'chat'})!
          p.run('insert into commands values(?,?)',key,started.task)
          return slack ? started.origin : started.task
        }
        const images = slack ? slackImageInputs.parse(a.images) : undefined
        const forwards = slack ? slackForwardsInput.parse(a.forwards) : undefined
        const files = slack ? slackDMFilesInput.parse(a.files) : undefined
        const connectedReply = slack && z.string().max(3500).optional().parse(a.connectedReply)
        const receipt = a.composerSendReceipt === true && !slack && !a.draft && !a.recipient &&
          !a.groupRecipient && isPersonalAgentChat(p,thread) && !isCouncil(p,thread)
        const settings = () => {
          const selected = messageAppSelection(p,thread,a.appSelection)
          const replyTo = a.replyTo === undefined ? undefined : uid(a.replyTo)
          // Match Store.message's reply lookup before handing off to acceptance.
          if (receipt && replyTo && !p.rows("select 1 from events where thread=? and id=? and kind='text'",thread,replyTo).length)
            throw Error('The reply is no longer available in this conversation')
          return { selected, replyTo }
        }
        let validated: ReturnType<typeof settings>
        try {
          validated = settings()
        } catch (error) {
          if (!receipt) throw error
          return { composerSend: 'rejected-before-acceptance', message: commandError(error) }
        }
        const { selected, replyTo } = validated
        if (!slack && a.connectedOwner === true && !selected && !a.draft && !a.recipient &&
            !a.groupRecipient && !replyTo && !a.incomingShare && !a.linkedMessage && !a.copiedQuote &&
            !isCouncil(p,thread) && !workshopIdentity(p)) {
          const task = acceptSlackReportRequest(p,thread,key,text)
          if (task) return task
        }
        const accepted = acceptConversationMessage(p,thread,key,text,{
          fresh:swarmCommand || a.fresh===true,
          recipient:a.recipient===undefined ? undefined : uid(a.recipient),
          groupRecipient:a.groupRecipient===undefined ? undefined : uid(a.groupRecipient),
          draft:!!a.draft,
          teamMessages:a.incomingShare !== true && !slack && !selected && !a.draft,
          connectedOwner:(slack || a.connectedOwner===true) && !selected && !a.draft,
          peopleOwner:!slack && a.peopleOwner===true && !selected && !a.draft,
          mobile: a.client === 'ios' && typeof a.desktopConnected === 'boolean'
            ? { desktopConnected: a.desktopConnected } : undefined,
          replyTo: slack && replyTo && !p.rows("select 1 from events where id=? and thread=? and author='owner' and kind='text'",replyTo,thread).length
            ? undefined
            : replyTo,
          copiedQuote: intakeMessage(p,a.linkedMessage) ?? copiedChatQuote.optional().parse(a.copiedQuote),
        },!!selected || !!images?.length || !!forwards?.length || !!files?.length || !!connectedReply)
        if (slack && a.slackOwnerDM === true)
          p.run("update events set body=json_set(body,'$.slackOwnerDM',1) where id=?",slackOrigin())
        if (forwards?.length || files?.length) saveSlackForwards(p,slackOrigin(),forwards,files)
        if (connectedReply) p.run("update events set body=json_set(body,'$.connectedReply',?) where id=?",connectedReply,slackOrigin())
        if (images?.length) attachConnectorImages(p,thread,accepted.id,slackOrigin(),images)
        if (accepted.worker) {
          if (!slack && a.connectedOwner === true && !selected && !a.draft && !a.recipient &&
              !a.groupRecipient && !replyTo && isPersonalAgentChat(p,thread) && !isCouncil(p,thread))
            registerOwnerGoal(p,accepted.id,text)
          saveMessageSelection(p,thread,accepted.id,selected)
          if (swarmCommand || slack || fastConversationEnabled() || usesAntigravity(p,thread))
            trackConversationWork(p,thread,accepted.id,text)
        }
        p.run('insert into commands values(?,?)',key,accepted.id)
        const control = !accepted.worker && applyDirectTaskControl(p,thread,accepted.id,text)
        // Start after this transaction has committed.
        queueMicrotask(()=>{
          if (control && control.root) engine.stop(p,control.root)
          conversation.tick()
        })
        return slack ? slackOrigin() : accepted.id
      }
      case 'packResidentReviewSkills': {
        const resident=packResidentState(p)
        if (!resident) throw Error('This Pack’s resident is unavailable.')
        return p.message(resident.thread,
          '/goal Review public skills using skills.discover_public. Use a few keywords for this Pack’s work. Compare the results with the effective skills and give the best one or two recommendations with links and a concrete test. Keep it brief. Ask how to evaluate an option if its benefit is unclear.',true)
      }
      case 'liveMessageAction':
        return runLiveMessageAction(p,uid(a.id),z.number().int().positive().parse(a.revision),str(a.actionId,48))
      case 'issueBatchRecover':
        return askLeadToRecoverIssue(p,uid(a.batch),str(a.issue,1000))
      case 'conversationSteer':
        steerConversationWork(p,uid(a.thread),uid(a.id),str(a.text,16000))
        return true
      case 'conversationCancel': {
        const thread = uid(a.thread), id = uid(a.id)
        const attempt = z.number().int().nonnegative().optional().parse(a.attempt)
        if (attempt !== undefined && !p.rows(`select 1 from tasks t join roots r on r.id=t.root
          where t.id=? and t.thread=? and t.epoch=? and r.cancelled=0
          and t.state in ('queued','running','waiting_for_teammate','waiting_for_input','waiting_for_approval','review_pending')`,
          id, thread, attempt).length) return false
        const root = requestConversationCancellation(p,thread,id)
        if (root) queueMicrotask(()=>engine.stop(p,root))
        return true
      }
      case 'conversationStop': {
        const id=uid(a.id), attempt = z.number().int().nonnegative().optional().parse(a.attempt)
        if (!p.run(`update conversation_turns set state='stopped',finished=?
          where id=? and thread=? and state in ('queued','running') and (? is null or queued=?)`,
          Date.now(),id,uid(a.thread),attempt ?? null,attempt ?? null).changes)
          return false
        queueMicrotask(()=>conversation.stop({ pack: p, id }))
        return true
      }
      case 'conversationRetry': {
        const attempt = z.number().int().nonnegative().optional().parse(a.attempt)
        if (!retryConversationTurn(p,uid(a.id),uid(a.thread),attempt))
          return false
        queueMicrotask(()=>conversation.tick())
        return true
      }
      case 'pages':
        return listPages(p, undefined, 100)
      case 'revokePage':
        return revokePage(p, z.string().regex(/^[a-f0-9]{48}$/).parse(a.token))
      case 'setPageAccess':
        return setPageAccess(p, z.string().regex(/^[a-f0-9]{48}$/).parse(a.token), a.access ?? null)
      case 'grantPageAccess':
        return grantPageAccess(p, z.string().regex(/^[a-f0-9]{48}$/).parse(a.token), audienceRule.parse(a.rule))
      case 'packPageAccess':
        return { access: 'access' in a ? setPackPageAccess(p, a.access ?? null) : packPageAccess(p) ?? null }
      case 'taskFeedActivity': {
        const task = uid(a.task)
        if (!visibleTask(p, task)) throw Error('No such task')
        if (a.history === undefined) return taskFeedActivity(p, task)
        const history = z.union([
          z.object({ refresh: z.array(z.string().min(1).max(128)).max(taskFeedRefreshLimit) }).strict(),
          z.object({ after: z.object({ updateSeq: z.number().int().nonnegative(), toolSeq: z.number().int().nonnegative() }).optional() }).strict(),
        ]).parse(a.history)
        return 'refresh' in history ? taskFeedHistoryOutcomes(p, task, history.refresh) : taskFeedHistory(p, task, history.after)
      }
      case 'taskTrace': {
        const task = uid(a.task)
        if (!visibleTask(p, task)) throw Error('No such task')
        return taskTrace(p, task)
      }
      case 'modelUsage':
        return usageReport(p, z.number().int().min(0).parse(a.since), a.until === undefined ? undefined : z.number().int().min(0).parse(a.until), pricingSchema.parse(a.pricing))
      case 'modelSpend':
        return spendReport(p, z.record(z.string().max(40), z.number().int().min(0)).parse(a.windows), z.number().int().min(0).parse(a.until), pricingSchema.parse(a.pricing))
      case 'subscriptionRecoverySet':
        return setRecoveryPolicy(p,uid(a.member),a.policy)
      case 'modelPlacementSet':
        return setModelPlacementPolicy(p,uid(a.member),a.policy)
      case 'setLightModel':
        setLightModel(p, bindingSchema.shape.provider.parse(a.provider), a.model === null || a.model === '' ? null : z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/).parse(a.model))
        return true
      case 'conversationMode':
        setConversationMode(p,uid(a.member),a.mode)
        return true
      case 'conversationModel':
        setConversationModel(p,a.member===undefined ? undefined : uid(a.member),a.model)
        return true
      case 'taskPause': {
        const paused = z.boolean().parse(a.paused)
        const id = uid(a.id)
        const attempts = p.setTaskPaused(id, paused)
        if (attempts.length) queueMicrotask(() => engine.stopTaskAttempts(p, attempts))
        return { id, paused }
      }
      case 'taskWaitForEvent':
        return { token: p.waitForTaskEvent(uid(a.id), uid(a.token)) }
      case 'taskContinueFromEvent':
        return { event: p.continueTaskFromEvent(uid(a.id), uid(a.token), str(a.text, 8000)) }
      case 'pause':
        p.run('update pack set paused=?', a.paused === true ? 1 : 0)
        if (a.paused) engine.stop(p)
        return
      case 'cancel': {
        const root = uid(a.root)
        const task = p.rows('select w.task,w.thread from conversation_work w join tasks t on t.id=w.task where t.root=?',root)[0]
        const cancelled = task ? requestConversationCancellation(p,task.thread,task.task) : (p.cancel(root),root)
        if (cancelled) queueMicrotask(()=>engine.stop(p,cancelled))
        return
      }
      case 'retry': {
        const id = uid(a.id)
        if (a.attempt === undefined) return p.retry(id,true)
        const thread = uid(a.thread), attempt = z.number().int().nonnegative().parse(a.attempt)
        if (!p.rows(`select 1 from tasks t join roots r on r.id=t.root
          where t.id=? and t.thread=? and t.epoch=? and t.state in ('interrupted','blocked') and r.cancelled=0`,
          id, thread, attempt).length) return false
        p.retry(id,true)
        return true
      }
      case 'cancelSwitch': {
        const thread = uid(a.thread)
        if (a.expected !== undefined)
          return !!p.run('delete from switches where thread=? and binding=?',
            thread, JSON.stringify(bindingSchema.parse(a.expected))).changes
        p.run('delete from switches where thread=?', thread)
        return
      }
      case 'review': {
        const report = p.one(
          "select r.*,t.root,t.thread from reports r join tasks t on t.id=r.task join roots j on j.id=t.root where r.id=? and r.version=? and j.cancelled=0 and r.status='proposed' and t.state='review_pending'",
          uid(a.id),
          str(a.version, 64),
        )
        if (digest(report.content) !== report.version)
          throw Error('Report version changed')
        const decision = z.enum(['accepted', 'revision']).parse(a.decision)
        if (
          decision === 'revision' &&
          p.one(
            "select count(*) n from reports r join tasks t on t.id=r.task where t.root=? and r.status='revision'",
            report.root,
          ).n >= 2
        )
          throw Error('Two revision cycles have been used')
        p.run('update reports set status=? where id=?', decision, report.id)
        p.event(report.thread, report.task, 'owner', 'outcome', {
          text:
            decision === 'accepted'
              ? 'Contribution accepted'
              : 'Revision requested',
          artifact: { id: report.id, version: report.version },
        })
        if (decision === 'accepted')
          p.run("update tasks set state='completed' where id=?", report.task)
        else
          p.run(
            "update tasks set state='queued',input=? where id=?",
            'Revise the previous contribution: ' + str(a.feedback, 1000),
            report.task,
          )
        return
      }
      case 'answerInput': {
        const c = p.one(
          "select c.*,t.thread from cards c join tasks t on c.task=t.id join roots r on t.root=r.id where c.id=? and c.kind='input' and c.state='pending' and c.version=? and t.state='waiting_for_input' and r.cancelled=0",
          uid(a.id),
          z.number().int().parse(a.version),
        )
        const answer = str(a.answer, 2000)
        if (JSON.parse(c.scope).assignmentQuestion) return p.answerAssignmentQuestion(c,answer)
        const behaviorDecision = JSON.parse(c.scope).behaviorDecision === true
        const input = behaviorDecision ? resumeBehaviorDecision(p,c,answer) : 'Continue with this clarification: ' + answer
        p.run(
          "update cards set state='submitted',answer=? where id=?",
          JSON.stringify({ answer }),
          c.id,
        )
        p.event(c.thread, c.task, 'owner', 'text', {
          text: answer,
          request: c.id,
        })
        p.run(
          "update tasks set state='queued',input=? where id=?",
          input,
          c.task,
        )
        return
      }
      case 'choice':
        return p.choice(
          uid(a.id),
          z.number().int().parse(a.version),
          str(a.answer, 4000),
          a.custom === true,
        )
      case 'cancelCard': {
        const version = z.number().int().optional().parse(a.version)
        const c = p.one(
          "select task,scope from cards where id=? and state='pending' and (? is null or version=?)",
          uid(a.id), version ?? null, version ?? null,
        )
        if (JSON.parse(c.scope).behaviorDecision) {
          const {watch} = p.one('select watch from watch_care where task=?',c.task)
          suspendCare(p,watch)
          p.run("update github_watches set status='paused',generation=generation+1 where id=?",watch)
        }
        p.run("update cards set state='cancelled' where id=?", a.id)
        p.run("update tasks set state='cancelled' where id=?", c.task)
        return
      }
      case 'revoke': {
        p.run('update grants set enabled=0 where ref=?', uid(a.id))
        p.run(
          "update operations set state='revoked' where state='pending' and kind='grant.use' and json_extract(args,'$.ref')=?",
          a.id,
        )
        return
      }
      case 'form': {
        const ch = p.one('select * from threads where id=?', uid(a.thread)),
          root = ch.root ?? uuid()
        if (!ch.root) {
          p.run(
            'insert into roots(id,objective) values(?,?)',
            root,
            'Studio workspace',
          )
          p.run('update threads set root=? where id=?', root, ch.id)
        }
        const task = p.task(
          root,
          ch.owner,
          ch.id,
          'Review requested input',
          'waiting_for_input',
        )
        const t = p.one('select * from tasks where id=?', task)
        if (a.kind === 'choice')
          return gallery(p, t, '', 'Select a saved studio variant.')
        if (a.kind === 'secret')
          return secretRequest(
            p,
            t,
            z.enum(scopes).parse(a.scope),
            a.scope === 'connector.verify'
              ? 'Authenticate one local challenge.'
              : a.scope === 'toolkit.context7' ? 'Authenticate public Context7 documentation requests for this Pack.' : a.scope === 'toolkit.sentry'
                ? 'Read issues from the Sentry project selected by the Pack owner.'
                : a.scope === 'account.x.password' ? 'Keep the X account password in this Pack’s Secure Vault for the owner.'
                : a.scope === 'account.x.chat-pin' ? 'Keep the X Chat recovery PIN in this Pack’s Secure Vault for the owner.'
                : 'Configure this member’s provider connection.',
          )
        if (a.kind === 'note') {
          p.run(
            "update tasks set state='waiting_for_approval' where id=?",
            task,
          )
          return noteOp(p, t, str(a.title, 80), str(a.text))
        }
        throw Error('Unsupported interaction')
      }
      default:
        throw Error('Unknown action')
    }
  }))
}
host.onCommand(command)
host.onResume(() => {
  for (const p of packs) resumeWatchReads(p)
})
const managementServer=startManagement(base,packs,command)
if (workshop) {
  try { await installWorkshopBabysitting(workshop) }
  catch (error) { console.error('Workshop Babysitting setup:', error instanceof Error ? error.message : 'unexpected error') }
}
if ([...packs].some(p=>p.rows("select 1 from active_agents where json_extract(binding,'$.provider')='codex-account' limit 1").length))
  warmConversationModels()
const timer = setInterval(() => engine.tick(!draining()), 450)
const conversationTimer = setInterval(() => conversation.tick(),150)
let nextLeadershipReportSync = 0
const indexTimer = setInterval(() => {
  if (draining()) return
  refreshExtensions()
  extensionWork.tick()
  if (Date.now() >= nextLeadershipReportSync) {
    nextLeadershipReportSync = Date.now() + 15_000
    try { syncRoutineLeadershipReports(packs) }
    catch (error) { console.error('Routine report delivery:', error instanceof Error ? error.message : 'unexpected error') }
    try { if (workshop) syncImpactReports(workshop,packs) }
    catch (error) { console.error('Workshop impact report delivery:', error instanceof Error ? error.message : 'unexpected error') }
  }
  try { syncAlphaReceipts(packs) }
  catch (error) { console.error('Pack handoff receipts:', error instanceof Error ? error.message : 'unexpected error') }
  if (commandCenter) {
    try { syncChiefReceipts(packs); syncChiefReleaseGoals(commandCenter,releaseProjectPacks()) }
    catch (error) { console.error('Command Center receipts:', error instanceof Error ? error.message : 'unexpected error') }
    for (const notice of chiefFeed.collect(commandCenter)) host.chiefNotice?.(notice)
  }
  if (workshop) {
    try { syncOwnerHandoffs(workshop) }
    catch (error) { console.error('Workshop owner hand-offs:', error instanceof Error ? error.message : 'unexpected error') }
    try { dispatchMemoryReviews(workshop, packs) }
    catch (error) { console.error('Workshop memory scheduler:', error instanceof Error ? error.message : 'unexpected error') }
    try { dispatchAutonomy(workshop,packs);dispatchSkillScout(workshop) }
    catch (error) { console.error('Dexter scheduler:', error instanceof Error ? error.message : 'unexpected error') }
    homebaseAudits.dispatch(workshop,packs)
    dependencyWatches.dispatch(workshop,packs)
  }
  for (const p of packs) {
    const reportEvents = new Set<string>()
    try {
      for (const {token,notice} of reportFeed.collect(p)) {
        if (ownerNotificationAllowed(p,notice)) host.notice(notice)
        reportFeed.acknowledge(p,token)
        reportEvents.add(notice.event)
      }
    } catch (error) { console.error('Report notification:', error instanceof Error ? error.message : 'unexpected error') }
    try {
      for (const {event,notice} of answerFeed.collect(p)) {
        if (ownerNotificationAllowed(p,notice)) host.notice(notice)
        answerFeed.acknowledge(p,event)
      }
    } catch (error) { console.error('Answer notification:', error instanceof Error ? error.message : 'unexpected error') }
    for (const notice of p===commandCenter ? [] : desktopFeed.collect(p, reportEvents)) {
      if (ownerNotificationAllowed(p,notice)) host.notice(notice)
    }
    dispatchRoutine(p)
    dispatchRoutine(p,Date.now(),undefined,githubRoutine)
    dispatchPlan(p)
    dispatchChatRoutine(p)
    try { closeStaleRoutineTicks(p) }
    catch (error) { console.error('Routine cleanup:', error instanceof Error ? error.message : 'unexpected error') }
    if (p!==workshop && p!==commandCenter)
      void syncSlackReportRequests(p).catch(()=>console.error('Slack report registration failed.'))
    dispatchReleaseGoal(p)
    dispatchWatch(p)
    try {
      syncExistingConversationLiveMessages(p)
      if (p!==workshop && p!==commandCenter) scanPackResident(p)
    } catch (error) { console.error('Pack monitoring:', error instanceof Error ? error.message : 'unexpected error') }
    void p.semantic.tick(8000)
    try { indexFinishedGardening(p) } catch (error) { console.error('Library reindex:', error instanceof Error ? error.message : 'unexpected error') }
    try { dispatchLibrarySweep(p) } catch (error) { console.error('Library sweep:', error instanceof Error ? error.message : 'unexpected error') }
    void maintain(p).catch(() => {})
  }
}, 1500)
async function shutdown() {
  refreshing.stop()
  dependencyWatches.stop()
  revisions.stop()
  clearInterval(snapshotLog)
  managementServer.close()
  clearInterval(indexTimer)
  clearInterval(timer)
  clearInterval(conversationTimer)
  extensionWork.close()
  conversation.stop()
  for (const p of packs) engine.stop(p)
  await Promise.allSettled([children.close(), closeAllBrowsers(), ...[...packs].map(p => retireSerena(p.id))])
}
host.onShutdown(shutdown)
host.ready()
})
}

// Preserve the existing fork entry path without configuring the caller's process
// when the runtime is imported by another host.
export function prepareRuntimeProcess() {
  process.umask(0o077)
  // The source install and the desktop bundle use the same locked native CLI.
  const localCodexBin = join(import.meta.dirname, '../node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin')
  if (process.platform === 'darwin' && process.arch === 'arm64' && existsSync(join(localCodexBin, 'codex')))
    process.env.PATH = [localCodexBin, process.env.PATH].filter(Boolean).join(delimiter)
}

if (import.meta.main) {
  prepareRuntimeProcess()
  await startRuntime(process.argv[2] ?? '', forkHost())
}
