import { z } from 'zod'

const id = z.string()
const text = z.string()
const time = z.number()
const int = z.number().int()
const flag = z.union([z.literal(0), z.literal(1)])
const loose = z.record(z.string(), z.any())
const maybe = <T extends z.ZodType>(value: T) => value.nullable()
const row = <T extends z.ZodRawShape>(fields: T) => z.strictObject(fields)
const byId = <T extends z.ZodType>(value: T) => z.record(z.string(), value)

const binding = row({ provider: text, model: text, effort: text.optional() })
const groupFormat = row({ id: text, label: text, hint: text })

export const packRow = row({
  id,
  name: text,
  icon: maybe(text),
  paused: maybe(int),
  page_access: maybe(text),
  colorTheme: maybe(text),
  workspace: row({
    homebase: text,
    location: z.enum(['none', 'local', 'server']).optional(),
    repository: text.optional(),
    instructionMode: z.enum(['none', 'inline', 'file']),
    instructionText: text,
    instructionFile: text,
  }),
})

export const agentRow = row({
  id,
  name: text,
  role: text,
  avatar: maybe(text),
  color: maybe(text),
  pattern: text,
  glasses: text,
  portrait_index: int,
  description: text,
  specialties: text,
  ownership: text,
  dayToDay: text,
  denId: maybe(id),
  denName: maybe(text),
  denMission: maybe(text),
  binding: text,
  memory_version: maybe(text),
  working_version: maybe(text),
  chief: z.boolean().optional(),
})

export const removedAgentRow = agentRow
  .pick({
    id: true,
    name: true,
    role: true,
    avatar: true,
    color: true,
    pattern: true,
    glasses: true,
    portrait_index: true,
  })
  .extend({ removed_at: time })

export const threadRow = row({
  id,
  owner: id,
  peer: maybe(id),
  root: maybe(id),
  surface: maybe(z.literal('slack')),
  binding: text,
})

export const eventRow = row({
  id,
  thread: id,
  task: maybe(id),
  author: text,
  kind: text,
  body: loose,
  at: time,
  hidden: flag.optional(),
  hasSources: flag.optional(),
  relay_recorded: flag.optional(),
  teammate_topic: maybe(text).optional(),
  profile_field: maybe(text).optional(),
  watch_observation: flag.optional(),
  watch_action: maybe(text).optional(),
  sent_task: maybe(text).optional(),
  relay_label: maybe(text).optional(),
  relay_audience: maybe(text).optional(),
})

export const taskRow = row({
  id,
  root: id,
  owner: id,
  thread: id,
  parent: maybe(id),
  depth: int,
  state: text,
  input: text,
  started: maybe(time),
  epoch: maybe(int),
  display_title: maybe(text),
  criteria: maybe(text),
  slept: int,
  automaticReview: flag.optional(),
  followUp: flag.optional(),
  sends: z.array(row({ recipient: text, channel: text, text, state: text, at: time })).optional(),
})

export const rootRow = row({
  id,
  objective: text,
  requests: int,
  messages: int,
  ms: z.number(),
  cancelled: int,
  native_turns: int,
  budget_windows: int,
  context_root: maybe(id),
  request_limit: maybe(int),
  read_only_scope: maybe(z.enum(['task', 'workspace'])),
})

export const cardRow = row({ id, task: id, kind: text, scope: loose, state: text, answer: z.any(), version: int })

export const conversationWorkRow = row({
  id,
  thread: id,
  origin: maybe(id),
  wateringHole: flag.optional(),
  assignmentKind: z.enum(['chief', 'alpha']).nullish(),
  title: text,
  displayTitle: maybe(text),
  revision: int,
  appliedRevision: int,
  root: id,
  owner: id,
  agent: text,
  paused: flag,
  state: text,
  result: maybe(id),
  pendingInput: maybe(id),
  errorEvent: maybe(id),
  canRetry: flag,
  unconfirmed: flag,
  updateKind: maybe(text),
  updatePayload: loose,
  activeTool: maybe(text),
  thought: maybe(text),
  thoughts: int,
  deliveryState: maybe(text),
  deliveryDetail: maybe(text),
  ownerSummary: maybe(text),
  ownerSummaryMethod: maybe(text),
  updatedAt: time,
})

export const conversationTurnRow = row({
  id,
  thread: id,
  member: id,
  state: text,
  queued: time,
  diagnostics: maybe(loose),
})

export const liveMessageRow = row({
  id,
  thread: id,
  author: id,
  app: text,
  protocol: int,
  source: maybe(text),
  anchor: maybe(id),
  revision: int,
  updated: time,
  body: loose,
  stableActions: z.boolean().optional(),
  deliveries: z.array(row({ action: text, state: text })).optional(),
})

export const consultationRow = row({
  child: id,
  request: id,
  continuation: maybe(id),
  answer: maybe(id),
  owner_question: maybe(id),
  unavailable: maybe(text),
  member: id,
  background: flag,
  invocation: maybe(id),
})

const receiptTarget = row({ kind: z.enum(['event', 'routine', 'external']), id, thread: id.optional() })

export const packSnapshot = row({
  pack: packRow,
  agents: z.array(agentRow),
  removed: z.array(removedAgentRow),
  threads: z.array(threadRow),
  events: z.array(eventRow),
  eventHistory: byId(id),
  tasks: z.array(taskRow),
  roots: z.array(rootRow),
  cards: z.array(cardRow),
  conversationWork: z.array(conversationWorkRow),
  conversationTurns: z.array(conversationTurnRow),
  liveMessages: z.array(liveMessageRow),
  consultations: z.array(consultationRow),
  syncSeq: int,
  githubActivityVersion: int,
  groupRecipients: z.boolean(),
  agentMentions: z.boolean(),
  designReviewImports: z.boolean(),
  groupNames: z.boolean(),
  hiddenEvents: z.array(id),
  messageReactions: z.array(row({ event: id, emoji: text, device: text })),
  memberInstructions: z.array(row({ member: id, path: text })),
  reports: z.array(row({ id, task: id, version: text, content: text, status: text })),
  switches: z.array(row({ thread: id, binding: maybe(text), grant_ref: maybe(text) })),
  outbox: z.array(row({ id, state: text, tries: int })),
  operations: z.array(row({ id, task: id, kind: text, args: loose, state: text })),
  grants: z.array(row({ ref: text, member: id, scope: text, enabled: int })),
  sidebarOrder: z.array(id),
  nextPortraitIndex: int,
  lastAgentModel: maybe(binding),
  conversationModels: byId(text),
  conversationModes: byId(z.enum(['fast', 'inspect', 'execute'])),
  subscriptionRecovery: byId(row({ primary: binding, chat: z.array(binding), work: z.array(binding) })),
  activeBackups: byId(row({ provider: text, model: text, until: time })).optional(),
  modelPlacement: byId(
    row({
      primary: binding,
      taskClass: text,
      candidates: z.array(binding),
      automaticCandidates: z.boolean(),
      minimumCases: int,
      canaryPercent: int,
      maximumTailRatio: z.number(),
      maximumCostRatio: z.number().optional(),
    }),
  ),
  modelPlacementReceipts: z.array(
    row({
      task: id,
      member: id,
      updated: time,
      primary: binding,
      candidate: binding.optional(),
      taskClass: text,
      decision: z.enum(['baseline', 'canary', 'qualified', 'rollback', 'held']),
      reason: text,
      evaluation: text.optional(),
      evidenceAt: time.optional(),
      failureAt: time.optional(),
      rollbackStarted: z.boolean().optional(),
      fallback: binding.optional(),
    }),
  ),
  workshopNews: int,
  workshop: maybe(
    row({
      dexter: id.optional(),
      thread: id.optional(),
      auditor: id.optional(),
      alpha: id.optional(),
      permissions: row({ member: id, thread: id }).optional(),
    }),
  ),
  resident: row({
    member: id,
    thread: id,
    enabled: z.boolean(),
    checked: maybe(time),
    needsAttention: int,
    incidents: z.array(
      row({
        kind: text,
        subject: text,
        thread: maybe(id),
        state: text,
        detail: text,
        observed: time,
        recovered: maybe(time),
        event: maybe(id),
      }),
    ),
    procedures: z.array(row({ kind: text, document: id })),
  }).optional(),
  inboxUpdates: z.array(
    row({ id, source: text, number: maybe(int), url: maybe(text), title: maybe(text), reviewed: flag }),
  ),
  pendingNotificationItems: z.array(
    row({ id, thread: id, kind: z.enum(['update', 'card', 'approval', 'report', 'review']) }),
  ),
  taskInbox: z.array(
    row({
      watch: id,
      event: int,
      headEvent: maybe(int),
      task: id,
      member: id,
      thread: id,
      url: text,
      title: text,
      head: text,
      previousHead: maybe(text),
      detail: text,
      reason: text,
      at: time,
      priority: z.boolean(),
      deliveredAt: maybe(time),
      outcome: maybe(z.enum(['context', 'superseded'])),
    }),
  ),
  firstAssignments: z.array(
    row({
      member: id,
      revision: text,
      objective: text,
      evidence: z.array(text),
      thread: id,
      task: maybe(id),
      state: maybe(text),
      applicable: int,
    }),
  ),
  issueBatchTasks: z.array(id),
  serialIssues: z.array(
    row({
      batch: id,
      leadThread: id,
      batchState: text,
      lead: text,
      builder: id,
      repository: text,
      slots: int,
      url: text,
      closedAt: maybe(time),
      worker: maybe(id),
      workerThread: maybe(id),
      workerState: maybe(text),
      preflight: maybe(text),
      blocker: maybe(text),
      reviewTask: maybe(id),
      reviewState: maybe(text),
      queueTitle: maybe(text),
      queueState: maybe(text),
      queueDetail: maybe(text),
      queueObserved: maybe(time),
      quietTasks: z.array(id),
      workerReply: maybe(text),
      mergeStatus: maybe(text),
      pr: maybe(text),
      reviewsRequired: z.any(),
      reviewBots: z.any(),
    }),
  ),
  routineChat: row({
    notices: byId(
      row({
        task: id,
        thread: id,
        routine: id,
        outcome: text,
        summary: maybe(text),
        recoveredAt: maybe(time),
        retryState: text.optional(),
        retryAt: time.optional(),
      }),
    ),
    dashboard: maybe(text),
  }),
  githubTriage: row({
    assignments: byId(row({ key: text, event: id, thread: id, state: text, name: text })),
    watches: byId(row({ url: text, name: text, thread: id, number: int })),
  }),
  chatMergeStatuses: byId(
    z.array(
      row({
        url: text,
        number: int,
        state: text,
        monitoring: text,
        base: maybe(text),
        checked: time,
        descriptions: z.array(row({ id: int, text, at: time })),
      }),
    ),
  ),
  orchestration: byId(
    row({
      receipts: z.array(
        row({
          id,
          at: time,
          kind: z.enum(['routine', 'merge', 'reply', 'page']),
          label: text,
          detail: text.optional(),
          anchorEvent: id.optional(),
          sourceEvent: id.optional(),
          target: receiptTarget.optional(),
        }),
      ),
      next: row({
        id,
        label: text,
        due: time.optional(),
        target: receiptTarget.optional(),
        needsOwner: z.boolean().optional(),
      }).optional(),
    }),
  ),
  groups: z.array(row({ id, members: text, title: text })),
  archivedGroups: z.array(row({ id, members: text, archivedAt: time, names: text })),
  groupSettings: z.array(row({ thread: id, format: text, label: text, hint: text, progress: text.optional() })),
  groupFormats: z.array(groupFormat),
  groupAppearance: byId(row({ icon: maybe(text), color: maybe(text) })),
  groupGuests: z.array(
    row({
      id,
      thread: id,
      label: text,
      trust: text,
      disclosure: text,
      state: text,
      name: maybe(text),
      agent: maybe(text),
      source: maybe(text),
      created: time,
      seated: maybe(time),
      seen: maybe(time),
      posts: int,
      status: maybe(text),
    }),
  ),
  councils: z.array(row({ id, name: text, series: id, number: int, title: text, subtitle: text })),
  archivedCouncils: z.array(row({ id, name: text, series: id, number: int, title: text, subtitle: text })),
  councilSettings: byId(row({ subtitle: text, description: text, instructions: text, reportFocus: text, rounds: int })),
  councilIssueOutputs: z.array(
    row({
      session: id,
      repository: text,
      number: int,
      mode: text,
      state: text,
      body: maybe(text),
      comment: maybe(text),
      error: maybe(text),
    }),
  ),
  councilMembers: z.array(row({ council: id, id, kind: text, name: text, lens: text, chair: int, decider: int })),
  councilMurmurs: z.array(row({ session: id, member: id, state: text, text, steps: int, whisper: text.optional() })),
  councilStreams: z.array(row({ thread: id, task: id, member: id, text, thinking: text })),
  councilHearings: z.array(
    row({
      id,
      session: id,
      council: id,
      name: maybe(text),
      state: text,
      closing: int,
      opened: time,
      closed: maybe(time),
      joined: flag,
      status: text,
    }),
  ),
  councilDocket: z.array(
    row({
      id,
      hearing: id,
      n: int,
      kind: text,
      owner: maybe(text),
      title: text,
      detail: maybe(text),
      answer: maybe(text),
      ruling: maybe(text),
      reason: maybe(text),
    }),
  ),
  councilPosts: z.array(row({ session: id, member: id, text, at: time })),
  councilTemperatures: z.array(row({ session: id, member: id, value: z.number(), note: maybe(text), at: time })),
  councilPositions: z.array(row({ session: id, member: id, target: id, finding: int, position: text, reason: text })),
  councilSessions: z.array(
    row({
      id,
      council: id,
      objective: text,
      phase: text,
      round: maybe(int),
      rounds: maybe(int),
      opened: time,
    }),
  ),
  councilTurns: z.array(row({ session: id, member: id, kind: text, state: text })),
  councilAssessments: z.array(row({ session: id, member: id, stance: text, body: loose })),
  councilReports: z.array(row({ id, session: id, version: int, markdown: text, at: time })),
  councilBriefs: z.array(z.looseObject({ report: id })),
  councilArtifacts: z.array(
    row({ id, council: id, name: text, lines: int, pages: maybe(int), event: maybe(id), at: time }),
  ),
})

export const packSnapshotReply = packSnapshot.extend({
  rev: int,
  history: z.literal('list').optional(),
  deploymentMaintenance: z.literal(true).optional(),
})

export const packSyncDelta = row({
  seq: int,
  reset: z.boolean().optional(),
  events: packSnapshot.shape.events.optional(),
  removedEvents: z.array(id).optional(),
  tasks: packSnapshot.shape.tasks.optional(),
  roots: packSnapshot.shape.roots.optional(),
  cards: packSnapshot.shape.cards.optional(),
  conversationWork: packSnapshot.shape.conversationWork.optional(),
  conversationTurns: packSnapshot.shape.conversationTurns.optional(),
  liveMessages: packSnapshot.shape.liveMessages.optional(),
})

export const packHistoryPage = row({
  thread: id,
  events: packSnapshot.shape.events,
  tasks: packSnapshot.shape.tasks,
  roots: packSnapshot.shape.roots,
  conversationWork: packSnapshot.shape.conversationWork,
  liveMessages: packSnapshot.shape.liveMessages,
  historyBefore: maybe(id),
})

export type PackSnapshot = z.infer<typeof packSnapshot>
export type PackSyncDelta = z.infer<typeof packSyncDelta>
export type PackHistoryPage = z.infer<typeof packHistoryPage>
export type SnapshotEvent = z.infer<typeof eventRow>
export type SnapshotTask = z.infer<typeof taskRow>
export type SnapshotRoot = z.infer<typeof rootRow>
export type SnapshotCard = z.infer<typeof cardRow>
export type SnapshotConversationWork = z.infer<typeof conversationWorkRow>
export type SnapshotConversationTurn = z.infer<typeof conversationTurnRow>
export type SnapshotLiveMessage = z.infer<typeof liveMessageRow>
export type PackSnapshotPatch = { base: string; start: number; remove: number; events: SnapshotEvent[] }
export type PackSnapshotView = PackSnapshot & {
  rev?: number
  history?: 'list'
  transcriptVersion?: string
  deploymentMaintenance?: true
  pinnedEvents?: Set<string>
}
