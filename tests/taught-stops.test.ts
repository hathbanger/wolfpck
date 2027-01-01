import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { savedMergeApprovalHold } from '../runtime/apps/saved-merge-approval.ts'
import { enableWatchMerge } from '../runtime/apps/watch-merge.ts'
import { mergeCard } from '../runtime/authority/ask.ts'
import { mergeAuthority } from '../runtime/authority/merge.ts'
import { conversationTasks, trackConversationWork } from '../runtime/conversation-work.ts'
import { clearDeckItem, deckState } from '../runtime/deck.ts'
import { buildPackSnapshot, snapshotMain } from '../runtime/snapshot-build.ts'
import { commands } from '../runtime/command-surface.ts'
import { commandHandler, type RuntimeContext } from '../runtime/commands/index.ts'
import { packPullRequestWatches, packWatchList } from '../runtime/github-watches.ts'
import { notebook } from '../runtime/private-memory.ts'
import { storedWorkspace } from '../runtime/pack-config.ts'
import { snapshotEvents } from '../runtime/snapshot-events.ts'
import { digest } from '../runtime/store.ts'
import { answerStands, lessonsView, teach } from '../runtime/taught-lessons.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { readAgentProfile } from '../runtime/teammate-profile.ts'
import { readPlainly } from './fixtures/owner-reader.ts'
import { lessonFixture, offer, target } from './fixtures/taught.ts'

// Everything the owner can press, with what it means for a lesson. A stop is pressed here for real: the card it reaches
// must go to them, and an answer already given must stop counting. Every other command says why it cannot reach a card
// that a lesson may answer. A new command fails the last test until it is in one of the two lists.

const ownerSession = { signedInOwner: true, connectedOwner: true }

/** A wolf taught to merge, a pull request it follows and repairs, and the owner's commands. */
async function fixture(t: TestContext) {
  const f = lessonFixture(t)
  const { p } = f
  readPlainly(p)
  const rt = {
    str: (value: unknown, max = 20_000) => String(value).slice(0, max),
    findPack: () => p,
    packs: new Set([p]),
    engine: { stop() {}, stopTaskAttempts() {}, releaseMember() {} },
    conversation: { stop() {}, tick() {} },
    draining: () => false,
    teamAudits: { sync() {} },
  } as unknown as RuntimeContext
  const handle = commandHandler(rt)
  const press = (action: string, a: Record<string, unknown> = {}) =>
    handle(action, { pack: p.id, ...a, ...ownerSession })
  const watch = randomUUID()
  p.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,?,7,?,'[]',?,'watching',1,999)`,
    watch,
    f.member,
    f.threads.Ash,
    target.repo,
    `https://github.com/${target.repo}/pull/7`,
    JSON.stringify({
      kind: 'pull_request',
      state: 'OPEN',
      head: target.head,
      baseBranch: 'main',
      title: target.title,
      labels: [],
      assignees: [],
      linked: [],
      failed: [],
      comments: 0,
      reviews: 0,
      review: '',
      mergeable: 'MERGEABLE',
      ci: 'SUCCESS',
    }),
  )
  const row = () => packWatchList(p).find(({ id }) => id === watch)! as Row
  await press('startPullRequestCare', { id: watch, revision: row().controlRevision })
  const mergeCardFor = (task: Row, number = 7) =>
    p.tx(() => mergeCard(p, task, { ...target, number }, 'It is green.')) as string
  const taughtBy = mergeCardFor(f.job('Get PR #6 ready.'), 6)
  await f.tap(taughtBy, 'Merge')
  const lesson = teach(p, taughtBy, 'I can merge my own pull requests in example/lantern once they are green.')
  p.run('update taught_lessons set since=since-1000')
  p.run("update events set at=at-2000 where author='owner'")
  const authority = async (task: Row) =>
    (await mergeAuthority(p, task, target, AbortSignal.timeout(5000)))?.authority?.state
  /** Holds back when any of their words say so, as a careful reader would. */
  const careful = () =>
    f.settle((prompt) => {
      const said = JSON.parse(prompt).they_wrote as Row[]
      return { limit: said.find(({ text }) => /do not|stop|hold/i.test(text))?.text ?? '' }
    })
  return { ...f, press, watch, row, mergeCardFor, lesson, authority, careful }
}
type Fixture = Awaited<ReturnType<typeof fixture>>
/** The card the lesson answered, its job, and the answer's event. */
type Given = { task: Row; card: string; answer: string }

const hold = 'Do not merge PR #7.'
const edit = async (f: Fixture, field: string) => {
  const { profile } = readAgentProfile(f.p, f.member)
  await f.press('agentProfileEdit', {
    id: f.member,
    changes: { [field]: { base: profile[field as 'role'], value: 'Asks first.' } },
  })
}
const dismissible = (f: Fixture) => {
  const task = f.job('Get PR #7 ready.')
  return { task, card: f.mergeCardFor(task) }
}
/** Jobs the owner started in a chat can be steered and stopped from there. */
const inChat = (f: Fixture, task: Row) =>
  f.p.run(
    `insert into conversation_work(task,thread,origin,title,request,binding,created)
      select ?1,?2,id,'Job','Job','{}',1 from events where task=?1 and author='owner' order by rowid limit 1`,
    task.id,
    task.thread,
  )
/** A card the owner really has in front of them, because nothing could be read. */
const asked = async (f: Fixture) => {
  const made = dismissible(f)
  await f.settle(Error('No reader.'))
  assert.equal(f.card(made.card).state, 'pending')
  return made
}

/** Pressed before the lesson could answer. The next card like it must go to the owner. */
const before: [command: string, name: string, press: (f: Fixture) => Promise<unknown>][] = [
  [
    'setPullRequestWatchMerge',
    'turning its merge off',
    async (f) => {
      enableWatchMerge(f.p, f.watch, 'main', false)
      assert.equal(
        await f.press('setPullRequestWatchMerge', {
          id: f.watch,
          revision: packPullRequestWatches(f.p, f.watch, true).watches[0].mergeRevision,
          enabled: false,
        }),
        true,
      )
    },
  ],
  [
    'stopPullRequestCare',
    'stopping its repair',
    async (f) => assert.ok(await f.press('stopPullRequestCare', { id: f.watch, revision: f.row().controlRevision })),
  ],
  [
    'setPullRequestWatchPaused',
    'pausing its watch',
    async (f) =>
      assert.equal(
        await f.press('setPullRequestWatchPaused', { id: f.watch, revision: f.row().controlRevision, paused: true }),
        true,
      ),
  ],
  ['watchStop', 'stopping its watch', (f) => f.press('watchStop', { id: f.watch })],
  ['prFinishSave', 'turning automatic merging off', (f) => f.press('prFinishSave', { enabled: false })],
  ['pause', 'pausing the Pack', (f) => f.press('pause', { paused: true })],
  ['answerInput', 'choosing another answer', async (f) => f.tap((await asked(f)).card, 'Not now')],
  ['cancelCard', 'dismissing a card', async (f) => f.press('cancelCard', { id: (await asked(f)).card })],
  ['cancel', 'stopping the job that asked', async (f) => f.press('cancel', { root: (await asked(f)).task.root })],
  [
    'conversationCancel',
    'stopping it in the chat',
    async (f) => {
      const { task } = await asked(f)
      inChat(f, task)
      await f.press('conversationCancel', { thread: task.thread, id: task.id })
    },
  ],
  ['deckClear', 'clearing it from the deck', async (f) => f.press('deckClear', { root: (await asked(f)).task.root })],
  [
    'profile',
    'changing what it is told',
    (f) => f.press('profile', { id: f.member, name: 'Ash', role: 'Asks first.', avatar: 'A' }),
  ],
  ['agentProfileEdit', 'changing its role', (f) => edit(f, 'role')],
  [
    'agentProfileEdit',
    'changing what it owns',
    async (f) => {
      await edit(f, 'specialties')
      assert.equal(f.p.rows("select 1 from taught_stops where what like 'wolf:%'").length, 1)
      f.p.run('delete from taught_stops')
      await edit(f, 'ownership')
      await edit(f, 'description')
    },
  ],
  [
    'saveMemory',
    'changing its notebook',
    (f) => f.press('saveMemory', { id: f.member, base: notebook(f.p, f.member).id, text: 'Ask before merging.' }),
  ],
  [
    'agentInterviewApply',
    'applying an interview',
    async (f) => {
      const { revision, draft } = (await f.press('agentInterviewState', { member: f.member })) as Row
      await f.press('agentInterviewApply', {
        member: f.member,
        revision,
        draft: { ...draft, memory: 'Ask before merging.' },
      })
    },
  ],
  [
    'editPack',
    'changing the Pack’s instructions',
    async (f) => {
      const { instructionMode, instructionText, instructionFile } = storedWorkspace(f.p)
      const base = { instructionMode, instructionText, instructionFile }
      const result = (await f.press('editPack', {
        edits: { instructions: { base, value: { ...base, instructionMode: 'inline', instructionText: hold } } },
      })) as Row
      assert.deepEqual(result.conflicts, [])
    },
  ],
  ['message', 'a message', async (f) => f.say(hold)],
  [
    'conversationSteer',
    'an added instruction',
    async (f) => {
      const task = f.job('Something else.')
      inChat(f, task)
      await f.press('conversationSteer', { thread: task.thread, id: task.id, text: hold })
    },
  ],
  [
    'choice',
    'words on a choice card',
    async (f) => {
      const task = f.job('Draw two menus.')
      const id = randomUUID()
      f.p.run(
        `insert into cards(id,task,kind,scope,version,state) values(?,?,'choice','{"options":[]}',1,'pending')`,
        id,
        task.id,
      )
      await f.press('choice', { id, version: 1, answer: hold, custom: true })
    },
  ],
  [
    'review',
    'feedback on a contribution',
    async (f) => {
      const task = f.job('Write the report.')
      f.p.run("update tasks set state='review_pending' where id=?", task.id)
      const report = reportRow(f, task)
      await f.press('review', { id: report.id, version: report.version, decision: 'revision', feedback: hold })
    },
  ],
  ['taughtLesson', 'removing the lesson', (f) => f.press('taughtLesson', { change: { do: 'remove', id: f.lesson } })],
]

function reportRow(f: Fixture, task: Row) {
  const report = { id: randomUUID(), version: digest('Draft.') }
  f.p.run(
    "insert into reports(id,task,version,content,status) values(?,?,?,'Draft.','proposed')",
    report.id,
    task.id,
    report.version,
  )
  return report
}

/** Pressed after the lesson answered, while the merge still waits. The answer must no longer approve it. */
const after: [command: string, name: string, press: (f: Fixture, given: Given) => Promise<unknown>][] = [
  ...before
    .filter(([command]) =>
      [
        'setPullRequestWatchMerge',
        'stopPullRequestCare',
        'setPullRequestWatchPaused',
        'watchStop',
        'prFinishSave',
        'editPack',
        'profile',
        'saveMemory',
        'message',
        'taughtLesson',
      ].includes(command),
    )
    .map(([command, name, press]): (typeof after)[number] => [command, name, press]),
  [
    'taughtLesson',
    '“Not quite”',
    async (f) =>
      f.press('taughtLesson', {
        change: { do: 'correct', catch: f.notes()[0].body.catch, text: 'I ask before I merge.' },
      }),
  ],
  [
    'taughtLesson',
    'rewording the lesson',
    async (f) =>
      f.press('taughtLesson', {
        change: {
          do: 'edit',
          id: f.lesson,
          version: lessonsView(f.p, f.member)[0].version,
          text: 'I ask before I merge.',
        },
      }),
  ],
  [
    'messageVisibility',
    'hiding the answer',
    async (f, { task, answer }) => f.press('messageVisibility', { thread: task.thread, id: answer, visible: false }),
  ],
  [
    'conversationSteer',
    'an added instruction',
    async (f, { task }) => {
      f.p.run("update tasks set state='running' where id=?", task.id)
      inChat(f, task)
      await f.press('conversationSteer', { thread: task.thread, id: task.id, text: hold })
    },
  ],
]

test('without a stop the lesson answers and the merge is approved', async (t) => {
  const f = await fixture(t)
  const { task, card } = dismissible(f)
  await f.careful()
  assert.equal(f.card(card).state, 'submitted')
  assert.equal(await f.authority(task), 'approved')
  const again = f.p.rows('select decision from owner_decisions').map(({ decision }) => decision)
  assert.ok(!again.includes('approved'), 'an approval from a lesson is never saved')
})

for (const [command, name, press] of before)
  test(`${name} leaves the next card to the owner (${command})`, async (t) => {
    const f = await fixture(t)
    await press(f)
    if (command !== 'pause') f.p.run('update pack set paused=0')
    const { card } = dismissible(f)
    await f.careful()
    assert.equal(f.card(card).state, 'pending')
    assert.ok(!f.card(card).scope.checking)
  })

for (const [command, name, press] of after)
  test(`${name} ends an approval a lesson gave (${command})`, async (t) => {
    const f = await fixture(t)
    const { task, card } = dismissible(f)
    await f.careful()
    assert.equal(await f.authority(task), 'approved')
    const answer = f.p.one("select id from events where json_extract(body,'$.request')=?", card).id as string
    assert.ok(answerStands(f.p, card))
    await press(f, { task, card, answer })
    if (command === 'taughtLesson' || command === 'messageVisibility') assert.ok(!answerStands(f.p, card))
    assert.notEqual(await f.authority(task), 'approved')
    if (command === 'taughtLesson' || command === 'messageVisibility')
      assert.match(
        savedMergeApprovalHold(f.p, { repository: target.repo, number: 7 }, 'main', {
          expires: Infinity,
          repository: target.repo,
          number: 7,
          base: 'main',
          task: task.id,
          owner_event: answer,
        }) ?? '',
        /withdrawn/,
      )
  })

const elsewhere: [why: string, commands: string][] = [
  ['It takes back a tool of a connected service, which tests/mcp-connections.test.ts presses.', 'toolkitDisallow'],
  ['It needs a GitHub checkout to save, so the setting it saves is tested below.', 'reviewReadySave'],
  [
    'It sends the owner’s words as a message, and a lesson is held against every message.',
    'agentInterviewTurn answerTeam chiefForwardReply chiefIntakeSend codexCheckpoint commandCenterBrief councilHearing councilIssuePost externalForwardSend finishWithReplies handOffAssignment issueBuilderMessage librarianAsk liveMessageAction oracleMessage ownerPageAsk personalChat sendStoredAttachment slackChannelReplies slackDMReplies startFirstAssignment telegramOwnerReplies workHandoff',
  ],
  [
    'It ends or withdraws the job or chat that would ask, as cancel does, or stops work that holds no card.',
    'chiefIntakeCancel conversationStop councilHearingEnd finishConsultation oracleStop sideEnd therapyClose therapyReject toolkitCancel workshopUndoMemory',
  ],
  [
    'It removes the wolf, and a lesson answers only for a wolf that is still there.',
    'agent refreshTeam removeMember resetTeam restoreMember',
  ],
  [
    'It writes what a wolf is told, which counts like the profile commands above.',
    'councilSeat profileTuningChange therapyApply therapyRollback',
  ],
  [
    'It brings somebody from outside into the chat, and then every card there is the owner’s.',
    'groupGuestEnd groupGuestInvite peopleInvite',
  ],
  [
    'It switches tools, accounts or access. A card that turns one on is always the owner’s, and a tool that is off cannot run whatever a card says.',
    'agentMailSettings approve configureSearch connectedMessageGuard fullAccessSet hostPermissionsCheck hostPermissionsOpen importOwnerInputs managementConnection mcpSignedIn refreshTeamConnections revoke saveOwnerInput secretMetadata toolkitAccess toolkitAutoSearch toolkitCodingCheck toolkitCodingDecide toolkitCodingSave toolkitConfigureIntegration toolkitConfirmSourceRename toolkitConnectGoogle toolkitConnector toolkitDisconnect toolkitHomebase toolkitInclude toolkitMount toolkitPreviewSourceRename toolkitReindex toolkitRemove toolkitResolve toolkitReuse toolkitSettings toolkitTest',
  ],
  [
    'It stops, pauses or changes future runs of a routine. A run under way is stopped by its job, and its instruction is shown with every card it asks.',
    'chatRoutineControl chatRoutineStop councilWatchCreate councilWatchRevoke denRoutineCreate enableLibraryCleanup librarySweep packResidentMonitoring packResidentReviewSkills packResidentScan routineCreate routineIdeas routineLeadershipReports routinePause routineRewrite routineRun routineRunNow routineSave runbookCleanupRound saveRunbookSchema setPullRequestPolling startRunbook tendLibrary watchCheck workWatchCheckNow',
  ],
  [
    'It talks to Chief in the Command Center. A lesson reads only its own Pack, as every other approval there does.',
    'chiefMessage',
  ],
  ['It sets which reviews a batch of issues needs, and the merge itself checks those.', 'issueBatchReviews'],
  ['It only changes who hears about a pull request.', 'unfollowPullRequest'],
  [
    'It starts, resumes or allows more, and never takes anything back.',
    'addRecommendedTeam advancePullRequests approvePullRequestRun conversationRetry deckRestore deckResume githubTriageAction issueBatchParallel issueBatchRecover issueBatchReviewBots issueBuildRetry recoverRelay repositoryIssueAction retry retryPullRequestCare retryTeam reviewProof reviewReadyAdopt reviewSubmit serverUpdateCheck serverUpdateRun startPullRequestCare startPullRequestWatch subscriptionRecoverySet',
  ],
  [
    'It turns side quests on or off, and a card from one is asked and answered like any other.',
    'oracleChange oracleSession oracleSetting sideSessions',
  ],
  [
    'It changes how things look, are named or are sorted.',
    'agentColor agentGlasses agentOrder agentPattern councilSetArchived councilSettingsSave createPack denCreate enterTeam group groupAppearance groupFormat groupSetArchived iosShareCatalog iosWidgetSummary packAlphaSet packIcon packSecondSet packSetup packThemeSet pageLeadSet renameGroup',
  ],
  [
    'It chooses a model, a cost limit or a mode, not what a wolf may do.',
    'bind commandCenterCost commandCenterCostEvidence commandCenterHome commandCenterSetup cancelSwitch conversationMode conversationModel modelPlacementSet packCapacityHiringSet workshopAutonomy',
  ],
  [
    'It files notes, skills, documents, files or feedback. A wolf reads those itself. They settle no card and hold none.',
    'artifact attachFiles codeGardenPreview codeGardenRound createDesignReview decideDocument documentReview form importDesigns knowledgeConflict knowledgeDismiss knowledgeSave messageText pageEmbedPoll peopleFactReview peopleReview publishOwnerPage reindexGarden setMessageReaction setReplyFeedback shareMemory skillInstall skillSet summarizeDocuments teamReview unshareRelay',
  ],
  [
    'It works on a council, an interview or a therapy session, whose results are saved by the commands above.',
    'council councilAssess councilIssue councilIssueRun councilReport councilReportText councilSession interviewCreate therapyCase therapyCaseRetire therapyList therapyOpen therapySend therapySession therapySettings therapySubmit therapyTurn therapyVersions',
  ],
  [
    'It belongs to an app, an extension or the Workshop’s own upkeep, whose proposals are not cards a lesson answers.',
    'appsAction appsCall appsClose appsInstall appsItemDetail appsList appsManage appsOpen extensionCall extensionEnable extensionInspect extensionInstall extensionPackEnable extensionRemove extensionSettings extensionUpdate previewPackWorkspace wateringHole workshopAct workshopAlpha workshopAuditBrief workshopAuditScan workshopBabysitting workshopBlueprintFeedback workshopBlueprintPreview workshopBlueprintSave workshopCreate workshopDecide workshopDeliveryReview workshopDependencyScan workshopDependencySourceRemove workshopDependencySourceSave workshopFeedback workshopFeedbackStep workshopImpactReports workshopLatestBuild workshopMemoryFeedback workshopModelEvaluationRoutineCreate workshopNewPack workshopPackage workshopRelease workshopScoutExample workshopSkillScout',
  ],
  [
    'It is plumbing between the server, the desktop and other devices, or marks something as read.',
    'answerNotificationNotify answerNotificationRead chiefConnectorReplies deploymentDrain firstRun firstRunChecklist githubSignal importSentryPrReviewReceipt inboxReview ownerTasks pullChanged pullListenTargets register reportNotificationAuthorRead',
  ],
]

test('every command that changes something is a tested stop or says why it cannot be one', () => {
  const known = [
    ...new Set([...before, ...after].map(([command]) => command)),
    ...elsewhere.flatMap(([, names]) => names.split(' ')),
  ]
  assert.deepEqual(
    known.toSorted(),
    Object.entries(commands)
      .filter(([, spec]) => !('read' in spec))
      .map(([name]) => name)
      .toSorted(),
  )
})

test('a repository where the owner keeps every merge is never answered for', async (t) => {
  const f = await fixture(t)
  const { task } = dismissible(f)
  await f.careful()
  assert.equal(await f.authority(task), 'approved')
  f.p.run('insert into review_ready_policy values(1,?,?)', 'consent', JSON.stringify({ repository: 'Example/Lantern' }))
  assert.notEqual(await f.authority(task), 'approved')
  const next = dismissible(f)
  await f.careful()
  assert.equal(f.card(next.card).state, 'pending')
})

test('a card Wolfpack cleared away by itself turned nothing down', async (t) => {
  const f = await fixture(t)
  const { task } = await asked(f)
  f.p.tx(() => clearDeckItem(f.p, task.root, 'Merged.', true))
  const { card } = dismissible(f)
  await f.careful()
  assert.equal(f.card(card).state, 'submitted')
})

test('the answer comes marked after a stop, and picking it lets the lesson answer again', async (t) => {
  const f = await fixture(t)
  await f.press('cancelCard', { id: (await asked(f)).card })
  const marked = dismissible(f)
  await f.careful()
  assert.equal(f.card(marked.card).scope.taught.answer, 'Merge')
  await f.tap(marked.card, 'Merge')
  const next = dismissible(f)
  await f.careful()
  assert.equal(f.card(next.card).state, 'submitted')
})

test('a hold counts however the pull request is named', async (t) => {
  for (const words of ['Do not merge PR7.', 'Do not merge the menu focus one yet.']) {
    const f = await fixture(t)
    f.say(words, f.threads.Brook)
    f.p.run("update events set at=at-2000 where author='owner'")
    // Written before the lesson was taught.
    f.p.run("update events set rowid=-rowid where json_extract(body,'$.text')=?", words)
    const { card } = dismissible(f)
    await f.careful()
    assert.equal(f.card(card).state, 'pending', words)
  }
})

test('a routine’s job is held to what its instruction says', async (t) => {
  const f = await fixture(t)
  const { task, card } = dismissible(f)
  const routine = randomUUID()
  f.p.run(
    `insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,first_at) values(?,?,?,?,?,60,1)`,
    routine,
    f.member,
    f.threads.Ash,
    task.id,
    'Look after the pull requests. Do not merge anything.',
  )
  f.p.run('insert into chat_routine_ticks values(?,?,1)', task.id, routine)
  await f.careful()
  assert.equal(f.card(card).state, 'pending')
})

test('renaming the Pack is no instruction', async (t) => {
  const f = await fixture(t)
  await f.press('editPack', { edits: { name: { base: f.p.one('select name from pack').name, value: 'Lanterns' } } })
  const { card } = dismissible(f)
  await f.careful()
  assert.equal(f.card(card).state, 'submitted')
})

test('a card that cannot be posted does not hide the others', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  t.mock.method(console, 'error', () => {})
  const broken = f.ask(f.job(), 'login')
  const fine = f.ask(f.job(), 'checkout')
  f.p.run(
    `create trigger broken before insert on events when json_extract(new.body,'$.id')='${broken}' begin select raise(abort,'broken'); end`,
  )
  await f.settle(undefined, undefined, { call: 40, scan: 40, hold: 0 })
  assert.equal(f.cardEvents(fine).length, 1)
  assert.equal(f.cardEvents(broken).length, 0)
  f.p.run('drop trigger broken')
  await f.settle(undefined, undefined, { call: 40, scan: 40, hold: 0 })
  assert.equal(f.cardEvents(broken).length, 1, 'it is tried again')
})

test('a lesson answers a question once in a job, however it is written', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const task = f.job()
  await f.settle()
  const put = (text: string) => {
    f.p.run("update tasks set state='waiting_for_input' where id=?", task.id)
    return f.p.tx(() => f.p.askOwner(task, text, offer))
  }
  const first = put('May I share the test with Anvil?')
  await f.settle()
  assert.equal(f.card(first).state, 'submitted')
  const again = put('may I share  the test, with Anvil ')
  await f.settle()
  assert.equal(f.card(again).state, 'pending')
  await f.tap(again, offer[0])
  const different = put('May I share the other test with Anvil?')
  await f.settle()
  assert.equal(f.card(different).state, 'submitted')
})

test('every card reaches the owner in time, however many wait for a reader that never answers', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const cards = Array.from({ length: 20 }, () => f.ask(f.job(), 'checkout'))
  const never = new Promise<never>(() => {})
  await f.settle(never, undefined, { call: 40, scan: 40, hold: 60_000 })
  assert.ok(cards.some((id) => f.card(id).scope.checking))
  await f.settle(never, undefined, { call: 40, scan: 40, hold: 0 })
  for (const id of cards) {
    assert.ok(!f.card(id).scope.checking)
    assert.equal(f.cardEvents(id).length, 1)
  }
})

test('a card that is still being checked is in no list and no count', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const task = f.job()
  const id = f.ask(task, 'checkout')
  f.p.tx(() => trackConversationWork(f.p, task.thread, task.id, 'Tidy the tests.'))
  const snapshot = () => buildPackSnapshot(f.p, true, snapshotMain(f.p, undefined, undefined), snapshotEvents())
  const seen = async () => ({
    deck: (await deckState(f.p)).items.some((item: Row) => item.root === task.root),
    card: snapshot().cards.some((card: Row) => card.id === id),
    task: snapshot().tasks.find((one: Row) => one.id === task.id)!.state,
    chat: conversationTasks(f.p, task.thread).find((one: Row) => one.id === task.id)!.state,
  })
  assert.deepEqual(await seen(), { deck: false, card: false, task: 'running', chat: 'running' })
  await f.settle(Error('No reader.'))
  assert.deepEqual(await seen(), { deck: true, card: true, task: 'waiting_for_input', chat: 'waiting_for_user' })
})
