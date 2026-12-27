import { answerPage, ownerSummaryModel } from './fast-conversation.ts'
import { summarizeAlphaResults } from './owner-summary.ts'
import type { PageQuestion } from './page-interactions.ts'
import { tickRooms } from './watering-queue.ts'
import { tickFollowUps } from './watering-followups.ts'
import { activeBackups, recoveryPolicies } from './subscription-recovery.ts'
import { modelPlacementPolicies, modelPlacementReceipts } from './model-placement.ts'
import { CommandCenterCosts } from './command-center-cost.ts'
import { CommandCenterWork } from './command-center-work.ts'
import { councilSeriesSettings } from './council-settings.ts'
import { commandCenterPack } from './command-center-id.ts'
import { commandNames } from './command-surface.ts'
import { commandHandler, type RuntimeContext } from './commands/index.ts'
import { deploymentDrainMessage } from './deployment-maintenance.ts'
import { isPublicIssueAnswer } from './public-issue-handoff.ts'
import { chiefNotifications } from './chief-notifications.ts'
import { reportNotifications } from './report-notifications.ts'
import { answerNotifications } from './answer-notifications.ts'
import { chiefChat, linkCommandCenter, syncAlphaReceipts, syncChiefReceipts } from './command-center.ts'
import { activityTranscript, withGithubActivity } from './github-activity.ts'
import { actionReceipts } from './orchestration-receipts.ts'
import { conversationModes } from './conversation-profile.ts'
import { syncRoutineLeadershipReports } from './routine-page-reports.ts'
import { dispatchPlan } from './page-work.ts'
import { recordPublicTaskUpdate, recordThought, taskFeedActivity, taskFeedHistory } from './task-trace.ts'
import { quietWatchCheck } from './task-visibility.ts'
import {liveMessageView} from './live-messages.ts'
import {syncExistingConversationLiveMessages} from './conversation-work.ts'
import {recoverIssueBuildWorkflow,retireLegacyIssueBuilders,serialIssueBatchView,syncExistingIssueBatchLiveMessages} from './issue-batches.ts'
import {packResidentState,provisionPackResident,scanPackResident} from './pack-resident.ts'
import {conversationModelSettings, FastConversation, warmConversationModels} from './fast-conversation.ts'
import {conversationTasks, conversationTasksById, trackConversationWork} from './conversation-work.ts'
import { cachedIssueRemote } from './repository-issues.ts'
import { indexFinishedGardening, dispatchLibrarySweep } from './library-garden.ts'
import { installWorkshopBabysitting } from './workshop/miniapps.ts'
import { dispatchMemoryReviews } from './workshop/memory-reviews.ts'
import { dispatchAutonomy } from './workshop/autonomy.ts'
import { syncImpactReports } from './workshop/impact-reports.ts'
import { syncOwnerHandoffs } from './workshop/owner-handoffs.ts'
import { DailyHowl, settleHowlActions, type HowlNotice } from './daily-howl.ts'
import { howlMoney } from './commands/global.ts'
import { resumeUnblockedJobs } from './workshop/permissions-cases.ts'
import { escalateRepeatBlocks } from './workshop/repeat-blocks.ts'
import { buildInfo } from './version.ts'
import { dispatchSkillScout } from './workshop/skill-scout.ts'
import { DependencyWatches } from './workshop/dependency-watches.ts'
import { HomebaseAudits, auditorThread, installHomebaseAuditor } from './workshop/homebase-audit.ts'
import { installPermissionsResident, permissionsResident } from './workshop/permissions-resident.ts'
import { installModelAdvisor } from './workshop/model-advisor.ts'
import { installSteward } from './workshop/steward.ts'
import { installReviews } from './workshop/reviews.ts'
import { installSkillTables } from './workshop/skills.ts'
import { workshopAlphaThread } from './workshop/alpha.ts'
import { setOnboardingHost } from './workshop/onboarding.ts'
import { connectWorkshop, workshopOf, workshopIdentity } from './workshop/workspace.ts'
import { bindAppLayout } from './apps/runtime.ts'
import { sweepDeck } from './deck.ts'
import { noteRestart, resumeAfterRestart } from './restart-recovery.ts'
import { refreshMounts } from './toolkit/mount-identity.ts'
import { syncChiefReleaseGoals } from './chief-release-goals.ts'
import { dispatchReleaseGoal } from './release-goals.ts'
import { closeStaleRoutineTicks, dispatchChatRoutine } from './chat-routines.ts'
import { loadSlackReportRecovery, slackReportIngress } from './slack-report-ingress.ts'
import { githubRoutine } from './routine-kinds.ts'
import { inboxUpdates, pendingNotificationItems, pendingNotifications } from './pack-inbox.ts'
import { taskInboxView } from './task-inbox.ts'
import { desktopMessages } from './desktop-messages.ts'
import { ownerNotificationAllowed } from './notification-policy.ts'
import { recoverWatches, resumeWatchReads, dispatchWatch, sweepPollTasks, chatMergeStatuses } from './github-watches.ts'
import { dispatchFinishSweep } from './apps/pr-finish-watch.ts'
import {startManagement} from './management.ts'
import { hearingSnapshot } from './council-hearing.ts'
import { archivedGroups, onBuildProgress, groupRoomSnapshot } from './group-room.ts'
import { recoverRoutines, dispatchRoutine, routineChatState } from './routines.ts'
import { githubTriageReceipts } from './github-triage-actions.ts'
import { catalog as toolCatalog, toolId, type Row } from './toolkit/contracts.ts'
import { firstAssignments } from './first-assignment.ts'
import { TeamAudits } from './team-audit.ts'
import {
  storedWorkspace
} from './pack-config.ts'
import { queue as queueToolkitIndex } from './toolkit/sources.ts'
import { bindDiagnostics, maintain, syncHomebase, summary as toolkitSummary } from './toolkit/host.ts'
import { closeAllBrowsers } from './toolkit/browser.ts'
import { retireSerena } from './toolkit/coding/serena.ts'
import { citationSegments } from './source-context.ts'
import { attachFiles, readAttachment } from './chat-uploads.ts'
import { councilMurmurs, councilSittings, councilStreams } from './council.ts'
import { randomUUID as uuid } from 'node:crypto'
import type { SQLInputValue } from 'node:sqlite'
import {
  mkdirSync,
  readdirSync,
  existsSync,
  statSync,
  accessSync,
  constants
} from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, delimiter, isAbsolute } from 'node:path'
import { execFileSync } from 'node:child_process'
import { z } from 'zod'
import { Pack, bindingSchema, uid } from './store.ts'
import { Engine } from './engine.ts'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import {
  InMemoryCredentialStore,
  InMemoryModelsStore,
} from '@earendil-works/pi-ai'
import { supportedEfforts } from './providers.ts'
import { catalogModel, catalogProvider } from './token-pass.ts'
import { claudeCodeModels } from './claude-code.ts'
import { installedAntigravity } from './antigravity.ts'
import { accountModels, guardedCodexVersion } from './codex-account.ts'
import { forkHost, type Host } from './host.ts'
import { packRevisions, snapshotCache } from './pack-revisions.ts'
import { syncKeys, syncSeq } from './sync-feed.ts'
import { snapshotEvents } from './snapshot-events.ts'
import type { PackHistoryPage, PackSnapshot, PackSyncDelta, SnapshotCard, SnapshotConversationTurn, SnapshotEvent, SnapshotRoot, SnapshotTask } from './pack-snapshot.ts'
import { volatileGeneration } from './volatile-state.ts'
import { RuntimeChildren } from './runtime-children.ts'
import { extensionWorkers, loadExtensions, refreshExtensions } from './extensions/registry.ts'
import { sweepProcesses, trackProcessGroups } from './process-hygiene.ts'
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
const snapshots = snapshotCache(revisions, (p: Pack) => buildPackSnapshot(p), { trustMs: Number(process.env.WOLFPACK_SNAPSHOT_TRUST_MS ?? 10_000) })
const fullSnapshots = snapshotCache(revisions, (p: Pack) => buildPackSnapshot(p, true))
const fullAtRev = new WeakMap<object, { rev: number; value: PackSnapshot & { rev: number } }>()
const listCache = new WeakMap<object, PackSnapshot & { history: 'list' }>()
const settledWork = new Set(['completed', 'cancelled', 'failed', 'interrupted', 'blocked'])
function listSnapshot(window: PackSnapshot): PackSnapshot & { history: 'list' } {
  const hit = listCache.get(window)
  if (hit) return hit
  const latest = new Map<string, SnapshotEvent>()
  for (const event of window.events)
    if (!event.hidden && (latest.get(event.thread)?.at ?? -Infinity) <= event.at) latest.set(event.thread, event)
  const events = window.events.filter(event => latest.get(event.thread) === event || event.kind === 'card' || event.kind === 'approval')
  const referenced = new Set(events.map(event => event.task).filter(Boolean))
  const active = (row: { state: string }) => !settledWork.has(row.state)
  const value: PackSnapshot & { history: 'list' } = {
    ...window,
    history: 'list',
    events,
    tasks: window.tasks.filter(task => referenced.has(task.id) || active(task)),
    conversationWork: window.conversationWork.filter(active),
    conversationTurns: window.conversationTurns.filter(active),
    liveMessages: [], serialIssues: [], roots: [], consultations: [], outbox: [],
  }
  listCache.set(window, value)
  return value
}
function fullSnapshot(p: Pack, rev: number): PackSnapshot & { rev: number } {
  const full = fullSnapshots.get(p)
  const hit = fullAtRev.get(full)
  if (hit?.rev === rev) return hit.value
  const value = { ...full as PackSnapshot, rev }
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
  if (c.built + c.cache_hit + c.unchanged + c.projection_hit + c.projection_read || Object.keys(sent).length) console.error('Snapshots:', JSON.stringify({ ...c, changed: sent, moved: revisions.published(), causes: revisions.causes(), wasted: snapshots.wasted() }))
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
        if (swept.cleared || swept.retried || swept.rechecked) console.error('Deck sweep:', JSON.stringify({ pack: p.id, ...swept }))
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
if (workshop) {installSkillTables(workshop);installReviews(workshop);installHomebaseAuditor(workshop);installPermissionsResident(workshop);installModelAdvisor(workshop);installSteward(workshop)}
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
let pauseWorkAt = Infinity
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

type Stored<T, K extends keyof T> = Omit<T, K> & Record<K, string>
type StoredSnapshotEvent = Stored<SnapshotEvent, 'body'>
type StoredCard = Stored<SnapshotCard, 'scope'>
type StoredTurn = Stored<SnapshotConversationTurn, 'diagnostics'>
type StoredOperation = Stored<PackSnapshot['operations'][number], 'args'>
type StoredAssessment = Stored<PackSnapshot['councilAssessments'][number], 'body'>
const rows = <T = Row>(p: Pack, query: string, ...args: SQLInputValue[]) => p.rows(query, ...args) as T[]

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
  return rows<StoredSnapshotEvent>(p,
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
  const tasks = rows<SnapshotTask>(p,
    `select t.*${p === workshop ? ',exists(select 1 from dexter_jobs j where j.task=t.id) as automaticReview' : ''} from tasks t
    where t.thread in (select id from active_threads) and not ${quietWatchCheck}
    and (${open ? `t.state not in ${finishedTask} or ` : ''}t.id in (select value from json_each(?1))
      or t.id in (select parent from tasks where id in (select value from json_each(?1)))
      or t.id in (select continuation from consultations where child in (select value from json_each(?1)))
      or t.id in (select child from consultations where continuation in (select value from json_each(?1))))
    order by t.rowid`,
    ids,
  )
  const roots = rows<SnapshotRoot>(p, 'select * from roots where id in (select value from json_each(?))', JSON.stringify([...new Set(tasks.map(task => task.root))]))
  return { tasks, roots }
}

function allTasks(p: Pack) {
  const tasks = rows<SnapshotTask>(p,
    p === workshop
      ? `select t.*,exists(select 1 from dexter_jobs j where j.task=t.id) as automaticReview from tasks t where t.thread in (select id from active_threads) and not ${quietWatchCheck} order by t.rowid`
      : `select * from tasks t where t.thread in (select id from active_threads) and not ${quietWatchCheck} order by t.rowid`,
  )
  const roots = rows<SnapshotRoot>(p,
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

function syncChanges(p: Pack, a: Record<string, any>): PackSyncDelta {
  const since = z.number().int().nonnegative().parse(a.since)
  const { seq, reset, keys } = syncKeys(p, since)
  if (reset) return { reset: true, seq }
  const archived = new Set([...councilSittings(p,'archived').map(sitting=>sitting.id),...archivedGroups(p).map(group=>group.id)])
  const live = <T extends { thread: string }>(rows: T[]) => rows.filter(row => !archived.has(row.thread))
  const eventIds = keys.event ?? []
  const eventRows = eventIds.length ? snapshotEventRows(p, `e.id in (select value from json_each(?)) and ${visibleEvent}`, JSON.stringify(eventIds)) : []
  const events = live(eventRows.map(row => ({ ...row, body: JSON.parse(row.body) })))
  const present = new Set(p.rows('select id from events where id in (select value from json_each(?))', JSON.stringify(eventIds)).map(row => row.id))
  const work = referencedTasks(p, (keys.task ?? []).map(task => ({ task })), false)
  const cards = (keys.card ?? []).length ? rows<StoredCard>(p, 'select * from cards where id in (select value from json_each(?)) and task in (select id from tasks where thread in (select id from active_threads))', JSON.stringify(keys.card))
    .map(c => ({ ...c, scope: JSON.parse(c.scope), answer: c.answer ? JSON.parse(c.answer) : null })) : []
  const turns = (keys.turn ?? []).length ? rows<StoredTurn>(p, 'select id,thread,member,state,queued,diagnostics from conversation_turns where id in (select value from json_each(?))', JSON.stringify(keys.turn))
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

function threadHistory(p: Pack, a: Record<string, any>): PackHistoryPage {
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
  const eventRows = snapshotEventRows(p, 'e.thread=? and e.rowid>=? and e.rowid<?', thread, lowest, before)
  const events = activityTranscript(eventRows.map(row => ({ ...row, body: JSON.parse(row.body) })), {}, [])
  const ids = eventRows.map(row => row.id)
  const older = eventRows.length > 0 && !!p.rows(`select 1 from events e where e.thread=? and e.rowid<? and ${visibleEvent} limit 1`, thread, lowest).length
  return {
    thread, events, ...referencedTasks(p, events, false),
    liveMessages: liveMessageView(p, ids, null),
    historyBefore: older ? eventRows[0].id : null,
  }
}

function buildPackSnapshot(p: Pack, full = false): PackSnapshot {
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
      issueBatchTasks: rows(p, "select b.task from issue_batches b join tasks t on t.id=b.task where t.state='waiting_for_teammate'").map(row=>row.task),
      firstAssignments: firstAssignments(p),
      routineChat: routineChatState(p),
      githubTriage: githubTriageReceipts(p) as PackSnapshot['githubTriage'],
      chatMergeStatuses: chatMergeStatuses(p),
      orchestration: actionReceipts(p),
      consultations: rows(p, 
        `select c.*,t.owner member,exists(select 1 from background_assignments b where b.child=c.child) background,
        (select invocation from goal_consultations g where g.child=c.child) invocation from consultations c join tasks t on t.id=c.child join active_threads h on h.id=t.thread
        union all select c.child,c.request,c.continuation,null,null,coalesce(c.unavailable,'Agent removed'),child.owner,exists(select 1 from background_assignments b where b.child=c.child),
        (select invocation from goal_consultations g where g.child=c.child) from consultations c
        join tasks parent on parent.id=c.continuation join active_threads h on h.id=parent.thread
        join tasks child on child.id=c.child where child.thread not in (select id from active_threads) and exists(select 1 from consultations sibling where sibling.continuation=c.continuation and sibling.child!=c.child)`,
      ),
      reports: rows(p, 
        "select * from reports r where not exists(select 1 from consultations c where c.child=r.task) and exists(select 1 from events e where e.kind='report' and e.thread in (select id from active_threads) and json_extract(e.body,'$.id')=r.id)",
      ),
      switches: rows(p, 
        'select * from switches where thread in (select id from active_threads)',
      ),
      groups: rows<PackSnapshot['groups'][number]>(p, 
        `select g.*,coalesce(n.title,'') title from groups g left join group_titles n on n.thread=g.id where g.id in (select id from active_threads)`,
      ).filter(group=>!archivedThreads.has(group.id)),
      archivedGroups: removedGroups,
      councils,
      archivedCouncils,
      councilSettings: Object.fromEntries([...new Set(councils.map(sitting=>sitting.series))]
        .map(series=>[series,councilSeriesSettings(p,series)])),
      councilIssueOutputs: rows(p, 'select * from council_issue_outputs order by rowid'),
      councilMembers: rows(p, 
        'select council,id,kind,name,lens,chair,decider from council_members where council in (select id from active_threads) order by chair desc,rowid',
      ),
      councilMurmurs: councilMurmurs(p),
      councilStreams: councilStreams(p),
      ...hearingSnapshot(p),
      ...groupRoomSnapshot(p),
      councilPosts: rows(p, 'select session,member,text,at from council_posts order by at,rowid'),
      councilTemperatures: rows(p, 'select session,member,value,note,at from council_temperatures order by at,rowid'),
      councilPositions: rows(p, 'select session,member,target,finding,position,reason from council_positions order by at,rowid'),
      councilSessions: rows(p, 
        "select id,council,objective,case when phase='assessing' and exists(select 1 from council_debates d where d.session=council_sessions.id) then 'debating' else phase end phase,(select round from council_debates d where d.session=council_sessions.id) round,(select rounds from council_debates d where d.session=council_sessions.id) rounds,opened from council_sessions where council in (select id from active_threads) order by opened,rowid",
      ),
      councilTurns: rows(p, 
        'select c.session,c.member,c.kind,t.state from council_turns c join tasks t on t.id=c.task where c.attempt=(select max(attempt) from council_turns x where x.session=c.session and x.member=c.member and x.kind=c.kind)',
      ),
      councilAssessments: rows<StoredAssessment>(p, 'select session,member,stance,body from council_assessments')
        .map((a) => ({ ...a, body: JSON.parse(a.body) })),
      councilReports: rows(p, 
        'select id,session,version,markdown,at from council_reports order by at,rowid',
      ),
      councilBriefs: rows(p, 'select report,body from council_briefs').map((b) => ({ report: b.report, ...JSON.parse(b.body) })),
      councilArtifacts: rows(p, 
        'select id,council,name,lines,pages,event,at from council_artifacts where council in (select id from active_threads) order by at,rowid',
      ),
      pack: { ...p.one('select * from pack') as Omit<PackSnapshot['pack'], 'id' | 'workspace'>, id: p.id, workspace: storedWorkspace(p) },
      memberInstructions: rows(p, 
        'select member,path from member_instructions order by position',
      ),
      agents: rows<PackSnapshot['agents'][number]>(p, 
        "select a.id,a.name,a.avatar,a.role,a.binding,a.portrait_index,a.color,a.pattern,a.glasses,d.id denId,d.name denName,d.mission denMission,coalesce(x.specialties,'') specialties,coalesce(x.ownership,'') ownership,coalesce(x.description,'') description,coalesce(x.dayToDay,'') dayToDay,(select id from private_revisions r where r.member=a.id order by r.rowid desc limit 1) memory_version,(select id from working_revisions w where w.member=a.id order by rowid desc limit 1) working_version from roster_agents a left join teammate_profiles x on x.member=a.id left join den_members dm on dm.member=a.id left join dens d on d.id=dm.den order by a.portrait_index",
      ).map(agent=>p===commandCenter && agent.id===chiefChat(p)?.member ? {...agent,chief:true} : agent),
      removed: rows(p, 
        'select a.id,a.name,a.role,a.avatar,a.color,a.pattern,a.glasses,a.rowid-1 as portrait_index,m.removed_at from removed_members m join agents a on a.id=m.member order by m.removed_at desc',
      ),
      threads: rows<PackSnapshot['threads'][number]>(p, `select h.id,h.owner,h.peer,h.root,h.binding,
        case when s.thread is not null then 'slack' end surface
        from threads h left join slack_conversations s on s.thread=h.id
        where h.id in (select id from active_threads) order by h.rowid`).filter(thread=>!archivedThreads.has(thread.id)),
      messageReactions: rows(p, 'select r.event,r.emoji,r.device from message_reactions r join events e on e.id=r.event join active_threads h on h.id=e.thread order by r.event,r.emoji,r.device'),
      hiddenEvents: rows(p, 'select m.event from hidden_messages m join events e on e.id=m.event join active_threads h on h.id=e.thread').map(row => row.event),
      events,
      eventHistory: cursors,
      syncSeq: syncSeq(p),
      conversationWork: conversationTasks(p).filter(task=>!archivedThreads.has(task.thread)),
      groupRecipients: true,
      agentMentions: true,
      designReviewImports: true,
      groupNames: true,
      conversationModels: conversationModelSettings(p),
      subscriptionRecovery: recoveryPolicies(p),
      activeBackups: activeBackups(p),
      modelPlacement: modelPlacementPolicies(p),
      modelPlacementReceipts: modelPlacementReceipts(p),
      conversationModes: conversationModes(p),
      conversationTurns: rows<StoredTurn>(p, `select id,thread,member,state,queued,diagnostics from conversation_turns
        where state!='completed' or id in (select id from conversation_turns order by rowid desc limit 100)
        order by rowid desc`).map(row=>({...row,diagnostics:JSON.parse(row.diagnostics ?? 'null')})),
      tasks: work.tasks.filter(task=>!archivedThreads.has(task.thread)),
      roots: work.roots,
      outbox: rows(p, 'select id,state,tries from outbox'),
      operations: rows<StoredOperation>(p, 
          'select * from operations where task in (select id from tasks where thread in (select id from active_threads))',
        )
        .map((o) => {
          const args = JSON.parse(o.args)
          if (o.kind !== 'team.assignment') return { ...o, args }
          const { member, question, criteria, homebase, child, decision } = args
          const rule = !!p.rows('select 1 from assignment_approval_rules where operation=?', o.id).length
          return { ...o, args: { member, question, criteria, homebase, child, decision, rule } }
        }),
      cards: rows<StoredCard>(p, 
          'select * from cards where task in (select id from tasks where thread in (select id from active_threads))',
        )
        .map((c) => ({
          ...c,
          scope: JSON.parse(c.scope),
          answer: c.answer ? JSON.parse(c.answer) : null,
        })),
      grants: rows(p, 
        'select * from grants where member in (select id from active_agents)',
      ),
    })
}

const slackWorkspace = z.string().regex(/^T[A-Z0-9]+$/)

const drainReads = commandNames(c => c.drainRead)
const roomTraffic = (action: string, args: Record<string, any>) => {
  const operation = args.operation?.action
  return action === 'wateringHole' ? ['status', 'read', 'say', 'consult'].includes(operation)
    : action === 'hostedPageInteract' ? ['read', 'discuss'].includes(operation)
      : action === 'packSetup' ? operation === 'say'
      : action === 'personalChat' ? operation === 'read'
        : ['hostedAgentInteract', 'hostedSetupAgent'].includes(action) && ['read', 'say'].includes(operation)
}
// Answering only saves the reply and queues its task, which starts after the update.
// An issue handoff runs at once, so it still waits.
const savedAnswer = (action: string, args: Record<string, any>) =>
  action === 'choice' || action === 'cancelCard' ||
  action === 'answerInput' && !(typeof args.answer === 'string' && isPublicIssueAnswer(args.answer)) ||
  action === 'personalChat' && args.operation?.action === 'answer'
let foreground = 0
const commandCenterWork = new CommandCenterWork()
const command = async (action: string, args: Record<string, any>, attachmentSession?: string) => {
  if (action === 'deploymentDrain') {
    const mode = z.enum(['begin','status','cancel']).parse(args.mode)
    const grace = z.number().int().min(0).max(45 * 60_000).optional().parse(args.pauseAfter)
    if (mode === 'begin' && !draining()) {
      drainExpires = Date.now() + 45 * 60_000
      pauseWorkAt = Infinity
    }
    if (mode === 'begin' && grace !== undefined) pauseWorkAt = Date.now() + grace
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
  // A post in a Watering Hole is saved before it is answered, so an update can neither refuse nor lose it.
  if (drainReads.has(action) || draining() && roomTraffic(action, args)) return children.run(() => handleCommand(action, args, attachmentSession))
  if (draining() && !savedAnswer(action, args)) {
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

const pageAnswer = (p: Pack) => (request: PageQuestion, live?: (text: string) => void) => {
  const visited = request.visitor ? findPack(uid(request.visitor.pack)) : p
  return answerPage(visited, broker, request, live)
}
const rt: RuntimeContext = {
  pageAnswer,
  findPack,
  get commandCenter() { return commandCenter },
  set commandCenter(value) { commandCenter = value },
  releaseProjectPacks,
  get workshop() { return workshop },
  set workshop(value) { workshop = value },
  packs,
  str,
  base,
  commandCenterCosts,
  commandCenterWork,
  draining,
  get foreground() { return foreground },
  set foreground(value) { foreground = value },
  chiefFeed,
  reportFeed,
  answerFeed,
  desktopFeed,
  teamAudits,
  notificationCount,
  packDirectory,
  broker,
  get discovery() { return discovery },
  set discovery(value) { discovery = value },
  assistantPaths,
  packCreations,
  host,
  slackWorkspace,
  dependencyWatches,
  homebaseAudits,
  engine,
  remotes,
  saveInitialToolAccess,
  conversation,
  catalog,
  refreshing,
  listSnapshot,
  fullSnapshot,
  syncChanges,
  threadHistory,
  messageSearch,
  taskHistory,
  command,
  checkWorkEffort,
  registrationPath,
  groupTitle,
  handleCommand: (action, a, attachmentSession) => handleCommand(action, a, attachmentSession),
}
const handleCommand = commandHandler(rt)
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
for (const p of packs) {
  try {
    const reconnected = refreshMounts(p)
    const { resumed, held } = resumeAfterRestart(p)
    if (reconnected || resumed || held) console.error('Restart recovery:', JSON.stringify({ pack: p.id, reconnected, resumed, held }))
  } catch (error) { console.error('Restart recovery failed:', error instanceof Error ? error.message : 'unexpected error') }
}
const timer = setInterval(() => {
  engine.tick(!draining())
  if (draining() && Date.now() >= pauseWorkAt) engine.pauseForUpdate()
}, 450)
const conversationTimer = setInterval(() => conversation.tick(),150)
const roomTimer = setInterval(() => {
  for (const p of packs) {
    try {
      tickRooms(p, pageAnswer(p))
      if (!draining()) tickFollowUps(p)
    }
    catch (error) { console.error('Watering Hole queue:', error instanceof Error ? error.message : 'unexpected error') }
  }
}, 1000)
const summarizing = new Set<Pack>()
const summaryTimer = setInterval(() => {
  if (draining()) return
  for (const p of packs) {
    if (summarizing.has(p)) continue
    summarizing.add(p)
    void summarizeAlphaResults(p, (member) => ownerSummaryModel(p, broker, member))
      .catch((error) => console.error('Owner summary:', error instanceof Error ? error.message : 'unexpected error'))
      .finally(() => summarizing.delete(p))
  }
}, 1000)
let nextLeadershipReportSync = 0
const howl = new DailyHowl()
let nextHowl = 0
function runDailyHowl(center: Pack) {
  const chief = chiefChat(center)
  if (!chief || Date.now() < nextHowl) return
  nextHowl = Date.now() + 5_000
  const tell = ({event,title,body}: HowlNotice) => host.chiefNotice?.({pack:center.id,thread:chief.thread,event,howl:{title,body}})
  settleHowlActions(center,packs).forEach(tell)
  void howl.refresh(center,packs,()=>howlMoney(rt)).then(notice=>{ if (notice) tell(notice) })
    .catch(error=>console.error('Daily Howl:',error instanceof Error ? error.message : 'unexpected error'))
}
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
    try { runDailyHowl(commandCenter) }
    catch (error) { console.error('Daily Howl:', error instanceof Error ? error.message : 'unexpected error') }
  }
  if (workshop) {
    try { syncOwnerHandoffs(workshop) }
    catch (error) { console.error('Workshop owner hand-offs:', error instanceof Error ? error.message : 'unexpected error') }
    try { resumeUnblockedJobs(workshop, buildInfo().commit) }
    catch (error) { console.error('Latch retries:', error instanceof Error ? error.message : 'unexpected error') }
    try { escalateRepeatBlocks(workshop) }
    catch (error) { console.error('Repeated blocks:', error instanceof Error ? error.message : 'unexpected error') }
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
    try { sweepPollTasks(p) } catch (error) { console.error('Poll cleanup:', error instanceof Error ? error.message : 'unexpected error') }
    dispatchFinishSweep(p)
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
  clearInterval(roomTimer)
  clearInterval(summaryTimer)
  extensionWork.close()
  conversation.stop()
  for (const p of packs) {
    noteRestart(p)
    engine.stop(p)
  }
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
