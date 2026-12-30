import { buildInfo } from '../version.ts'
import { settledFor } from '../side-answers.ts'
import { inheritOutside } from '../outside-content.ts'
import { recordTaskInbox, taskInboxAccess } from '../task-inbox.ts'
import { requestFiles } from '../request-files.ts'
import { workBrief, recordBriefAccess, handoffPrompt } from '../work-handoffs.ts'
import { recordDirectorySources } from '../teammate-profile.ts'
import { expiredOutsideDocument, vaultReadable } from '../document-proposals.ts'
import { recordAccess, inheritAccess } from '../toolkit/access.ts'
import { agentPrincipal } from '../toolkit/host.ts'
import { startupMemoryInScope, startupMemoryReadable, startupMemorySources } from '../toolkit/startup-memory.ts'
import {
  activeContextExpired,
  reconcileSources,
  contextExpired,
  sourcesFor,
  rememberSources,
  SourcesChanged,
  type Source,
} from '../source-context.ts'
import type {
  Turn,
  TurnSelection,
  TurnJob,
  TurnWorkspace,
  TurnConversation,
  TurnRequest,
  TurnAccess,
  TurnSession,
  TurnManifest,
  TurnSections,
  TurnContacts,
  TurnPrompt,
  TurnChecks,
} from './plan.ts'

export function trackSources(
  turn: Turn,
  plan: TurnSelection &
    TurnJob &
    TurnWorkspace &
    TurnConversation &
    TurnRequest &
    TurnAccess &
    TurnSession &
    TurnManifest &
    TurnSections &
    TurnContacts &
    TurnPrompt &
    TurnChecks,
  start?: { begun: number; stages: Record<string, number> },
) {
  const { p, t } = turn
  const {
    selectedReply,
    quotedHistory,
    editing,
    followup,
    ops,
    scope,
    replies,
    replyOptions,
    principal,
    chiefConnector,
    path,
    recipientContext,
    workingRevision,
    compatibleSession,
    capacity,
    last,
    segment,
    ch,
    live,
    manifest,
    inputBudget,
    codexSessionScope,
    grouped,
    briefForPeer,
    checkResources,
    taskUpdates,
    availableTeammates,
    document,
    refreshed,
    readSelectedReply,
    workFollowup,
    unavailable,
    contextBudget,
    recalledMemory,
  } = plan
  const { binding } = live
  const answered = settledFor(p, t)
  const historyForAccess = selectedReply ? [...quotedHistory, selectedReply] : quotedHistory
  // Snapshot exactly the contexts eligible for this request before asynchronous native startup.
  const inheritedTasks = editing
    ? followup
      ? [followup.answerTask]
      : []
    : [
        ...historyForAccess
          .filter((e) => !(e.author === 'owner' && e.kind === 'text') && !JSON.parse(e.body).segment)
          .map((e) => e.task),
        ...ops.filter((o) => o.args).map((o) => o.task),
        ...scope.contributions.filter((c) => c.excerpt).map((c) => c.task),
        ...scope.decisions.filter((c) => c.scope || c.answer).map((c) => c.task),
        ...replies.map((r) => r.answerTask),
        ...answered.map((one) => one.task),
      ].filter(Boolean)
  // An agent can discuss a recipient-scoped message with the owner. Its words and
  // later paraphrases are ineligible for automatic briefs addressed to other agents.
  const historySegments = [
    ...new Set([
      ...historyForAccess.map((e) => JSON.parse(e.body).segment).filter(Boolean),
      ...replyOptions.map((reply) => reply.segment),
    ]),
  ]
  const inheritedDeckReview =
    principal.chiefStaff &&
    !chiefConnector &&
    !!p.rows(
      `select 1 from segments where json_extract(manifest,'$.chiefDeckReview')=1
          and (id in (select value from json_each(?)) or task in (select value from json_each(?))) limit 1`,
      JSON.stringify(historySegments),
      JSON.stringify(inheritedTasks),
    ).length
  const recallResources = recalledMemory
    ? [
        'memory.search',
        ...(recalledMemory.sharedSource ? [recalledMemory.sharedSource] : []),
        ...recalledMemory.notes.map((note) => 'memory/' + note.id),
      ]
    : []
  const inheritsMark = (mark: 'heldMessage' | 'privatePeerReply') =>
    p.rows(
      `select 1 from segments where json_extract(manifest,?)=1
          and (id in (select value from json_each(?)) or task in (select value from json_each(?))) limit 1`,
      '$.' + mark,
      JSON.stringify(historySegments),
      JSON.stringify(inheritedTasks),
    ).length > 0
  // Meant for one person, so teammates never receive it.
  const heldMessage =
    path.privateReply ||
    !!recipientContext ||
    replies.some((r) => JSON.parse(r.response).verbatim) ||
    historyForAccess.some((e) => JSON.parse(e.body).forwardedFrom) ||
    inheritsMark('heldMessage')
  const privatePeerReply = heldMessage || inheritsMark('privatePeerReply')
  const inherited = sourcesFor(p, {
    tasks: inheritedTasks,
    contexts: [t.id, ...(workingRevision ? [workingRevision] : []), ...historySegments],
  })
  const priorSources = compatibleSession && !capacity.recoveringContext ? sourcesFor(p, { contexts: [last!.id] }) : []
  const directMemory = recalledMemory ? startupMemorySources(recalledMemory) : []
  const hasMemorySources = [...directMemory, ...inherited, ...priorSources].some((s) => s.id.startsWith('memory/'))
  function recordSegment(native: string | null, file: string | null, resumed: boolean) {
    p.guard(t)
    resumedMemory = resumed
    checkMemory()
    p.tx(() => {
      p.run(
        'insert into segments values(?,?,?,?,?,?,NULL,?)',
        segment,
        ch.id,
        t.id,
        JSON.stringify(binding),
        native,
        file,
        JSON.stringify({
          ...manifest,
          build: buildInfo().commit,
          ...('opened' in plan.attachments && { openedFiles: plan.attachments.opened }),
          promptMeasure: { ...plan.promptMeasure, at: Date.now() },
          toolContext: {
            consult: principal.consultationMembers?.map(({ id }) => id) ?? [],
            handoff: principal.handoffMembers?.map(({ id }) => id) ?? [],
            swarmRole: principal.swarmRole,
          },
          ...(start && {
            startMeasure: {
              stages: start.stages,
              contextMs: Object.values(start.stages).reduce((sum, ms) => sum + ms, 0),
              openedMs: Math.round(performance.now() - start.begun),
            },
          }),
          ...(inputBudget && { inputBudget }),
          ...(recalledMemory && {
            memoryRecall: { added: recalledMemory.notes.length, lookupMs: Math.round(recalledMemory.ms) },
          }),
          ...(native && codexSessionScope && { codexSessionScope }),
          ...((inheritedDeckReview || (resumed && last?.chiefDeckReview)) && {
            chiefDeckReview: true,
            privatePeerReply: true,
          }),
          ...(privatePeerReply || (resumed && last?.privatePeerReply) ? { privatePeerReply: true } : {}),
          ...(heldMessage || (resumed && last?.heldMessage) ? { heldMessage: true } : {}),
        }),
      )
      if (workingRevision) p.run('insert into working_exposures values(?,?)', segment, workingRevision)
      inheritAccess(p, segment, inheritedTasks, [t.id, ...historySegments, ...(resumed && last ? [last.id] : [])])
      if ((grouped || followup?.goalConsultation) && replies.length) {
        const audience = [t.owner, ...replies.map((r) => r.member)]
        recordAccess(p, { ...principal, audience }, new Set(['team.consult']))
      }
      if (briefForPeer) recordBriefAccess(p, principal, briefForPeer)
      inheritOutside(
        p,
        [
          ...(briefForPeer ? [t.parent] : []),
          ...replies.map((reply) => reply.answerTask),
          ...answered.map((one) => one.task),
          ...(resumed && last?.task ? [last.task] : []),
        ],
        t.id,
      )
      if (checkResources.length) recordAccess(p, principal, new Set(checkResources))
      if (recallResources.length) recordAccess(p, principal, new Set(recallResources))
      if (taskUpdates.length) {
        recordTaskInbox(
          p,
          t.id,
          taskUpdates.flatMap((update) => (update.headEvent ? [update.event, update.headEvent] : [update.event])),
          'context',
        )
        recordAccess(p, principal, new Set(taskUpdates.flatMap((update) => [...update.resources])))
      }
      recordDirectorySources(p, principal, availableTeammates)
      if (document || refreshed.length) recordAccess(p, principal, new Set(['vault', 'knowledge.search']))
      rememberSources(p, segment, [
        ...(document ? [document] : []),
        ...inherited,
        ...directMemory,
        ...(resumed ? priorSources : []),
        ...(refreshed as Source[]),
      ])
    })
    checkSources()
  }
  let resumedMemory = false
  function checkMemory(resumed = resumedMemory) {
    if (!hasMemorySources) return
    p.guard(t)
    const current = agentPrincipal(p, t, segment)
    const recorded = p.rows('select 1 from segments where id=?', segment).length > 0
    if (recorded) current.guard()
    if (
      JSON.stringify([...current.audience].sort()) !== JSON.stringify([...principal.audience].sort()) ||
      !startupMemoryReadable(p, current, [...directMemory, ...inherited, ...(resumed ? priorSources : [])], 'active')
    )
      throw Error('Access to saved memory changed during this turn. Retry using the current sources.')
    // Connector follow-ups do not revoke access for the running audience. They
    // do make this reply and native session ineligible for a future prompt.
    if (recorded && !startupMemoryInScope(p, current))
      p.run("update segments set manifest=json_set(manifest,'$.memoryRecallRetired',1) where id=?", segment)
  }
  function checkSources() {
    checkMemory()
    reconcileSources(p)
    if (selectedReply && readSelectedReply()?.body !== selectedReply.body)
      throw Error('Access to the selected chat message changed during this turn. Retry using the available evidence.')
    if (!taskInboxAccess(p, taskUpdates, principal.audience))
      throw Error('Access to a GitHub watch changed. Retry to use the available evidence.')
    if (briefForPeer) {
      const current = workBrief(p, t.id)
      if (!current || handoffPrompt(current) !== handoffPrompt(briefForPeer))
        throw new SourcesChanged('Handoff evidence changed. Retry to use its current sources.')
      const shown = briefForPeer.ownerFiles?.files ?? []
      const held = shown.length ? requestFiles(p, t.id, true).files : []
      if (shown.some((file) => !held.some(({ event }) => event === file.event)))
        throw new SourcesChanged('A file on this assignment was withdrawn. Retry to continue without it.')
    }
    if ((grouped || workFollowup) && replies.some((r) => unavailable(r)))
      throw new SourcesChanged('Specialist evidence changed during this turn. Retry to use the available replies.')
    if (
      (document && !vaultReadable(p, principal.audience)) ||
      (editing && document
        ? expiredOutsideDocument(p, segment, document.id)
        : hasMemorySources
          ? activeContextExpired(p, segment)
          : contextExpired(p, segment))
    )
      throw new SourcesChanged(
        'Access to shared knowledge or its evidence changed during this turn. Retry using the current sources.',
      )
  }

  if (capacity.recoveringContext)
    principal.contextSection = (name) => {
      checkSources()
      return contextBudget.sections.get(name)?.()
    }

  return { inherited, priorSources, recordSegment, checkSources, hasMemorySources }
}
