import { heldForLesson } from './taught-lessons.ts'
import { recordStop } from './watch-stops.ts'
import { noteMessageStarts } from './message-starts.ts'
import { heldRepairs } from './side-holds.ts'
import { holdsApprovedMerge } from './apps/merge-queue.ts'
import { changing, waitedLongEnough } from './repair-places.ts'
import { agentsHeldByChecks, checksPerAgent } from './watch-places.ts'
import { bindingSchema } from './binding.ts'
import { checkOverrule,continueWithAnswer,moveQuestions,postNextQuestion,queueQuestion,readAnswers,reopenUnsettled,unsettledState } from './open-questions.ts'
import { releaseOrphanSwarmWaits } from './swarm-state.ts'
import { readLeadUpdates } from './lead-brief.ts'
import { jobToolAllowance,jobToolkitCalls } from './job-budget-renewals.ts'
import { applyMigrations } from './migrations.ts'
import { applyLegacySchema } from './legacy-schema.ts'
import { packTemplate } from './pack-template.ts'
import { recoverInterruptedWork,recoverNotes } from './pack-recovery.ts'
import { claimOwnerGoalWakes,goalForTask,recoverOwnerGoalWaits,signalOwnerGoal } from './durable-goals.ts'
import { requestedReadOnlyScope } from './read-only.ts'
import { nativeXHandoffIntent,requestsNativeX } from './x-dm-intent.ts'
import { connectedMessageIntent,connectedScheduleIntent } from './connected-message.ts'
import { assertCouncilActive } from './council-settings.ts'
import type { CopiedChatQuote } from './issue-chat-context.ts'
import { pruneSyncLog } from './sync-feed.ts'
import { councilRecipients,isCouncil } from './council.ts'
import { withoutTagMarks, type AgentMention } from './mention-text.ts'
import { assertGroupActive,directMention,groupFormat,startRound,startsRound } from './group-room.ts'
import { assignmentDisplayTitle } from './assignment-title.ts'
import { claimConversationWork,conversationHasUnconfirmedEffects,finishConversationWork,obsoleteConversationAttempt,switchWaitingConversationWork } from './conversation-work.ts'
import { issueBuildLimit } from './issue-batches.ts'
import { wakeCompletedBuildReview } from './issue-autonomy.ts'
import { builderQuestionLead } from './issue-builder-view.ts'
import { issueBuildsConflict } from './issue-build-scope.ts'
import { contextExpiredFunction,expiredTaskFunction } from './source-context.ts'
import { requestsPublishedReview } from './pr-review-handoff.ts'
import { managedPRWaitSchema } from './apps/managed-pr-wait.ts'
import { captureHandoff,recordWorkReply } from './work-handoffs.ts'
import { publicIssueHandoffAllowed } from './public-issue-handoff.ts'
import { modelReviewStillAuthorized } from './workshop/model-finding.ts'
import { addressesPermissionsResident } from './workshop/permissions-cases.ts'
import { pressGrantCard } from './authority/grant.ts'
import { resumeAfterConsultations,settleWaitingTeams } from './parallel-consultations.ts'
import { forgetRefusals } from './refused-assignment.ts'
import {
requestedDocument
} from './document-proposals.ts'
import { inheritAccess } from './toolkit/access.ts'
import { staleRoutineTick } from './chat-routines.ts'
import { wakeReleaseGoalFromTeammate } from './release-goals.ts'
import {
chooseMessage,
holdRequest,
reminderRecipient,
messageText,
messageSender,
recallLabel,
} from './held-message.ts'
import {
relayPermission,
asksForRelay,
deferredDelivery,
type RelayPermission,
} from './relay-memory.ts'
import {
consultation,
pacedPackMessage,
requestsPersonSuggestion,
requestsLibrarian,
ownerCommandText,
addressedQuestion,
addressedAlternatives,
addressedSpecialists,
teammateQuestion,
type Teammate,
teammatePreference,
relevantPreference,
requestsGroupCheckIn,
} from './consultation.ts'
import { reinstateUnknownWrites } from './unknown-writes.ts'
import { canSendTeamNote } from './team-messages.ts'
import {
sourcesFor,
rememberSources,
reconcileSources,
taskExpired
} from './source-context.ts'
import { workingCommand } from './working-note.ts'
import {
profileDeclarations
} from './profile-facts.ts'
import { notebook } from './private-memory.ts'
import { SemanticIndex } from './semantic.ts'
import { Knowledge } from './knowledge.ts'
import { lookupPeople,personFactStatement,xPersonRequest } from './people.ts'
import { DatabaseSync,type SQLInputValue } from 'node:sqlite'
import { randomUUID as uuid,createHash } from 'node:crypto'
import {
constants,
copyFileSync,
mkdirSync,
writeFileSync,readdirSync,
lstatSync,
linkSync,
unlinkSync,
existsSync,
realpathSync
} from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { packEnvelope as envelope,type PackEnvelope as Envelope } from './pack-envelope.ts'
import { observeSleep,sleepGapsAfter } from './awake-clock.ts'
import { sideOfRoot } from './side-origin.ts'
import { parentCancelled } from './side-sessions.ts'
type Row = Record<string, any>
export class JobBudgetError extends Error {
  constructor(reached?: string) {
    super(['This task reached its model-call or runtime budget.', reached, 'Continue it with a fresh allowance.'].filter(Boolean).join(' '))
  }
}
export const limits = {
  global: 12,
  pack: 8,
  membership: 1,
  children: 8,
  depth: 12,
  messages: 40,
  requests: 24,
  clarifications: 2,
  reviews: 2,
  retries: 2,
  computeMs: 3600000,
  // Running at once, and open at once, for one agent.
  sideSessions: 5,
  openSideSessions: 20,
  // Places in a Pack that side sessions leave free, so what the owner writes can start.
  ownerPlaces: 2,
  // Oracle jobs running at once for one Pack. They count toward the Pack's own places.
  oracle: 2,
}
export { bindingSchema }
export const digest = (data: string | Buffer) =>
  createHash('sha256').update(data).digest('hex')
export const uid = (s: string) => z.uuid().parse(s)
const now = () => Date.now()
const slowSqlMs = Number(process.env.WOLFPACK_SLOW_SQL_MS ?? 50) || 0
const slowSqlLimit = 200
const packMaintenanceMs = 30 * 60_000
type SlowSql = { sql: string, count: number, totalMs: number, maxMs: number, lastAt: number, plan: string[] }
const slowSql = new Map<string, SlowSql>()
export function slowQueries(limit = 20) {
  return [...slowSql.values()].sort((a, b) => b.totalMs - a.totalMs).slice(0, limit)
    .map(s => ({ ...s, totalMs: Math.round(s.totalMs), maxMs: Math.round(s.maxMs) }))
}
function recordSlowSql(db: DatabaseSync, q: string, args: SQLInputValue[], ms: number) {
  const sql = q.replace(/\s+/g, ' ').trim().slice(0, 300)
  let entry = slowSql.get(sql)
  if (!entry) {
    if (slowSql.size >= slowSqlLimit) {
      const least = [...slowSql.values()].reduce((a, b) => a.totalMs <= b.totalMs ? a : b)
      slowSql.delete(least.sql)
    }
    let plan: string[] = []
    try { plan = db.prepare('explain query plan ' + q).all(...args).map(r => String(r.detail)) } catch {}
    entry = { sql, count: 0, totalMs: 0, maxMs: 0, lastAt: 0, plan }
    slowSql.set(sql, entry)
  }
  entry.count++
  entry.totalMs += ms
  entry.maxMs = Math.max(entry.maxMs, ms)
  entry.lastAt = Date.now()
  if (entry.count === 1 || entry.count % 100 === 0)
    process.stderr.write(JSON.stringify({ event: 'sql.slow', ms: Math.round(ms), count: entry.count, sql, plan: entry.plan }) + '\n')
}
function timedSql<T>(db: DatabaseSync, q: string, args: SQLInputValue[], run: () => T): T {
  if (!slowSqlMs) return run()
  const start = performance.now()
  try { return run() } finally {
    const ms = performance.now() - start
    if (ms >= slowSqlMs) recordSlowSql(db, q, args, ms)
  }
}

export class Pack {
  id: string
  dir: string
  semantic: SemanticIndex
  knowledge: Knowledge
  db: DatabaseSync
  operatorSend?: string
  sleepSeq = observeSleep()
  /** Running checks that an agent started beside its first one. They don't count toward the Pack's places. */
  private extraChecks = new Set<string>()
  constructor(base: string, id: string, name?: string) {
    this.id = uid(id)
    this.dir = join(base, id)
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    if (
      lstatSync(this.dir).isSymbolicLink() ||
      realpathSync(this.dir) !== join(realpathSync(base), id)
    )
      throw Error('Invalid Pack directory')
    const state = join(this.dir, 'state.sqlite'), template = packTemplate()
    if (template && !existsSync(state)) copyFileSync(template, state, constants.COPYFILE_EXCL)
    this.db = new DatabaseSync(state)
    this.db.function('issue_builds_conflict', { deterministic:true }, (lane,scope,activeLane,activeScope) =>
      Number(issueBuildsConflict(lane as string | null,scope as string | null,activeLane as string | null,activeScope as string | null)))
    this.db.function('expired_task', expiredTaskFunction(this.db))
    this.db.function('context_expired', contextExpiredFunction(this.db))
    this.db.exec(
      // SQLite waits synchronously for a short-lived writer before returning SQLITE_BUSY.
      'PRAGMA busy_timeout=500;PRAGMA foreign_keys=ON;PRAGMA journal_mode=WAL;PRAGMA journal_size_limit=16777216;' +
      'PRAGMA synchronous=NORMAL;PRAGMA mmap_size=268435456;PRAGMA cache_size=-32768;PRAGMA temp_store=MEMORY',
    )
    setInterval(() => this.maintain(), packMaintenanceMs).unref()
    applyLegacySchema(this)
    applyMigrations(this)
    recoverInterruptedWork(this, name)
    this.knowledge = new Knowledge(this)
    managedPRWaitSchema(this)
    this.semantic = new SemanticIndex(this)
    recoverNotes(this)
  }
  maintain() {
    try { pruneSyncLog(this) } catch {}
    try {
      const free = Number(this.db.prepare('pragma freelist_count').get()!.freelist_count)
      if (free > 2048 && Number(this.db.prepare('pragma auto_vacuum').get()!.auto_vacuum) === 2)
        this.db.exec('PRAGMA incremental_vacuum(16384)')
    } catch {}
    try { this.db.exec('PRAGMA optimize;PRAGMA wal_checkpoint(PASSIVE)') } catch {}
  }
  rows(q: string, ...args: SQLInputValue[]): Row[] {
    return timedSql(this.db, q, args, () => this.db.prepare(q).all(...args))
  }
  one(q: string, ...args: SQLInputValue[]): Row {
    const r = timedSql(this.db, q, args, () => this.db.prepare(q).get(...args))
    if (!r) throw Error('This record is unavailable in the selected Pack')
    return r
  }
  run(q: string, ...args: SQLInputValue[]) {
    return timedSql(this.db, q, args, () => this.db.prepare(q).run(...args))
  }
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  event(
    thread: string,
    task: string | null,
    author: string,
    kind: string,
    body: unknown,
    id: string = uuid(),
  ) {
    const operator = this.operatorSend && author === 'owner' && kind === 'text' && body && typeof body === 'object'
      ? { lane: 'operator', operator: this.operatorSend } : undefined
    this.run(
      'insert into events values(?,?,?,?,?,?,?)',
      id,
      thread,
      task,
      author,
      kind,
      JSON.stringify(operator ? { ...(body as Record<string, unknown>), ...operator } : body),
      now(),
    )
    return id
  }
  relayAudience(member: string, permission: RelayPermission) {
    const { audience, namedOnly } = permission
    if (
      !audience ||
      (!namedOnly && ['the pack', 'my pack', 'this pack'].includes(audience))
    )
      return null
    const matches = this.rows('select id,name from roster_agents').filter(
      (a) => a.name.toLowerCase() === audience.toLowerCase(),
    )
    if (matches.length !== 1 || matches[0].id === member)
      throw Error(
        'Name one other agent in this Pack who may ask for the message.',
      )
    return matches[0]
  }
  // The owner event, membership grant and visible receipt commit in the same transaction.
  saveRelay(
    member: string,
    thread: string,
    source: string,
    task: string | null,
    entry: RelayPermission,
    audience: Row | null,
  ) {
    if (
      this.rows('select 1 from relay_decisions where source=?', source).length
    )
      return
    this.run('insert into relay_decisions values(?)', source)
    this.run(
      'delete from owner_relays where member=? and label=? and (? is null or audience is null or audience=?)',
      member,
      entry.label,
      audience?.id ?? null,
      audience?.id ?? null,
    )
    if (entry.text !== undefined)
      this.run(
        'insert into owner_relays values(?,?,?,?,?)',
        member,
        entry.label,
        audience?.id ?? null,
        entry.text,
        source,
      )
    this.event(thread, task, member, 'text', {
      relayReceipt: source,
      text:
        entry.text === undefined
          ? 'Stopped sharing the ' + entry.label + '.'
          : 'I’ll keep the ' +
            entry.label +
            ' here until ' +
            (audience?.name ?? 'a Pack teammate') +
            ' asks for it.',
    })
  }
  recoverRelay(thread: string, source: string, expected: string) {
    const e = this.one(
      `select e.body,h.owner,a.name from events e join active_threads h on h.id=e.thread join active_agents a on a.id=h.owner
      where e.id=? and e.thread=? and e.author='owner' and e.kind='text' and h.peer is null and not exists(select 1 from groups where id=h.id)`,
      source,
      thread,
    )
    if (
      this.rows('select 1 from relay_decisions where source=?', source).length
    )
      return
    const entry = relayPermission(JSON.parse(e.body).text, e.name)
    if (!entry?.namedOnly || !entry.text)
      throw Error('This message has no named, conditional reply to save.')
    const audience = this.relayAudience(e.owner, entry)
    if (!audience || audience.id !== expected)
      throw Error('The named agent changed. Check the current Pack roster.')
    if (
      this.rows(
        'select 1 from owner_relays where member=? and label=? and (audience=? or audience is null)',
        e.owner,
        entry.label,
        expected,
      ).length
    )
      throw Error(
        'There is already a saved reply for this request. Send a new instruction to replace it.',
      )
    this.saveRelay(e.owner, thread, source, null, entry, audience)
  }
  saveProfileFact(
    member: string,
    source: string,
    fact: { field: string; value: string },
  ) {
    this.run(
      'insert into profile_facts(member,field,value,source) values(?,?,?,?) on conflict(member,field) do update set value=excluded.value,source=excluded.source',
      member,
      fact.field,
      fact.value,
      source,
    )
  }
  profileFacts(member: string, question: string) {
    const terms = (text: string) =>
      text
        .toLowerCase()
        .replace(/\bfav(?:e|ourite)?\b/g, 'favorite')
        .match(/[\p{L}\p{N}]{2,}/gu) ?? []
    const words = new Set(
      terms(question).filter(
        (word) =>
          !/^(?:your|you|his|her|their|its|our|the|for|and|with|from|that|this|what|how|do|is|are|to|of|in|an|would|could|please|share)$/u.test(
            word,
          ),
      ),
    )
    const matches = (text: string) =>
      [...new Set(terms(text))].filter((word) => words.has(word)).length
    const facts = this.rows(
      'select field,value,source from profile_facts where member=? order by (select rowid from events where id=source) desc',
      member,
    )
    // Put topical fields first; keep a bounded part of the agent's own public
    // profile available for questions phrased with entirely different words.
    return facts
      .map((fact) => ({
        fact,
        score: matches(fact.field) * 3 + matches(fact.value),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .map(({ fact }) => fact)
  }
  rememberOwnerContext(member: string, name: string, source: string, text: string) {
    if (this.operatorSend || this.rows("select 1 from events where id=? and json_extract(body,'$.lane')='operator'", source).length) return
    this.rememberPreference(member,source,text)
    for (const fact of profileDeclarations(text,name)) this.saveProfileFact(member,source,fact)
  }
  rememberPreference(member: string, source: string, text: string) {
    const preference = teammatePreference(text)
    if (preference)
      this.run(
        'insert into teammate_preferences values(?,?,?,?) on conflict(member,topic) do update set rule=excluded.rule,source=excluded.source',
        member,
        preference.topic,
        preference.rule,
        source,
      )
  }
  guidance(member: string, question: string) {
    return this.rows(
      'select topic,rule from teammate_preferences where member=? order by rowid desc',
      member,
    )
      .filter((p) => relevantPreference(p.topic, question))
      .slice(0, 4)
      .map((p) => p.rule)
  }
  // Backfilled exchanges already delivered their answer. Only the owner can start
  // a new follow-up for them. Repeated clicks and process restarts reuse that task.
  followUp(child: string, thread: string) {
    const c = this.one(
      `select c.*,e.thread,e.body,e.task lead,t.root,h.owner from consultations c join events e on e.id=c.request join active_threads h on h.id=e.thread join tasks t on t.id=c.child join active_threads pair on pair.id=t.thread join roots r on r.id=t.root where c.child=? and e.thread=? and c.answer is not null and r.cancelled=0`,
      child,
      thread,
    )
    if (c.continuation) {
      // Older builds completed this task by copying the peer answer into the owner's chat.
      // Only an explicit owner click can replace that shortcut with a model continuation.
      const forwarded = this.rows(
        `select 1 from events f join events ans on ans.id=? join tasks t on t.id=f.task
         where f.thread=? and f.task=? and f.author=? and f.kind='text' and t.state='completed'
         and json_extract(f.body,'$.forwardedFrom')=ans.author and json_extract(f.body,'$.source')=ans.id`,
        c.answer,
        thread,
        c.continuation,
        c.owner,
      )
      if (!forwarded.length) return c.continuation
    }
    const id = this.task(c.root, c.owner, c.thread, JSON.parse(c.body).text)
    this.run('update consultations set continuation=? where child=?', id, child)
    if (this.rows("select 1 from tasks where id=? and state='completed'", c.lead).length) moveQuestions(this, c.lead, id)
    return id
  }
  relayFor(member: string, requester: string, question: string) {
    this.one('select id from active_agents where id=?', requester)
    const name = this.one(
      'select name from active_agents where id=?',
      member,
    ).name
    const requested =
      /\b(?:messages?|notes?|lines?|phrases?)\b/iu.test(question) &&
      !messageSender(question)
        ? recallLabel(question)
        : undefined
    const matches = this.rows(
      'select label,payload from owner_relays where member=? and (audience is null or audience=?)',
      member,
      requester,
    ).filter(
      (entry) =>
        entry.label === requested || asksForRelay(question, entry.label, name),
    )
    if (matches.length === 1) return String(matches[0].payload)
  }
  checkAgentName(name: string, except = '') {
    if (
      this.rows('select id,name from active_agents where id!=?', except).some(
        (a) => a.name.toLowerCase() === name.toLowerCase(),
      )
    )
      throw Error('An agent in this Pack already uses that name.')
  }
  showMessage(thread: string, id: string, visible: boolean) {
    this.one(
      "select e.id from events e join active_threads h on h.id=e.thread where e.thread=? and e.id=? and e.kind='text'",
      thread,
      id,
    )
    if (visible) this.run('delete from hidden_messages where event=?', id)
    else this.run('insert or ignore into hidden_messages(event) values(?)', id)
  }
  agent(
    name: string,
    role: string,
    avatar: string,
    binding: z.infer<typeof bindingSchema>,
    memory = '',
  ) {
    const id = uuid(),
      thread = uuid()
    this.checkAgentName(name)
    this.run(
      'insert into agents(id,name,role,avatar,memory,binding,peer) values(?,?,?,?,?,?,NULL)',
      id,
      name,
      role,
      avatar,
      memory,
      JSON.stringify(bindingSchema.parse(binding)),
    )
    this.run(
      'insert into threads(id,owner,binding) values(?,?,?)',
      thread,
      id,
      JSON.stringify(binding),
    )
    return thread
  }
  task(
    root: string,
    owner: string,
    thread: string,
    input: string,
    state = 'queued',
    parent: string | null = null,
    childLimit: number = limits.children,
    id: string = uuid(),
  ) {
    this.one('select id from active_agents where id=?', owner)
    this.one('select id from active_threads where id=?', thread)
    const job = this.one('select * from roots where id=?', root)
    if (job.cancelled) throw Error('This job has stopped. Start a new task.')
    if (!parent && !job.read_only_scope) {
      const scope = requestedReadOnlyScope(job.objective)
      if (scope) this.run('update roots set read_only_scope=? where id=? and read_only_scope is null', scope, root)
    }
    let depth = 0
    if (parent) {
      const p = this.one(
        'select * from tasks where id=? and root=?',
        parent,
        root,
      )
      depth = p.depth + 1
      if (
        depth > limits.depth ||
        this.one('select count(*) as n from tasks where parent=?', parent).n >=
          childLimit
      )
        throw Error('Delegation limit reached')
      if (
        this.rows(
          'with recursive chain(id,owner,parent) as (select id,owner,parent from tasks where id=? union all select t.id,t.owner,t.parent from tasks t join chain c on t.id=c.parent) select id from chain where owner=?',
          parent,
          owner,
        ).length
      )
        throw Error('Delegation cycle')
    }
    this.run(
      'insert into tasks(id,root,owner,thread,parent,depth,state,input,criteria,started,epoch,display_title) values(?,?,?,?,?,?,?,?,?,NULL,0,?)',
      id,
      root,
      owner,
      thread,
      parent,
      depth,
      state,
      input,
      parent
        ? 'Return a bounded recommendation with reasoning'
        : 'Answer the owner’s instruction',
      assignmentDisplayTitle(input),
    )
    return id
  }
  retry(id: string, ownerRetry = false): string | undefined {
    if (!this.db.isTransaction) return this.tx(()=>this.retry(id,ownerRetry))
    const t = this.one(
      "select t.*,h.peer,a.name from tasks t join active_threads h on h.id=t.thread join agents a on a.id=t.owner join roots r on r.id=t.root where t.id=? and r.cancelled=0 and t.state in ('interrupted','blocked')",
      id,
    )
    const stale = staleRoutineTick(this,id)
    if (stale) throw Error(stale+' Ask again if you still need it.')
    const paced = this.rows(`select o.id,o.body,o.state from team_message_batches b join outbox o on o.id=b.latest where b.task=?`,id)[0]
    if (paced) {
      const note = envelope.parse(JSON.parse(paced.body))
      if (paced.state === 'cancelled' || note.expires <= now() || !canSendTeamNote(this,note.from,note.to))
        throw Error('This Pack message can no longer be delivered.')
      if (paced.state !== 'persisted') this.run("update outbox set state='queued',tries=0,next=0 where id=?",paced.id)
      this.run("update tasks set state='waiting_for_teammate' where id=?",id)
      return id
    }
    if (this.rows(`select 1 from issue_build_tasks b join issue_batch_items i on i.worker=b.task
      where b.task=? and i.closed_at is not null
        and not exists(select 1 from issue_batch_items open where open.worker=b.task and open.closed_at is null)`,id).length)
      throw Error('GitHub confirmed this issue is closed. Wait for the backlog to verify a reopening before resuming.')
    if (this.rows('select 1 from consultations where child=? and unavailable is not null', id).length)
      throw Error('This specialist consultation has closed. Start a new request.')
    if (
      this.rows(
        `select 1 from consultations c where continuation=? and answer is null and unavailable is null
          and not exists(select 1 from background_assignments b where b.child=c.child and b.lead=c.continuation)`,
        id,
      ).length
    )
      throw Error('The teammate has not returned an answer yet.')
    forgetRefusals(this, id)
    if (
      this.rows("select 1 from operations where task=? and state='unknown'", id).length ||
      ((goalForTask(this,id) || this.rows('select 1 from conversation_work where task=?', id).length) &&
        conversationHasUnconfirmedEffects(this, t.root))
    ) throw Error('Reconcile unconfirmed actions before retrying.')
    const previousError = this.rows("select body from events where task=? and kind='error' order by rowid desc limit 1", id)[0]
    const reason = previousError && JSON.parse(previousError.body)
    const modelStopped = reason?.budgetLimit || reason?.text === 'Root job budget exhausted'
    const privateTask = !!this.rows(`select 1 from active_threads h where h.id=? and h.owner=? and h.peer is null
      and (h.id in (select id from app_threads) or h.id in (select thread from side_sessions))
      and not exists(select 1 from groups where id=h.id)
      and not exists(select 1 from issue_build_tasks where task=?)`,t.thread,t.owner,id).length && !t.parent
    if (privateTask) {
      const root = this.one('select * from roots where id=?',t.root)
      const allowance = jobToolAllowance(this,t.root)
      const toolsExhausted = jobToolkitCalls(this,t.root,allowance) >= this.one('select budget from kit_settings').budget
      const modelExhausted = root.request_limit!==null && root.requests>=root.budget_windows*root.request_limit
        || root.ms>=root.budget_windows*limits.computeMs
      const currentModelStop = modelStopped && reason.budgetEpoch===t.epoch
      if (toolsExhausted || modelExhausted || currentModelStop) {
        if (!ownerRetry) throw Error('Only the owner can Continue this private task with a fresh allowance.')
        if (conversationHasUnconfirmedEffects(this,t.root)) throw Error('Reconcile unconfirmed actions before renewing the allowance.')
        if (this.rows("select 1 from tasks where root=? and state='running' limit 1",t.root).length)
          throw Error('Wait for the other active work on this job before renewing its allowance.')
        this.run('insert into job_budget_renewals values(?,?,?,?,?,?,?)',t.root,allowance+1,id,t.epoch,Date.now(),root.ms,root.requests)
        // If only Toolkit is exhausted, keep the already usable model allowance.
        // Never stack unused model windows through repeated Toolkit exhaustion.
        if (modelExhausted || currentModelStop)
          this.run('update roots set ms=min(ms,budget_windows*?),budget_windows=budget_windows+1 where id=?',limits.computeMs,t.root)
      }
    } else if (modelStopped) {
      // A suspended Mac can return after the whole window has expired. Charge
      // at most that window so one retry grants one usable window.
      this.run(`update roots set ms=min(ms,budget_windows*?),budget_windows=budget_windows+1
        where id=? and (requests>=budget_windows*request_limit-1 or ms>=budget_windows*?)`,limits.computeMs,t.root,limits.computeMs)
    }
    // A previously unstarted owner turn can use the current host router on retry.
    // Once a model, child or operation has started, keep that task's own recovery path.
    const request =
      !reason?.providerLimit && !t.peer &&
      this.rows(
        `select e.id from events e where e.task=? and e.kind='text' and e.author='owner' and json_extract(e.body,'$.workingRequest') is null and json_extract(e.body,'$.firstAssignment') is null and json_extract(e.body,'$.connectedOwner') is null and json_extract(e.body,'$.connectedScheduleOwner') is null and json_extract(e.body,'$.personRequest') is null and json_extract(e.body,'$.teammateAlternatives') is null and json_extract(e.body,'$.text')=?
      and not exists(select 1 from groups where id=e.thread) and not exists(select 1 from events upload where upload.task=e.task and upload.kind='upload') and not exists(select 1 from segments where task=e.task)
      and not exists(select 1 from tasks child where child.parent=e.task) and not exists(select 1 from operations where task=e.task)
      and not exists(select 1 from consultations where continuation=e.task) and not exists(select 1 from message_handoffs where task=e.task)`,
        id,
        t.input,
      )[0]
    if (request && !goalForTask(this,id) && !this.personalLibrarianRequest(t.thread,t.input,t.name,!!this.rows("select 1 from events where task=? and author='owner' and json_extract(body,'$.slackOwnerDM')=1",id).length)) {
      const ask = consultation(
        t.input,
        this.rows('select id,name from roster_agents') as {
          id: string
          name: string
        }[],
        t.name,
      )
      if (ask) {
        let sourceTask: string | undefined
        const child = this.consult(
          t,
          ask.target.id,
          request.id,
          addressedQuestion(ask, () =>
            this.consultationContext(t.thread, t.root, t.owner, ask.target.id, (id) => {
              sourceTask = id
            }),
          ),
        )
        if (sourceTask) inheritAccess(this, child, [sourceTask])
        if (sourceTask)
          rememberSources(
            this,
            child,
            sourcesFor(this, { tasks: [sourceTask] }),
          )
        this.run("update tasks set state='waiting_for_teammate' where id=?", id)
        return
      }
    }
    this.run("update tasks set state='queued' where id=?", id)
  }
  recordHandoff(
    id: string,
    recipient: string,
    kind: string,
    ownerOnly: boolean,
  ) {
    let label = kind === 'message' ? 'message 1' : kind
    for (
      let n = 2;
      this.rows(
        "select 1 from message_handoffs h join tasks t on t.id=h.task where h.recipient=? and h.label=? and t.state!='cancelled'",
        recipient,
        label,
      ).length;
      n++
    )
      label = kind + ' ' + n
    this.run(
      'insert into message_handoffs(task,recipient,label,owner_only) values(?,?,?,?)',
      id,
      recipient,
      label,
      Number(ownerOnly),
    )
  }
  sendHeldMessage(t: Row, request: string, text: string) {
    const h = this.one(
      'select * from message_handoffs where task=? and child is null',
      t.id,
    )
    const recipient = this.one(
      'select * from active_agents where id=?',
      h.recipient,
    )
    if (
      this.rows('select 1 from generated_handoffs where task=?', t.id).length &&
      this.rows(
        "select 1 from kit_disabled where tool='team.leave_message' union all select 1 from kit_denials where resource='team.leave_message' and member in (?,?)",
        t.owner,
        recipient.id,
      ).length
    )
      throw Error(
        'Message delivery was disabled before the handoff. Check Toolkit permissions.',
      )
    const payload = messageText(text)
    const child = this.assign(
      t,
      recipient,
      request,
      'Please keep this for our owner as “' + h.label + '”.\n\n' + payload,
      'Save the exact message for the owner in this Pack.',
      { label: h.label, payload },
    )
    this.run('update message_handoffs set child=? where task=?', child, t.id)
    if (t.state === 'running') this.finish(t, 'waiting_for_teammate')
    else
      this.run("update tasks set state='waiting_for_teammate' where id=?", t.id)
    return child
  }
  captureOwnerQuestion(child: string, request: string, recipient: string) {
    const record = this.rows(
      "select e.body,a.name from events e join threads h on h.id=e.thread join agents a on a.id=h.owner where e.id=? and e.author='owner' and e.kind='text'",
      request,
    )[0]
    if (!record) return
    const roster = this.rows('select id,name from roster_agents') as {
      id: string
      name: string
    }[]
    let addressed
    try {
      addressed = consultation(
        JSON.parse(record.body).text,
        roster,
        record.name,
      )
    } catch {
      return
    }
    if (addressed?.target.id !== recipient || !addressed.question) return
    this.run(
      'update consultations set owner_question=? where child=?',
      teammateQuestion(addressed, () => ''),
      child,
    )
  }
  ownerRequestedHeldReply(child: string, recipient: string) {
    const row = this.rows(
      'select c.owner_question from consultations c join tasks t on t.id=c.child where c.child=? and t.owner=?',
      child,
      recipient,
    )[0]
    if (row?.owner_question)
      return this.savedReply(recipient, row.owner_question, true)
  }
  savedReply(member: string, question: string, viaTeammate = false) {
    const messages = this.rows(
      'select h.label,h.owner_only,m.payload,a.name,sender.name sender from held_messages m join message_handoffs h on h.child=m.child join active_agents a on a.id=h.recipient join tasks t on t.id=h.task join agents sender on sender.id=t.owner where h.recipient=? and (?=0 or h.owner_only=0) order by m.rowid desc',
      member,
      Number(viaTeammate),
    )
    if (!messages.length) return
    question = ownerCommandText(question, messages[0].name)
    const from = messageSender(question)
    const eligible = from
      ? messages.filter((m) => m.sender.toLowerCase() === from)
      : messages
    const lookup = from
      ? question.replace(/\s+from [\p{L}][\p{L} .'-]{0,52}[.?!]*$/iu, '')
      : question
    const label = recallLabel(lookup)
    let matches =
      label === 'message'
        ? eligible
        : eligible.filter(
            (m) => m.label === label || asksForRelay(lookup, m.label, m.name),
          )
    // An invented surprise may be filed as a note, a line, or a secret. The
    // owner can ask for it by any generic name; explicit labels stay exact.
    if (!viaTeammate && !matches.length && label && /^(?:secret|surprise|note|line|phrase)$/.test(label))
      matches = eligible.filter(m => m.owner_only)
    if (matches.length === 1) return matches[0].payload
    if (matches.length > 1)
      return (
        'Which saved message do you mean? I have ' +
        matches.map((m) => '“' + m.label + '”').join(', ') +
        '.'
      )
  }
  consultationContext(
    thread: string,
    root: string,
    owner: string,
    reader: string,
    onReply?: (task: string) => void,
  ) {
    reconcileSources(this)
    const recent = this.rows(
      `select e.task,e.body,(select case when count(*)=1 then max(c.answer) end from consultations c where c.request=e.id) answer,exists(select 1 from relay_decisions rd where rd.source=e.id) as relay_recorded from events e join tasks t on e.task=t.id
      where e.thread=? and t.root in (select id from conversation_roots_view where context=(select context from conversation_roots_view where id=?)) and e.author='owner' and e.kind='text'
      and json_extract(e.body,'$.workingRequest') is null and not exists(select 1 from working_writes w where w.task=e.task) and not exists(select 1 from consultations c where c.request=e.id and c.answer is null and c.unavailable is null) order by e.rowid desc limit 8`,
      thread,
      root,
    )
    const greeting =
      /^(?:hey|hi|hello|thanks|thank you|ok(?:ay)?|you there|how are you)\b[^.!?]{0,22}[.!?,\s]*(?:you there[?!]*)?$/i
    const restricted =
      /\b(?:private|confidential|between us|do not share|don['’]t share|off the record|secret)\b/i
    const prior = recent.find((e) => !greeting.test(JSON.parse(e.body).text))
    if (!prior) return ''
    const subject = JSON.parse(prior.body).text
    const holder = this.one('select name from agents where id=?', owner)
    if (
      restricted.test(subject) ||
      prior.relay_recorded ||
      JSON.parse(prior.body).relayInstruction ||
      relayPermission(subject, holder.name)
    )
      return ''
    const response = prior.answer
      ? this.rows(
          `select task,body from events where id=? and not exists(
            select 1 from segments s where s.id=json_extract(events.body,'$.segment')
            and json_extract(s.manifest,'$.privatePeerReply')=1)`,
          prior.answer,
        )[0]
      : this.rows(
          "select task,body from events where task=? and author=? and kind='text' and rowid>? and json_extract(body,'$.privateRevision') is null and not exists(select 1 from segments s where s.id=json_extract(events.body,'$.segment') and json_extract(s.manifest,'$.privatePeerReply')=1) and not exists(select 1 from working_exposures x join segments s on x.segment=s.id where s.task=events.task) order by rowid desc limit 1",
          prior.task,
          owner,
          notebook(this, owner).boundary,
        )[0]
    const reply =
      response &&
      !JSON.parse(response.body).verbatim &&
      !JSON.parse(response.body).forwardedFrom &&
      !taskExpired(this, response.task) &&
      !this.rows(
        `select 1 from kit_exposure x join kit_denials d on d.resource=x.resource and d.member in (?,?)
         where x.context=? or x.context in (select id from segments where task=?) limit 1`,
        owner,
        reader,
        response.task,
        response.task,
      ).length &&
      JSON.parse(response.body).text
    if (reply && !restricted.test(reply)) onReply?.(response.task)
    return (
      subject.slice(0, 1200) +
      (reply && !restricted.test(reply) ? '\n' + reply.slice(0, 800) : '')
    )
  }
  private reminderContext(
    thread: string,
    sinceRoot: string | null,
    roster: Teammate[],
    speaker: string,
    target: Teammate,
  ) {
    const previous = this.rows(
      `select e.id, e.body, hidden.event hidden, h.recipient, t.state,
        exists(select 1 from events ack where ack.task=t.id and json_extract(ack.body,'$.heldReceipt') is not null) acknowledged
       from events e join tasks t on t.id=e.task
       left join message_handoffs h on h.task=t.id
       left join hidden_messages hidden on hidden.event=e.id
       where e.thread=? and (? is null or t.root=?) and e.author='owner' and e.kind='text' order by e.rowid desc limit 6`,
      thread,
      sinceRoot,
      sinceRoot,
    )
    for (const event of previous) {
      if (event.hidden) break
      if (event.recipient) {
        if (event.recipient !== target.id) break
        if (event.acknowledged)
          return {
            status:
              target.name + ' already saved it. You can ask in their chat.',
          }
        if (event.state === 'waiting_for_input')
          return {
            status:
              'What would you like me to leave with ' +
              target.name +
              '? I can choose the words, too.',
          }
        if (['queued', 'running', 'waiting_for_teammate'].includes(event.state))
          return {
            status: 'The handoff to ' + target.name + ' is in progress.',
          }
        return {
          status:
            'The earlier handoff stopped before delivery was confirmed. Tell me what to leave with ' +
            target.name +
            ' to start again.',
        }
      }
      const text = JSON.parse(event.body).text
      if (reminderRecipient(text, roster, speaker)?.id === target.id) continue
      const plan = holdRequest(ownerCommandText(text, speaker), roster)
      if (plan?.target.id === target.id) return { plan, source: event.id }
      break
    }
    return {
      plan: {
        target,
        label: 'message',
        choose: false,
        payload: undefined,
        ownerOnly: true,
      },
    }
  }
  private personalLibrarianRequest(thread: string, text: string, addressee: string, pairedSlack = false) {
    return requestsLibrarian(text,addressee,this.one('select name from pack').name) && this.rows(`select 1 from app_threads where id=? and peer is null
      and not exists(select 1 from groups where id=?)
      union all select 1 from slack_conversations s join app_threads h on h.id=s.home
      where s.thread=? and ?=1 and instr(s.team,':')=0 and h.peer is null and not exists(select 1 from groups where id=h.id)`,thread,thread,thread,Number(pairedSlack)).length > 0
  }
  /** The message in this chat a reply answers, as it is saved with the reply. */
  quoted(thread: string, id: string) {
    const source = this.rows(`select author,body from events where thread=? and id=? and kind='text'
      and not exists(select 1 from hidden_messages h where h.event=events.id)
      and not expired_task(events.task)
      and not context_expired(json_extract(events.body,'$.segment'))`, thread, id)[0]
    if (!source) throw Error('The selected message is no longer available in this conversation.')
    return { id, author: source.author, text: String(JSON.parse(source.body).text).slice(0, 160) }
  }
  message(
    thread: string,
    text: string,
    fresh = false,
    recipient?: string,
    existingJob = false,
    attachment?: 'caption' | 'only',
    replyTo?: string,
    copiedQuote?: CopiedChatQuote,
    foreground?: { accept?: (member: string, body: Record<string, unknown>) => never; source?: string; requestKey?: string; mentions?: AgentMention[]; teamMessages?: boolean; connectedOwner?: boolean; peopleOwner?: boolean },
    groupRecipient?: string,
  ) {
    const quote = replyTo ? this.quoted(thread, replyTo) : copiedQuote
    const ownerEvent = (task: string, body: Record<string,unknown>) => {
      if (!foreground?.source) return this.event(thread,task,'owner','text',{
        ...body,
        ...(foreground?.requestKey && {requestKey:foreground.requestKey}),
        ...(foreground?.peopleOwner && {peopleOwner:1}),
        ...(foreground?.connectedOwner && !quote && {ownerReportAuthorized:1}),
      })
      this.run("update events set task=?,body=json_patch(body,?) where id=? and thread=? and author='owner'",task,JSON.stringify(body),foreground.source,thread)
      return foreground.source
    }
    const ch = this.one(
      'select h.*,a.name from active_threads h join agents a on a.id=h.owner where h.id=?',
      thread,
    )
    if (ch.peer && fresh) throw Error('Start new tasks in a personal chat')
    const group = this.rows('select * from groups where id=?', thread)[0]
    if (group) {
      assertCouncilActive(this,thread)
      assertGroupActive(this,thread)
    }
    const members: string[] = group ? JSON.parse(group.members) : []
    if (groupRecipient && (recipient || !members.includes(groupRecipient) || isCouncil(this, thread)))
      throw Error('Choose a member of this group.')
    let root = ch.root
    const startJob = () => {
      if (ch.peer) throw Error('No active consultation')
      root = uuid()
      this.run('insert into roots(id,objective,context_root,request_limit) values(?,?,(select coalesce(context_root,id) from roots where id=?),?)', root, text, fresh ? null : ch.root, group ? limits.requests : null)
      this.run('update threads set root=? where id=?', root, thread)
    }
    if (!root || fresh) startJob()
    // A conversation carries history. Only an explicit continuation (a draft,
    // pending answer, or teammate delivery) draws on a previous task's allowance.
    const ownerJob = () => {
      if (!ch.peer && !existingJob && root === ch.root) startJob()
      return root
    }
    const connection = foreground?.connectedOwner && !recipient && !attachment && !group && !ch.peer
      ? connectedMessageIntent(text,ch.name) : undefined
    const connectedSchedule = foreground?.connectedOwner && !recipient && !attachment && !group && !ch.peer && !replyTo && !copiedQuote
      ? connectedScheduleIntent(text,ch.name) : undefined
    const outbound = !connectedSchedule && !!connection && (!!connection.channel ||
      !this.rows('select 1 from roster_agents where lower(name)=lower(?)',connection.recipient).length)
    let personRequest: 'suggest'|'resolve'|'remember'|undefined
    let xRecipient: string | undefined
    const librarianRequest = !recipient && !attachment && this.personalLibrarianRequest(thread,text,ch.name,foreground?.connectedOwner===true)
    const paced = foreground?.teamMessages && !recipient && !attachment && !Boolean(group) && !ch.peer && !replyTo && !copiedQuote &&
      pacedPackMessage(text,ch.name)
    if (paced) {
      this.one('select 1 from app_threads where id=? and owner=?',thread,ch.owner)
      const recipients = this.rows('select id from roster_agents where id!=? order by name collate nocase,id',ch.owner)
        .filter(row=>canSendTeamNote(this,ch.owner,row.id)).map(row=>row.id as string)
      if (!recipients.length) throw Error('There are no other agents available for Pack messages. Check the Pack’s Toolkit settings.')
      if (recipients.length > limits.messages) throw Error(`Choose at most ${limits.messages} recipients for this Pack message.`)
      const id = this.task(ownerJob(),ch.owner,thread,text,paced.message ? 'waiting_for_teammate' : 'waiting_for_input')
      const origin = ownerEvent(id,{quote,text})
      this.run('insert into team_message_batches(task,origin,message,interval,recipients) values(?,?,?,?,?)',
        id,origin,paced.message ?? '',paced.interval,JSON.stringify(recipients))
      if (paced.message) this.acknowledgeTeamMessages(thread,id,ch.owner,recipients.length,paced.interval)
      else this.card(this.one('select * from tasks where id=?',id),'input',{
        question:'What should the message say?',
        context:recipients.length===1
          ? 'Your reply will be sent once to one teammate.'
          : `Your reply will be sent once to each of ${recipients.length} teammates, at least ${paced.interval/1000} seconds apart.`,
        assignmentQuestion:true,originThread:thread,askedBy:ch.name,packMessageBody:true,
      })
      return id
    }
    if (!attachment && !recipient && !group && !ch.peer && workingCommand.test(text)) {
      const id = this.task(ownerJob(), ch.owner, thread, text)
      ownerEvent(id, { quote, text, workingRequest: true })
      return id
    }
    if ((group || ch.peer) && /^\/note(?:\s|$)/i.test(text))
      throw Error('Use /note in an agent’s personal chat.')
    if (recipient && (group || ch.peer))
      throw Error('Ask a teammate from a personal conversation.')
    if (group || attachment) {
      const council = group ? councilRecipients(this, thread, text) : undefined
      const addressed = withoutTagMarks(text, foreground?.mentions)
      // "/command @Name" addresses that member too; any other name stays ordinary text.
      const afterCommand = /^\/[a-z0-9][a-z0-9._-]*\s+(@([^\s]+)(?=\s|$).*)/is.exec(addressed)
      const named = !!afterCommand && this.rows('select id from active_agents where name=? collate nocase', afterCommand[2]!)
        .filter((a) => members.includes(a.id)).length === 1
      const target = group && !council && !groupRecipient && directMention(this, thread, named ? `${afterCommand![1]} ` : addressed)
      const matches = council
        ? council.map((id) => ({ id }))
        : target
          ? this.rows(
              'select id from active_agents where name=? collate nocase',
              target[1],
            ).filter((a) => members.includes(a.id))
          : [{ id: groupRecipient ?? ch.owner }]
      if (!council && matches.length !== 1)
        throw Error('Choose a unique member of this group')
      if (group && !council && !attachment && !target && !groupRecipient && startsRound(groupFormat(this, thread))) {
        const body = { quote, text }
        const task = startRound(this, thread, addressed, ownerJob())!
        ownerEvent(task, body)
        return task
      }
      const checkIn = !!group && !council && !attachment && !groupRecipient && !target && !quote && requestsGroupCheckIn(text)
      const body = { quote, text, ...(groupRecipient && { groupRecipient }), ...(checkIn && { groupCheckIn: true }) }
      if (!attachment && !council && !checkIn) foreground?.accept?.(matches[0].id, body)
      const [task] = matches.map((m) => this.task(ownerJob(), m.id, thread, text))
      if (attachment !== 'only') ownerEvent(task, body)
      return task
    }
    if (!ch.peer && !librarianRequest) {
      const roster = this.rows('select id,name,binding from roster_agents where id!=? union all select id,name,binding from active_agents where id=?',ch.owner,ch.owner) as {
        id: string
        name: string
        binding: string
      }[]
      if (!recipient) {
        const holder = roster.find((a) => a.id === ch.owner)!
        const entry = relayPermission(text, holder.name)
        if (
          entry &&
          (entry.text !== undefined ||
            this.rows(
              'select 1 from owner_relays where member=? and label=?',
              holder.id,
              entry.label,
            ).length)
        ) {
          const audience = this.relayAudience(holder.id, entry)
          const id = this.task(ownerJob(), holder.id, thread, text, 'completed')
          const source = ownerEvent(id, { quote,
            text,
            relayInstruction: true,
          })
          this.saveRelay(holder.id, thread, source, id, entry, audience)
          return id
        }
        const defer = deferredDelivery(text)
        const target = reminderRecipient(text, roster, ch.name)
        const reminder =
          target && this.reminderContext(thread, fresh || existingJob ? root : null, roster, ch.name, target)
        if (reminder?.status) {
          const id = this.task(ownerJob(), ch.owner, thread, text, 'completed')
          ownerEvent(id, { quote, text })
          this.event(thread, id, ch.owner, 'text', { text: reminder.status })
          return id
        }
        const hold = reminder?.plan ?? (!defer && holdRequest(ownerCommandText(text, ch.name), roster))
        const pending = this.rows(
          "select t.* from message_handoffs h join tasks t on t.id=h.task where t.thread=? and t.root=? and t.state='waiting_for_input' and h.child is null order by t.rowid desc limit 1",
          thread,
          root,
        )[0]
        if (hold) {
          if (hold.target.id === ch.owner)
            throw Error('Name the other agent who should keep the message.')
          if (pending)
            this.run(
              "update tasks set state='cancelled' where id=?",
              pending.id,
            )
          const id = this.task(
            ownerJob(),
            ch.owner,
            thread,
            text,
            hold.choose ? 'queued' : 'waiting_for_input',
          )
          const source = ownerEvent(id, { quote,
            text,
            ...(reminder?.source ? { heldInstruction: reminder.source } : {}),
          })
          this.recordHandoff(id, hold.target.id, hold.label, hold.ownerOnly)
          if (hold.payload)
            this.sendHeldMessage(
              this.one('select * from tasks where id=?', id),
              source,
              hold.payload,
            )
          else if (!hold.choose)
            this.event(thread, id, ch.owner, 'text', {
              text:
                'What would you like me to leave with ' +
                hold.target.name +
                '? I can choose the words, too.',
            })
          return id
        }
        const changedTask =
          /^(?:actually[, ]+)?(?:new (?:task|topic)|instead\b|(?:can|could|would|will) (?:you|we) (?:ask|message|explain|check|help)|(?:let['’]?s )?(?:ask|message|consult) @?[\p{L}])/iu.test(
            ownerCommandText(text, ch.name),
          )
        if (pending && changedTask)
          this.run("update tasks set state='cancelled' where id=?", pending.id)
        if (pending && !changedTask && !defer) {
          const source = ownerEvent(pending.id, { quote,
            text,
          })
          if (
            /^(?:cancel|never ?mind|forget it|stop|wait|(?:do not|don['’]?t) send(?: (?:it|that|anything))?)(?: for now| yet)?[.!]?$/i.test(
              text.trim(),
            )
          )
            this.run(
              "update tasks set state='cancelled' where id=?",
              pending.id,
            )
          else if (chooseMessage(text))
            this.run("update tasks set state='queued' where id=?", pending.id)
          else this.sendHeldMessage(pending, source, text)
          return pending.id
        }
        const saved = this.savedReply(ch.owner, text)
        if (saved) {
          const id = this.task(ownerJob(), ch.owner, thread, text, 'completed')
          ownerEvent(id, { quote, text })
          this.event(thread, id, ch.owner, 'text', { text: saved })
          return id
        }
      }
      const selected = recipient
        ? roster.find((x) => x.id === recipient)
        : undefined
      if (recipient && !selected) throw Error('Choose an agent in this Pack.')
      const personalChat = () => !recipient && !attachment && !group && !ch.peer &&
        this.rows('select 1 from app_threads where id=? and owner=?',thread,ch.owner).length > 0
      if (!replyTo && !copiedQuote && !outbound && !librarianRequest && personalChat()) {
        const alternative = addressedAlternatives(text, roster, ch.name)
        if (alternative) {
          if (!alternative.choices.length)
            throw Error('Choose current, unambiguous teammates using + → Ask a teammate.')
          if (alternative.choices.some(({ id }) => id === ch.owner))
            throw Error('Choose teammates other than the agent leading this chat.')
          const task = this.task(ownerJob(), ch.owner, thread, text)
          const event = ownerEvent(task, { quote, text,
            teammateAlternatives: alternative.choices.map(({ id }) => id),
            ...(alternative.readOnly && {teammateChoiceReview:alternative.scope}),
          })
          this.rememberOwnerContext(ch.owner, ch.name, event, text)
          return task
        }
      }
      const edit =
        !recipient && !group
          ? requestedDocument(
              this,
              text,
              { id: ch.owner, name: ch.name },
              roster,
            )
          : undefined
      const pin = (task: string) => {
        if (edit)
          this.run(
            'insert into document_requests values(?,?,?)',
            task,
            edit.doc.id,
            edit.doc.head,
          )
      }
      if (edit && !edit.ask) {
        const id = this.task(ownerJob(), ch.owner, thread, text)
        ownerEvent(id, { quote, text })
        pin(id)
        return id
      }
      if (selected && requestsPublishedReview('Ask '+selected.name+': '+text, selected.name)) {
        text = 'Ask '+selected.name+': '+text
        recipient = undefined
      }
      if (foreground?.peopleOwner && personalChat()) {
        if (requestsPersonSuggestion(text,ch.name)) personRequest = 'suggest'
        else if ((xRecipient = nativeXHandoffIntent(ownerCommandText(text,ch.name))?.contact ?? xPersonRequest(text)?.recipient)) personRequest = 'resolve'
        else if (personFactStatement(ownerCommandText(text,ch.name))) personRequest = 'remember'
      }
      const routeToLead = (address: string, context?: string) => {
        if (addressesPermissionsResident(this,thread,ch.owner,address)) return true
        if (foreground?.connectedOwner && this.rows("select 1 from slack_conversations where thread=? and instr(team,':')=0",thread).length) return true
        if (/^(?:the\s+)?librarian\b/i.test(address) || !personalChat()) return false
        const name = address.split(/\s+(?:for|whether|if|to|about|what|when|where|why|how)\s+|[:,?!]/i)[0].trim()
        const human = !!context ||
          /\b(?:for (?:his|her|their) (?:gh|github|telegram|slack) (?:handle|username)|via (?:email|telegram|slack))\b/i.test(address) ||
          !!foreground?.peopleOwner && !!lookupPeople(join(this.dir,'..','..'),this.id,name).length
        if (human) personRequest = 'resolve'
        return human
      }
      const ask = selected && recipient
        ? { target: selected, question: text, verbatim: true }
        : (edit?.ask ?? (outbound || connectedSchedule || xRecipient || requestsNativeX(text) ? undefined : consultation(text, roster, ch.name, routeToLead)))
      const specialists = !outbound && !connectedSchedule && !xRecipient && !requestsNativeX(text) && !ask && !edit && addressedSpecialists(text, roster, ch.name)
      if (specialists && specialists.length) {
        if (specialists.some(m => m.id === ch.owner)) throw Error('Choose specialists other than the agent leading this chat.')
        ownerJob()
      }
      if (ask) {
        if (ask.target.id === ch.owner)
          throw Error('Choose a different agent in this Pack.')
        if (ask.question && ask.question.length > 4000)
          throw Error('Keep the teammate question under 4,001 characters.')
        const ownerText = selected ? 'Ask ' + selected.name + ': ' + text : text
        let sourceTask: string | undefined
        const brief = addressedQuestion(ask, () => {
          const context = this.consultationContext(
            thread,
            root,
            ch.owner,
            ask.target.id,
            (id) => {
              sourceTask = id
            },
          )
          return context
        })
        const id = this.task(
          ownerJob(),
          ch.owner,
          thread,
          ownerText,
          'waiting_for_teammate',
        )
        const parent = this.one('select * from tasks where id=?', id)
        const causal = ownerEvent(id, { quote,
          text: ownerText,
        })
        pin(id)
        const child = this.consult(
          parent,
          ask.target.id,
          causal,
          edit
            ? brief +
                '\n\nFor the shared note “' +
                edit.doc.name.slice(0, -3) +
                '”.'
            : brief,
        )
        if (sourceTask) inheritAccess(this, child, [sourceTask])
        if (sourceTask)
          rememberSources(
            this,
            child,
            sourcesFor(this, { tasks: [sourceTask] }),
          )
        return child
      }
    }
    // Save explicit standing instructions with the owner's message so a slower reply
    // cannot leave the next teammate question without the instruction.
    if (!librarianRequest && !outbound && !connectedSchedule && !personRequest && (ch.peer || !teammatePreference(text))) foreground?.accept?.(ch.owner,{quote,text})
    const task = this.task(ownerJob(), ch.owner, thread, text)
    const event = ownerEvent(task, { quote, text, ...(personRequest && {personRequest}), ...(xRecipient && {xRecipient}), ...(outbound ? {connectedOwner:true} : {}), ...(connectedSchedule ? {connectedScheduleOwner:true} : {}) })
    if (!ch.peer) this.rememberOwnerContext(ch.owner,ch.name,event,text)
    return task
  }
  consult(parent: Row, recipient: string, request: string, question: string, success?: string, childLimit?: number,
    scope?: { publicIssueOnly?: true; modelEvaluationBinding?: string }) {
    const target = this.one('select * from active_agents where id=?', recipient)
    const child = this.assign(
      parent,
      target,
      request,
      question,
      success ?? 'Reply directly to the agent’s question.',
      undefined,
      !!success,
      childLimit,
      scope,
    )
    this.run(
      'insert into consultations(child,request,continuation) values(?,?,?)',
      child,
      request,
      parent.id,
    )
    this.captureOwnerQuestion(child, request, recipient)
    return child
  }
  assign(
    parent: Row,
    peer: Row,
    causal: string,
    objective: string,
    criteria: string,
    hold?: Envelope['hold'],
    work = !hold,
    childLimit?: number,
    scope?: { publicIssueOnly?: true; modelEvaluationBinding?: string },
  ) {
    this.one('select id from active_threads where id=?', parent.thread)
    const pair = this.peerThread(parent, peer)
    this.run('update threads set root=? where id=?',parent.root,pair)
    const id = this.task(
      parent.root,
      peer.id,
      pair,
      objective,
      'awaiting_delivery',
      parent.id,
      childLimit,
    )
    if (!scope?.publicIssueOnly && !scope?.modelEvaluationBinding) {
      inheritAccess(this, id, [parent.id])
      rememberSources(this, id, sourcesFor(this, { tasks: [parent.id] }))
    }
    this.run('update tasks set criteria=? where id=?', criteria, id)
    if (scope?.modelEvaluationBinding)
      this.run('insert into model_evaluation_workers values(?,?)',id,scope.modelEvaluationBinding)
    if (scope?.publicIssueOnly || scope?.modelEvaluationBinding)
      this.run("insert into work_handoffs(child,request,question,checks) values(?,?,?,'[]')", id, causal, objective)
    else if (work) captureHandoff(this, id, parent, peer.id, causal)
    this.queue(
      {
        v: 1,
        id: uuid(),
        pack: this.id,
        from: parent.owner,
        to: peer.id,
        root: parent.root,
        thread: pair,
        task: id,
        kind: 'question',
        ...(hold ? { hold } : {}),
        parent: causal,
        expires: now() + 3600000,
        text: objective,
      },
      parent.thread,
    )
    return id
  }
  private peerThread(parent: Row, peer: Row) {
    this.one('select id from active_agents where id=?', peer.id)
    const pair = this.rows('select id from threads where owner=? and peer=?',peer.id,parent.owner)[0]?.id ?? uuid()
    this.run('insert or ignore into threads(id,owner,peer,binding,root) values(?,?,?,?,?)',pair,peer.id,parent.owner,peer.binding,parent.root)
    return pair
  }
  sendTeamNote(parent: Row, to: string, origin: string, text: string, at: number) {
    if (!canSendTeamNote(this,parent.owner,to)) throw Error('This teammate is unavailable for Pack messages.')
    const peer = this.one('select id,binding from roster_agents where id=?',to)
    const thread = this.peerThread(parent,peer)
    const task = this.task(parent.root,to,thread,text,'awaiting_delivery',parent.id,limits.messages)
    const id = uuid()
    this.queue({v:1,id,pack:this.id,from:parent.owner,to,root:parent.root,thread,task,
      parent:origin,kind:'note',expires:at+3600000,text})
    return id
  }
  queue(body: Envelope, source?: string) {
    body = envelope.parse(body)
    if (
      body.kind !== 'receipt' &&
      !this.run(
        'update roots set messages=messages+1 where id=? and messages<? and cancelled=0',
        body.root,
        limits.messages,
      ).changes
    )
      throw Error(
        'This job has used its ' +
          limits.messages +
          ' peer messages. You can start a new task for separate work.',
      )
    this.run(
      "insert into outbox(id,body,state,queued_at) values(?,?,'queued',cast(unixepoch('subsec')*1000 as integer))",
      body.id,
      JSON.stringify(body),
    )
    if (source)
      this.event(source, body.task, body.from, 'contact', {
        id: body.id,
        pair: body.thread,
        to: body.to,
        ...(body.hold ? { heldLabel: body.hold.label } : {}),
      })
  }
  hasPeerInbox(body: Envelope) {
    // receive() admits only the exact stored envelope to its addressed member.
    // The inbox key binds that immutable envelope ID to the verified sender peer.
    return body.pack === this.id && this.rows(
      `select 1 from inbox i join agents a on a.peer=i.sender
       join outbox o on o.id=i.id where a.id=? and i.id=? and o.body=?`,
      body.from, body.id, JSON.stringify(body),
    ).length > 0
  }
  peerReceiptParent(body: Envelope): Envelope | undefined {
    if (body.kind !== 'receipt' || body.pack !== this.id) return
    const row = this.rows("select body from outbox where id=? and state!='cancelled'", body.parent)[0]
    if (!row) return
    const sent = envelope.parse(JSON.parse(row.body))
    if (sent.kind !== 'receipt' && sent.from === body.to && sent.to === body.from &&
        sent.pack === body.pack && sent.task === body.task && sent.root === body.root &&
        sent.thread === body.thread && sent.expires === body.expires && this.hasPeerInbox(sent))
      return sent
  }
  receive(recipient: string, peer: string, body: Envelope) {
    return this.tx(() => {
      if (
        body.pack !== this.id ||
        body.to !== recipient ||
        this.one('select peer from agents where id=?', body.from).peer !== peer
      )
        throw Error('Unrecognized Pack membership')
      if (body.kind !== 'receipt')
        this.one('select id from active_threads where id=?', body.thread)
      if (body.kind === 'note' && !canSendTeamNote(this,body.from,body.to))
        throw Error('This teammate is unavailable for Pack messages.')
      const original = this.one('select body,state from outbox where id=?', body.id)
      if (original.body !== JSON.stringify(envelope.parse(body)))
        throw Error('Unexpected message body')
      const t = this.one(
        'select * from tasks where id=? and root=? and thread=?',
        body.task,
        body.root,
        body.thread,
      )
      if (body.kind === 'question' && t.state === 'awaiting_delivery' && !modelReviewStillAuthorized(this, t.id, body.from, recipient))
        throw Error('The registered model review route is no longer authorized.')
      if (body.kind === 'question' && t.state === 'awaiting_delivery' && !publicIssueHandoffAllowed(this, t.id))
        throw Error('The public-issue handoff is no longer authorized.')
      if (
        (body.kind !== 'receipt' && (t.state === 'cancelled' || body.expires <= now())) ||
        this.one('select cancelled from roots where id=?', t.root).cancelled
      )
        throw Error('Expired or stopped assignment')
      if (body.kind === 'receipt' && body.expires <= now()) {
        this.one('select id from active_agents where id=?', body.from)
        this.one('select id from active_agents where id=?', body.to)
        this.one('select id from active_threads where id=?', body.thread)
      }
      if (body.artifact) {
        const report = this.one(
          'select content from reports where id=? and version=? and task=?',
          body.artifact.id,
          body.artifact.version,
          t.id,
        )
        if (digest(report.content) !== body.artifact.version)
          throw Error('Artifact changed')
      }
      if (body.kind === 'receipt') {
        const sent = this.peerReceiptParent(body)
        if (!sent || original.state === 'cancelled') throw Error('Unmatched receipt')
        const confirmed = this.run(
          "update outbox set state='persisted',confirmed_at=coalesce(confirmed_at,cast(unixepoch('subsec')*1000 as integer)) where id=? and state!='persisted'",
          sent.id,
        ).changes
        this.run(
          "update outbox set state='persisted',confirmed_at=coalesce(confirmed_at,cast(unixepoch('subsec')*1000 as integer)) where id=? and state!='persisted'",
          body.id,
        )
        if (confirmed && sent.kind === 'question' && sent.hold) {
          const h = this.one(
            'select h.task,t.thread from message_handoffs h join held_messages m on h.child=m.child join tasks t on t.id=h.task where h.child=? and h.recipient=?',
            sent.task,
            body.from,
          )
          if (
            this.run(
              "update tasks set state='completed' where id=? and state='waiting_for_teammate'",
              h.task,
            ).changes
          ) {
            reopenUnsettled(this,h.task)
            this.event(h.thread, h.task, 'system', 'outcome', {
              text:
                this.one('select name from agents where id=?', body.from).name +
                ' saved “' +
                sent.hold.label +
                '” for you.',
              heldReceipt: sent.id,
            })
          }
        }
        return
      }
      const inserted = this.run(
        'insert or ignore into inbox values(?,?)',
        peer,
        body.id,
      ).changes
      if (inserted) {
        const delivered =
          body.kind === 'info'
            ? null
            : this.event(t.thread, t.id, body.from, 'text', {
                text: body.text,
                message: body.id,
                ...(body.kind === 'question' && this.rows('select 1 from work_handoffs where child=?',t.id).length ? {workBrief:true} : {}),
                ...(body.kind === 'answer' && body.verbatim
                  ? { verbatim: true }
                  : {}),
              })
        const consult =
          body.kind === 'answer' &&
          this.rows(
            "select c.* from consultations c join outbox q on q.id=? where c.child=? and json_extract(q.body,'$.task')=c.child and json_extract(q.body,'$.kind')='question' and json_extract(q.body,'$.from')=? and json_extract(q.body,'$.to')=?",
            body.parent,
            t.id,
            body.to,
            body.from,
          )[0]
        if (delivered && body.kind === 'answer' && (consult || body.artifact)) {
          recordWorkReply(this,t,body,delivered)
          wakeReleaseGoalFromTeammate(this,t.root,recipient,body.id,now())
          const goal = this.rows(`select l.task from durable_goal_tasks l join tasks lead on lead.id=l.task
            join work_handoffs h on h.child=? and h.answer=?
            where l.root=? and lead.owner=? and lead.id=?`,t.id,delivered,t.root,recipient,t.parent)[0]
          if (goal) signalOwnerGoal(this,goal.task,delivered,'A tracked teammate reply arrived. Read the authorized reply and reassess the original criteria.')
        }
        if (consult && !consult.answer && !consult.unavailable) {
          this.run(
            'update consultations set answer=? where child=?',
            delivered,
            t.id,
          )
          if (consult.continuation) resumeAfterConsultations(this, consult.continuation)
          this.run(
            "update tasks set state='completed' where id=? and state='review_pending'",
            t.id,
          )
          if (!consult.continuation) {
            this.run(
              "update tasks set state='completed' where id=? and state='waiting_for_teammate' and not exists(select 1 from conversation_work w where w.task=tasks.id and w.revision>w.applied)",
              t.parent,
            )
            reopenUnsettled(this,t.parent)
          }
        }
        if (body.kind === 'answer' && body.artifact && !consult) {
          this.event(t.thread, t.id, body.from, 'report', body.artifact)
          const parent = this.one(
            'select thread from tasks where id=?',
            t.parent,
          )
          const workReport = this.rows('select 1 from work_handoffs where child=? and answer is not null', t.id).length > 0
          this.event(parent.thread, t.id, 'system', 'outcome', {
            ...(workReport ? { workReport: true } : {}),
            text: 'Agent contribution ready for review.',
            artifact: body.artifact,
            pair: t.thread,
            from: body.from,
          })
          this.run(
            "update tasks set state=? where id=? and state='waiting_for_teammate' and not exists(select 1 from conversation_work w where w.task=tasks.id and w.revision>w.applied) and not exists(select 1 from tasks child where child.parent=? and child.state!='cancelled' and not exists(select 1 from events e where e.task=child.id and e.kind='report'))",
            workReport ? 'queued' : 'completed',
            t.parent,
            t.parent,
          )
          reopenUnsettled(this,t.parent)
        }
        if (body.kind === 'note') {
          this.run("update tasks set state='completed' where id=? and state='awaiting_delivery'",t.id)
        } else if (body.kind === 'question' && body.hold) {
          this.one(
            'select 1 from message_handoffs h join tasks src on src.id=h.task where h.child=? and h.recipient=? and h.label=? and src.owner=? and src.root=?',
            t.id,
            recipient,
            body.hold.label,
            body.from,
            t.root,
          )
          this.run(
            'insert into held_messages values(?,?,?)',
            t.id,
            body.hold.payload,
            delivered,
          )
          this.event(t.thread, t.id, 'system', 'outcome', {
            text: 'Saved for the owner as “' + body.hold.label + '”.',
          })
          this.run(
            "update tasks set state='completed' where id=? and state='awaiting_delivery'",
            t.id,
          )
        } else if (body.kind === 'question')
          this.run(
            "update tasks set state='queued' where id=? and owner=? and state='awaiting_delivery'",
            t.id,
            recipient,
          )
      }
      const prior = this.rows(
        "select id from outbox where json_extract(body,'$.parent')=? and json_extract(body,'$.kind')='receipt'",
        body.id,
      )[0]
      if (prior)
        this.run(
          "update outbox set state='queued',tries=0,next=0 where id=? and state not in ('persisted','cancelled')",
          prior.id,
        )
      else
        this.queue({
          ...body,
          id: uuid(),
          from: recipient,
          to: body.from,
          parent: body.id,
          kind: 'receipt',
          hold: undefined,
          text: '',
        })
    })
  }
  applySwitch(ch: Row, binding: string) {
    if (ch.binding !== binding) switchWaitingConversationWork(this,ch.id,ch.owner,ch.binding,binding)
    this.run(
      'update threads set previous_binding=coalesce(previous_binding,binding),binding=? where id=?',
      binding,
      ch.id,
    )
    if (
      !ch.peer &&
      this.rows(
        'select 1 from app_threads h where h.id=? and h.owner=? and h.peer is null and not exists(select 1 from groups g where g.id=h.id)',
        ch.id,
        ch.owner,
      ).length
    ) {
      this.run('update agents set binding=? where id=?', binding, ch.owner)
    }
    this.run('delete from switches where thread=?', ch.id)
    this.event(ch.id, null, 'owner', 'switch', {
      from: JSON.parse(ch.binding),
      to: JSON.parse(binding),
    })
  }
  // Called inside the Pack writer transaction. Replies can settle while admission is held.
  setTaskPaused(id: string, paused: boolean): string[] {
    const task = this.one('select t.state,r.cancelled from tasks t join roots r on r.id=t.root where t.id=?', id)
    if (!paused) {
      this.run('delete from task_pauses where task=?', id)
      return []
    }
    if (task.cancelled || ['cancelled', 'completed'].includes(task.state)) throw Error('Task is closed')
    this.run('insert or ignore into task_pauses(task) values(?)', id)
    const running = this.rows(`with recursive branch(id) as (
      select ? union select t.id from tasks t join branch b on t.parent=b.id
      union select t.id from side_sessions s join branch b on s.origin=b.id join tasks t on t.thread=s.thread
    ) select t.* from tasks t join branch b on b.id=t.id where t.state='running'`, id)
    for (const attempt of running) this.finish(attempt, 'queued')
    return running.map(attempt => attempt.id)
  }

  waitForTaskEvent(id: string, token: string) {
    const prior = this.rows('select task from task_event_waits where token=?', token)[0]
    if (prior) {
      if (prior.task !== id) throw Error('Event token is already bound to another task')
      return token
    }
    if (!this.run(`update tasks set state='waiting_for_event' where id=? and state='queued'
      and root in (select id from roots where cancelled=0)`, id).changes) throw Error('Task is not queued')
    this.run('insert into task_event_waits(token,task) values(?,?)', token, id)
    return token
  }

  continueTaskFromEvent(id: string, token: string, text: string, author: 'owner' | 'system' = 'owner') {
    const wait = this.rows(`select w.event,t.state,t.thread,r.cancelled,json_extract(e.body,'$.text') text
      from task_event_waits w join tasks t on t.id=w.task join roots r on r.id=t.root
      left join events e on e.id=w.event where w.token=? and w.task=?`, token, id)[0]
    if (wait?.event) {
      if (wait.text !== text) throw Error('Event token already recorded a different result')
      return wait.event as string
    }
    if (!wait || wait.cancelled || wait.state !== 'waiting_for_event') throw Error('Task is not waiting for this event')
    const event = this.event(wait.thread, id, author, 'task_continuation', { token, text })
    this.run('update task_event_waits set event=? where token=?', event, token)
    this.run("update tasks set state='queued' where id=?", id)
    return event
  }

  claim(activeTasks: string[] = [], ordinary = true, issueBuilds = true, admit?: (task: Row) => boolean, sides = true, elsewhere = 0, repairs = true, github = true, checks = true): Row | undefined {
    if (!this.db.isTransaction) return this.tx<Row | undefined>(()=>this.claim(activeTasks,ordinary,issueBuilds,admit,sides,elsewhere,repairs,github,checks))
    if (this.one('select paused from pack').paused) return
    recoverOwnerGoalWaits(this)
    // Ordinary work and repairs can share the watcher with a read-only poll.
    // Review requests, draft promotion and merge require an exclusive poll.
    // Read-only Builder consultations have isolated provider sessions and cannot write to GitHub.
    const sql = `with recursive paused_branch(id) as (
      select task from task_pauses union ${heldRepairs} union select t.id from tasks t join paused_branch b on t.parent=b.id
      union select t.id from side_sessions s join paused_branch b on s.origin=b.id join tasks t on t.thread=s.thread
    ), active_ids(id) as (select value from json_each(?)), extra_checks(id) as materialized (select value from json_each(?)), build_pool as materialized (
      select i.worker task,i.batch,parallel.slots,lane.lane,lane.scope from issue_batch_parallel parallel
      join issue_batch_items i on i.batch=parallel.batch join tasks lead on lead.id=parallel.batch
      left join issue_build_lanes lane on lane.task=i.worker
      where i.worker is not null and i.closed_at is null and lead.state='waiting_for_teammate'
    ), builds as (
      select task from build_pool
    ), capacity as (
      select count(*) filter(where t.id in builds) builds, count(*) filter(where t.id not in builds and t.id not in extra_checks) ordinary,
        count(*) filter(where t.id in extra_checks) checks
      from tasks t where t.state='running'
    ), reviews as materialized (
      select r.task,w.repository,w.number,w.url,json_extract(w.snapshot,'$.mergeable') mergeable from issue_batch_reviews r
      join github_watches w on w.id=r.watch and w.status='watching' and r.head=json_extract(w.snapshot,'$.head')
      join watch_merge merge on merge.watch=w.id
      left join issue_batch_review_scopes scope on scope.task=r.task
      where exists(select 1 from serial_issue_batch_watches s join tasks lead on lead.id=s.batch
        left join issue_batch_existing_prs existing on existing.batch=s.batch and existing.watch=w.id and existing.consent=s.consent
        where s.watch=w.id and s.consent=merge.consent and lead.state='waiting_for_teammate'
        and ((scope.consent is null and existing.issue is null) or (scope.consent=merge.consent and scope.issue is existing.issue)))
    ), build_consultations as materialized (
      select distinct c.child task,i.url from consultations c
      join consultation_steps step on step.child=c.child and step.read_only=1 and step.lead=c.continuation
      join goal_consultations goal on goal.child=c.child
      join issue_build_tasks build on build.task=c.continuation
      join tasks worker on worker.id=build.task and worker.state='waiting_for_teammate'
      join issue_batch_items i on i.worker=build.task and i.closed_at is null
      join tasks lead on lead.id=i.batch and lead.state='waiting_for_teammate'
      join roots root on root.id=lead.root and root.cancelled=0
      join tasks child on child.id=c.child and child.owner=lead.owner and child.parent=worker.id and child.root=worker.root
      where c.answer is null and c.unavailable is null
    ), busy as (
      select b.id,b.owner,b.thread,case when x.task is null then (select member from side_sessions where thread=b.thread) end side,build.task build,review.task review,x.task poll,x.task is not null and b.id in extra_checks extra,j.task care,
        consult.url consultation_issue,
        coalesce(repair.repository,review.repository,poll.repository) repository,
        coalesce(repair.number,review.number,poll.number) number
      from tasks b
      left join issue_build_tasks build on build.task=b.id
      left join reviews review on review.task=b.id
      left join build_consultations consult on consult.task=b.id
      left join watch_care_jobs j on j.task=b.id
      left join issue_batch_repairs fix on fix.task=b.id
      left join github_watches repair on repair.id=coalesce(fix.watch,j.watch)
      left join github_watch_checks x on x.task=b.id
      left join github_watches poll on poll.id=x.watch
      where b.state='running' or b.id in (select id from active_ids)
    ), held_by_checks(owner) as materialized (
      ${agentsHeldByChecks}
    )
    select t.*,t.id in builds as issue_build,review.task is not null as scoped_review,
      consult.task is not null as build_consultation,care.task is not null as watched_repair,exists(select 1 from busy b
      where (b.repository=poll.repository collate nocase and b.number=poll.number) or
        (b.build is not null and exists(select 1 from consultation_pr_targets pr
          where pr.task=b.id and pr.opened=1 and pr.home_repo=1 and pr.url=poll.url collate nocase)))
      as observation_during_repair,
      poll.id is not null and exists(select 1 from busy b where b.poll is not null and not b.extra and (b.owner=t.owner or
        (b.thread=t.thread and t.thread not in (select id from councils)))) as extra_check,
      poll.id is not null and exists(select 1 from busy b where (b.owner=t.owner or
        (b.thread=t.thread and t.thread not in (select id from councils)))
        and b.repository is null and b.poll is null and b.build is null and b.side is null
        and b.consultation_issue is null) as observation_during_work
      from tasks t join roots r on r.id=t.root cross join capacity cap
    left join github_watch_checks x on x.task=t.id left join github_watches poll on poll.id=x.watch
    left join issue_build_tasks build on build.task=t.id
    left join build_pool pool on pool.task=t.id
    left join reviews review on review.task=t.id
    left join build_consultations consult on consult.task=t.id
    left join side_sessions side on side.thread=t.thread and x.task is null
    left join watch_care_jobs care on care.task=t.id left join github_watches cared on cared.id=care.watch
    where t.state='queued' and t.thread in (select id from active_threads) and r.cancelled=0
      and t.id not in (select id from paused_branch) and t.id not in (select id from active_ids)
      and (review.task is not null or not exists(select 1 from issue_batch_reviews original where original.task=t.id))
      and not exists(select 1 from issue_batch_items item join issue_batch_preflight gate
        on gate.batch=item.batch and gate.url=item.url join tasks lead on lead.id=item.batch
        where item.worker=t.id and item.closed_at is null and lead.state='waiting_for_teammate')
      and (build.task is null or t.id in builds)
      and ((t.id in builds and ? and cap.builds<?) or (t.id not in builds and ? and cap.ordinary<?))
      and (pool.task is null or (select count(*) from busy b join build_pool active on active.task=b.id where active.batch=pool.batch)<pool.slots)
      and not exists(select 1 from busy b join build_pool active on active.task=b.id
        where active.batch=pool.batch and issue_builds_conflict(pool.lane,pool.scope,active.lane,active.scope))
      and not exists(select 1 from switches s where s.thread=t.thread)
      and not exists(select 1 from busy b where (b.owner=t.owner or
        (b.thread=t.thread and t.thread not in (select id from councils))) and
        build.task is null and b.build is null and side.id is null and b.side is null and
        care.task is null and b.care is null and
        consult.task is null and b.consultation_issue is null and
        (poll.id is null or (b.poll is not null and not (
          -- Checks of different pull requests run together. Those beside the first only use places that are free.
          not (b.repository=poll.repository collate nocase and b.number=poll.number)
          and (b.extra or (? and cap.ordinary+cap.checks<${limits.pack}-?
            and (select count(*) from busy own where own.owner=t.owner and own.extra)<${checksPerAgent - 1}))
          and t.owner not in (select owner from held_by_checks))))
        and (review.task is null or (b.review is null and b.poll is null and b.repository is null)))
      -- Side sessions run beside the agent's own work, and leave places for it. An Oracle's jobs count as well.
      and (side.id is null or (side.closed is null and ? and cap.ordinary<${limits.pack - limits.ownerPlaces}-?
        and not exists(select 1 from busy b where b.thread=t.thread)
        and (select count(*) from busy b where b.side=side.member)<${limits.sideSessions}))
      -- Repairs of watched pull requests run beside it too, one per pull request. How many is a limit of the machine,
      -- but one the owner asked for doesn't wait behind automatic ones.
      and (care.task is null or ((? or exists(select 1 from app_requests request where request.task=t.id)) and cap.ordinary<${limits.pack - limits.ownerPlaces}-?
        and not exists(select 1 from busy b where (b.repository=cared.repository collate nocase and b.number=cared.number)
          or ${changing('b.id','cared.url')})))
      -- While GitHub refuses requests, a new repair would only find that out. One that goes on, or that a person asked for, starts.
      and (care.task is null or ? or t.epoch>0 or exists(select 1 from app_requests request where request.task=t.id)
        or exists(select 1 from watch_repair_rounds round where round.task=t.id and round.asked=1))
      and not exists(select 1 from busy b where b.owner=t.owner and b.consultation_issue=consult.url collate nocase)
      and not exists(select 1 from busy b where
        (review.repository=b.repository collate nocase and review.number=b.number) or
        (b.build is not null and exists(select 1 from consultation_pr_targets pr
          where pr.task=b.id and pr.opened=1 and pr.home_repo=1 and pr.url=review.url collate nocase)))
      and (review.task is null or (select count(*) from busy b where b.owner=t.owner and b.review is not null)<3)
      and not exists(select 1 from issue_build_chat question join tasks build on build.id=question.build
        where question.task=t.id and build.state in ('queued','running'))
    order by case when side.id is not null and exists(select 1 from tasks pending join roots root on root.id=pending.root
        join events e on e.task=pending.id and e.thread=pending.thread and e.kind='text' and e.author='owner'
        where pending.state='queued' and pending.parent is null and root.cancelled=0
        and json_extract(e.body,'$.ownerHandoff') is null)
      then 2
      -- One the owner asked for, and one that goes on, keep the place of any other job.
      when t.epoch=0 and care.task is not null
        and not exists(select 1 from app_requests request where request.task=t.id)
      then case when ${waitedLongEnough('t.id')} then 0 when ${holdsApprovedMerge('t.id')} then 3 else 4 end
      when poll.id is not null and t.owner in (select owner from held_by_checks) then 1
      -- A message the owner typed goes before this agent's queued hand-offs and automated work.
      when t.epoch=0 and t.parent is null
        and not exists(select 1 from events e where e.task=t.id and e.kind='text' and e.author='owner'
          and json_extract(e.body,'$.ownerHandoff') is null)
        and exists(select 1 from tasks pending join roots root on root.id=pending.root
          join active_threads h on h.id=pending.thread and h.owner=pending.owner and h.peer is null
          join events e on e.task=pending.id and e.thread=pending.thread and e.kind='text' and e.author='owner'
          where pending.owner=t.owner and pending.state='queued' and pending.parent is null and root.cancelled=0
          and h.id not in (select id from groups)
          and not exists(select 1 from switches where thread=pending.thread)
          and json_extract(e.body,'$.peopleOwner')=1 and json_extract(e.body,'$.ownerHandoff') is null)
      then 1 else 0 end,coalesce(side.ready,t.rowid),side.woken,t.rowid limit ?`
    if (this.extraChecks.size) this.extraChecks = new Set(this.rows(
      "select id from tasks where id in (select value from json_each(?)) and state='running'",JSON.stringify([...this.extraChecks])).map(r => r.id))
    const args = [JSON.stringify(activeTasks),JSON.stringify([...this.extraChecks]),Number(issueBuilds),issueBuildLimit,Number(ordinary),limits.pack-elsewhere,Number(checks),elsewhere,Number(sides),elsewhere,Number(repairs),elsewhere,Number(github),admit ? -1 : 1]
    const t = admit ? timedSql(this.db,sql,args,() => {
      for (const candidate of this.db.prepare(sql).iterate(...args)) if (admit(candidate)) return candidate
    }) : this.rows(sql,...args)[0]
    if (!t) return
    this.run(
      "update tasks set state='running',epoch=epoch+1,started=?,slept=0 where id=?",
      now(),
      t.id,
    )
    const claimed = this.one('select * from tasks where id=?', t.id)
    noteMessageStarts(this,claimed,claimed.started)
    claimOwnerGoalWakes(this,t.id,claimed.epoch)
    readAnswers(this,t.id)
    readLeadUpdates(this,t.id)
    this.run('update swarm_wakes set claim_epoch=? where task=? and consumed=0',claimed.epoch,t.id)
    this.run('delete from swarm_waits where task=?',t.id)
    if (t.observation_during_repair || t.observation_during_work) claimed.observationOnly = true
    if (t.observation_during_work) claimed.observationDuringWork = true
    this.extraChecks.delete(t.id)
    if (t.extra_check) {
      this.extraChecks.add(t.id)
      claimed.extraCheck = true
    }
    if (t.issue_build) claimed.issueBuild = true
    if (t.scoped_review) claimed.scopedReview = true
    if (t.watched_repair) claimed.watchedRepair = true
    if (t.build_consultation) claimed.buildConsultation = true
    return claimConversationWork(this,claimed)
  }
  guard(t: Row) {
    if (t.parent && !publicIssueHandoffAllowed(this, t.id)) throw Error('The public-issue handoff is no longer authorized.')
    if (obsoleteConversationAttempt(this,t) || t.parent && this.rows(
      'select 1 from conversation_work w join tasks lead on lead.id=w.task where lead.root=? and w.revision!=w.applied and w.revision>1',t.root,
    ).length) throw Error('Work instructions changed or cancellation was requested')
    if (
      parentCancelled(this, t.id) || !this.rows(
        "select 1 from tasks t join roots r on t.root=r.id,pack p where t.id=? and t.epoch=? and t.state='running' and r.cancelled=0 and p.paused=0",
        t.id,
        t.epoch,
      ).length
    )
      throw Error('Run stopped')
  }
  settleSleep() {
    for (const gap of sleepGapsAfter(this.sleepSeq)) {
      this.run("update tasks set slept=slept+min(?,max(0,?-started)) where state='running' and started is not null", gap.ms, gap.end)
      this.sleepSeq = gap.seq
    }
  }
  // Says which budget ran out. `held` requests are kept back for the lead agent.
  budgetError(root: string, held = 0) {
    const r = this.one('select requests,budget_windows*request_limit cap,budget_windows*? ms from roots where id=?', limits.computeMs, root)
    if (r.cap === null || r.requests < r.cap - held) return new JobBudgetError(`This job used its ${r.ms / 60_000} minutes of runtime.`)
    const kept = r.requests < r.cap ? `; the other ${r.cap - r.requests} are held for the lead agent` : ''
    return new JobBudgetError(`This job used ${r.requests} of its ${r.cap} model requests${kept}.`)
  }
  reserve(t: Row, native = false) {
    this.guard(t)
    this.settleSleep()
    const elapsed = this.one(
      "select coalesce(sum(?-started-slept),0) as ms from tasks where root=? and state='running'",
      now(),
      t.root,
    ).ms
    const parallelChild = t.parent && this.rows('select 1 from consultations c join consultations sibling on sibling.continuation=c.continuation and sibling.child!=c.child where c.child=? limit 1', t.id).length
    if (
      !this.run(
        'update roots set requests=requests+1,native_turns=native_turns+? where id=? and (request_limit is null or requests<budget_windows*request_limit-?) and ms+?<budget_windows*?',
        Number(native),
        t.root,
        Number(Boolean(parallelChild)),
        elapsed,
        limits.computeMs,
      ).changes
    )
      throw this.budgetError(t.root, Number(Boolean(parallelChild)))
  }
  finish(t: Row, state: string, settleSwarmWake = true) {
    this.settleSleep()
    const active = this.rows(
      "select started,slept from tasks where id=? and epoch=? and state='running'",
      t.id,
      t.epoch,
    )[0]
    if (active) {
      if (state==='completed' || state==='review_pending') state=unsettledState(this,t.id) ?? state
      this.run(
        'update roots set ms=ms+? where id=?',
        Math.max(0, now() - active.started - active.slept),
        t.root,
      )
      this.run('update tasks set state=?,started=NULL where id=?', state, t.id)
      if (['completed','blocked','interrupted','review_pending','cancelled','failed'].includes(state)) reinstateUnknownWrites(this,t.root)
      if (settleSwarmWake && ['completed','queued','waiting_for_event'].includes(state))
        this.run('update swarm_wakes set consumed=1 where task=? and claim_epoch=?',t.id,t.epoch)
      if (state === 'completed') wakeCompletedBuildReview(this,t.id)
      finishConversationWork(this,t,state)
      if (t.parent && state!=='queued' && this.rows('select 1 from swarm_workers where task=?',t.id).length)
        releaseOrphanSwarmWaits(this,t.root)
    }
  }
  private memberTaskBranches(member: string) {
    return this.rows(
      `with recursive branch(id) as (
      select t.id from tasks t join threads h on h.id=t.thread
       where t.owner=? or h.owner=? or h.peer=? or exists(select 1 from groups g,json_each(g.members) j where g.id=h.id and j.value=?)
      union select h.task from message_handoffs h where h.recipient=?
      union select t.id from tasks t join branch b on t.parent=b.id
      union select c.continuation from consultations c join branch b on b.id=c.child where c.continuation is not null and not exists(select 1 from consultations sibling where sibling.continuation=c.continuation and sibling.child!=c.child))
      select t.* from tasks t join branch b on b.id=t.id`,
      member,
      member,
      member,
      member,
      member,
    )
  }
  private memberReplyTurns(member: string) {
    return this.rows(`select c.id from conversation_turns c join threads h on h.id=c.thread
      where c.state in ('queued','running') and (c.member=? or h.owner=? or h.peer=?
      or exists(select 1 from groups g,json_each(g.members) j where g.id=h.id and j.value=?))`,
      member, member, member, member)
  }
  memberArchiveImpact(member: string) {
    this.one('select id from active_agents where id=?', member)
    const tasks = this.memberTaskBranches(member).filter(task => !['completed','cancelled'].includes(task.state))
    const replies = this.memberReplyTurns(member)
    const chatRoutines = this.rows(`select r.id from chat_routines r left join chat_routine_controls c on c.routine=r.id
      where r.member=? and r.stopped=0 and (r.next_at is not null or c.paused_next is not null)`, member)
    const watches = this.rows("select id from github_watches where member=? and status='watching'", member)
    const packSchedules = this.rows('select id from routines where member=? and enabled=1', member)
    const monitoring = this.rows('select 1 from pack_resident where member=? and enabled=1', member).length > 0
    const previous = this.rows('select result from commands where id=?', 'member-archive:' + member)[0]?.result
    const ids = [tasks, replies, chatRoutines, watches, packSchedules].map(rows => rows.map(row => row.id).sort())
    return {
      token: digest(JSON.stringify([member, previous, ids, monitoring])),
      tasks: tasks.length, replies: replies.length, chatRoutines: chatRoutines.length,
      watches: watches.length, packSchedules: packSchedules.length, monitoring,
    }
  }
  removeMember(member: string) {
    this.one('select id from agents where id=?', member)
    const removed = now()
    if (!this.run('insert or ignore into removed_members values(?,?)', member, removed).changes) return []
    this.run('insert or replace into commands values(?,?)', 'member-archive:' + member, uuid())
    // A group is kept as a whole conversation. Stop only affected branches of a shared root.
    const affected = this.memberTaskBranches(member)
    const replies = this.stopMemberReplies(member)
    for (const {id} of this.rows("select id from github_watches where member=? and status='watching'", member)) {
      this.run("update github_watches set status='paused',generation=generation+1 where id=?", id)
      recordStop(this,id,{by:'wolfpack'},removed)
    }
    const ids = JSON.stringify(affected.map((t) => t.id))
    for (const t of affected)
      if (t.state === 'running') this.finish(t, 'cancelled')
    this.run(
      "update tasks set state='cancelled' where state not in ('completed','cancelled') and id in (select value from json_each(?))",
      ids,
    )
    this.run(
      "update cards set state='cancelled' where state in ('pending','queued') and task in (select value from json_each(?))",
      ids,
    )
    this.run(
      "update operations set state='cancelled' where state='pending' and task in (select value from json_each(?))",
      ids,
    )
    this.run(
      'delete from switches where thread not in (select id from active_threads)',
    )
    this.run(
      `update outbox set state=case when tries=0 then 'cancelled' else 'unknown' end, tries=max(tries,?)
      where state not in ('persisted','expired','cancelled') and (json_extract(body,'$.from')=? or json_extract(body,'$.to')=? or json_extract(body,'$.task') in (select value from json_each(?)))`,
      limits.retries + 1,
      member,
      member,
      ids,
    )
    settleWaitingTeams(this)
    for (const parent of this.rows(
      "select * from tasks where state='waiting_for_teammate' and (select count(*) from consultations where continuation=tasks.id)<=1 and id in (select parent from tasks where state='cancelled' and id in (select value from json_each(?)))",
      ids,
    )) {
      this.run("update tasks set state='blocked' where id=?", parent.id)
      this.event(parent.thread, parent.id, 'system', 'outcome', {
        text: 'Consultation stopped because an agent was removed.',
      })
    }
    return replies
  }
  stopMemberReplies(member: string): string[] {
    const replies = this.memberReplyTurns(member).map(turn => turn.id as string)
    if (replies.length)
      this.run("update conversation_turns set state='stopped',finished=? where id in (select value from json_each(?))",
        now(), JSON.stringify(replies))
    return replies
  }
  cancel(root: string) {
    this.run('update roots set cancelled=1 where id=?', root)
    for (const t of this.rows(
      "select * from tasks where root=? and state='running'",
      root,
    ))
      this.finish(t, 'cancelled')
    this.run(
      "update tasks set state='cancelled' where root=? and state not in ('completed','cancelled')",
      root,
    )
    this.run(
      "update cards set state='cancelled' where state in ('pending','queued') and task in (select id from tasks where root=?)",
      root,
    )
    this.run(
      "update operations set state='cancelled' where state='pending' and task in (select id from tasks where root=?)",
      root,
    )
    reinstateUnknownWrites(this, root, true)
  }
  private buildQuestionRoute(thread: string) {
    const routes = this.rows(`select h.id thread,a.id member,a.name from active_threads source
      join issue_build_members b on b.member=source.owner
      join roster_agents a on a.id=b.builder join app_threads h on h.owner=a.id
      where source.id=? and source.peer is null and h.peer is null
        and not exists(select 1 from groups g where g.id=h.id)
        and not exists(select 1 from councils c where c.id=h.id)`, thread)
    return routes.length === 1 ? routes[0] : undefined
  }
  ownerQuestionTarget(task: Row) {
    const side = sideOfRoot(this,task.root)
    const lead = side ? {thread:side.parent} : this.one('select thread from tasks where root=? and parent is null order by rowid limit 1', task.root)
    // Active parallel-build blockers belong to the backlog lead; recovery handles their legacy cards.
    const route = builderQuestionLead(this,task) ? undefined : this.buildQuestionRoute(lead.thread)
    const asker = this.one('select name from active_agents where id=?', task.owner)
    const alias = route && this.rows('select 1 from issue_build_members where member=? and builder=?', task.owner, route.member).length > 0
    return {
      thread: route?.thread ?? lead.thread,
      author: alias ? route.member : task.owner,
      name: alias ? route.name : side ? `${asker.name} (side quest: ${side.goal.slice(0,120)})` : asker.name,
      ...(route && { routedBuildQuestion: true }),
    }
  }
  routeExistingBuildQuestions() {
    const cards = this.rows(`select c.id,c.task,c.scope,t.owner,t.root from cards c join tasks t on t.id=c.task
      join roots r on r.id=t.root
      join active_threads h on h.id=coalesce(json_extract(c.scope,'$.originThread'),
        (select thread from tasks lead where lead.root=t.root and lead.parent is null order by lead.rowid limit 1))
      join issue_build_members b on b.member=h.owner
      where c.kind='input' and c.state='pending' and t.state='waiting_for_input' and r.cancelled=0
        and json_extract(c.scope,'$.assignmentQuestion')=1`)
    for (const card of cards) {
      const target = this.ownerQuestionTarget({id:card.task,root:card.root,owner:card.owner})
      if (!target.routedBuildQuestion) continue
      const scope = JSON.parse(card.scope)
      this.run('update cards set scope=? where id=?', JSON.stringify({ ...scope, originThread: target.thread, askedBy: target.name }), card.id)
      this.event(target.thread, card.task, target.author, 'card', {
        id: card.id, ownerQuestion: true, notifyOwner: true, text: scope.question, routedBuildQuestion: true,
      })
    }
  }
  askOwner(t: Row, question: string, answers?: string[], nextStep?: string, context?: string, answerLabels?: string[], approval=false) {
    const existing=this.rows("select id,json_extract(scope,'$.question') question from cards where task=? and kind='input' and state='pending'",t.id)[0]
    if (existing?.question===question && !approval) return existing.id as string
    const scope={...this.questionScope(t,{question,answers,nextStep,context,answerLabels}),...(approval && {approval})}
    if (existing) return queueQuestion(this,t,scope)
    const id=uuid()
    this.run("insert into cards(id,task,kind,scope,state) values(?,?,'input',?,'pending')",id,t.id,JSON.stringify(scope))
    this.announceQuestion(t,id)
    return id
  }
  questionScope(t: Row, {question,answers,nextStep,context,answerLabels}: {question:string; answers?:string[]; nextStep?:string; context?:string; answerLabels?:string[]}) {
    const target = this.ownerQuestionTarget(t)
    return {question,...(context && {context}),...(nextStep && {nextStep}),...(answers && {answers:[...new Set(answers)]}),...(answerLabels && {answerLabels}),askedBy:target.name,assignmentQuestion:true,originThread:target.thread}
  }
  // A wolf's lessons are read before the owner hears about a card. settleTaught calls this again with the outcome.
  announceQuestion(t: Row, id: string, {checked=false,quiet=false}: {checked?:boolean; quiet?:boolean} = {}) {
    if (!checked && heldForLesson(this,this.ownerQuestionTarget(t).author,id)) return
    const {question,originThread} = JSON.parse(this.one('select scope from cards where id=?',id).scope)
    this.event(t.thread,t.id,t.owner,'card',{id,ownerQuestion:true,notifyOwner:!quiet && t.thread===originThread,text:question})
    const target = this.ownerQuestionTarget(t)
    if (target.thread!==t.thread) this.event(target.thread,t.id,target.author,'card',{
      id,ownerQuestion:true,notifyOwner:!quiet,text:question,...(target.routedBuildQuestion && {routedBuildQuestion:true}),
    })
  }
  private acknowledgeTeamMessages(thread:string, task:string, owner:string, recipients:number, interval:number) {
    this.event(thread,task,owner,'text',{
      text:`Queued a message for ${recipients} ${recipients===1 ? 'teammate' : 'teammates'}, spaced at least ${interval/1000} seconds apart.`,
    })
  }
  answerAssignmentQuestion(card:Row, answer:string, typed=false, {lesson,signedIn}:{lesson?:string; signedIn?:boolean}={}) {
    const batch = this.rows("select * from team_message_batches where task=? and message=''",card.task)[0]
    const message = answer.trim()
    // Older clients can still show the generic continuation shortcut.
    if (batch && message==='Continue any useful work that does not require the missing detail. Leave blocked steps on hold and tell me what remains.')
      throw Error('Write the message you want to send to the Pack.')
    if (batch && (!message || message.length>2000))
      throw Error('Enter a message of 1 to 2,000 characters.')
    const overruled = this.rows("select 1 from cards where id=? and state='screened'",card.id).length > 0
    if (overruled) checkOverrule(this,card.task)
    if (!this.run(`update cards set state='submitted',answer=? where id=? and version=? and state=? and exists(select 1 from tasks t join roots r on r.id=t.root where t.id=cards.task
      and (?='screened' or t.state not in ('completed','cancelled','failed')) and r.cancelled=0)`,JSON.stringify({answer,...(typed && {typed}),...(lesson && {lesson}),...(signedIn && {signedIn})}),card.id,card.version,overruled ? 'screened' : 'pending',overruled ? 'screened' : 'pending').changes)
      throw Error('This question is already closed.')
    this.event(card.thread,card.task,'owner','text',{text:answer,request:card.id,...(lesson && {lesson})})
    pressGrantCard(this,card.id,answer)
    if (batch) {
      this.run('update team_message_batches set message=? where task=?',message,card.task)
      this.run("update tasks set state='waiting_for_teammate' where id=?",card.task)
      const task = this.one('select owner from tasks where id=?',card.task)
      this.acknowledgeTeamMessages(card.thread,card.task,task.owner,JSON.parse(batch.recipients).length,batch.interval)
      return
    }
    continueWithAnswer(this,card.id,card.task)
    postNextQuestion(this,card.task)
  }
  canAskInput(t: Row) {
    return this.one(
      "select count(*) n from cards c join tasks t on t.id=c.task where t.root=? and c.kind='input' and c.state not in ('screened','replaced','queued')",
      t.root,
    ).n < limits.clarifications
  }
  card(t: Row, kind: string, scope: Record<string, unknown>) {
    if (kind === 'input' && !scope.assignmentQuestion && !this.canAskInput(t))
      throw Error('Root input round limit reached')
    const id = uuid()
    this.run(
      "insert into cards(id,task,kind,scope,state) values(?,?,?,?,'pending')",
      id,
      t.id,
      kind,
      JSON.stringify(scope),
    )
    this.event(t.thread, t.id, t.owner, 'card', { id, ...(scope.assignmentQuestion===true && {ownerQuestion:true,notifyOwner:t.thread===scope.originThread,text:scope.question}) })
    return id
  }
  // A client that never saw the reply sends the same answer again. It is already saved.
  repeatsAnswer(id: string, kind: 'input' | 'choice', version: number, answer: string, custom?: boolean) {
    const saved = this.rows(
      "select answer from cards where id=? and kind=? and version=? and state='submitted'",
      id,
      kind,
      version,
    )[0]
    if (!saved?.answer) return false
    const decision = JSON.parse(saved.answer)
    return decision.answer === answer && (custom === undefined || decision.custom === custom)
  }
  choice(id: string, version: number, answer: string, custom: boolean) {
    if (this.repeatsAnswer(id, 'choice', version, answer, custom)) return
    const c = this.one(
      "select * from cards where id=? and kind='choice' and version=?",
      id,
      version,
    )
    const task = this.one(
      'select t.* from tasks t join roots r on r.id=t.root join active_threads h on h.id=t.thread where t.id=? and r.cancelled=0',
      c.task,
    )
    if (c.state !== 'pending' || task.state !== 'waiting_for_input')
      throw Error('This decision is already closed')
    const scope = JSON.parse(c.scope)
    for (const a of scope.options)
      this.one(
        'select id from artifacts where id=? and version=?',
        a.id,
        a.version,
      )
    if (
      !answer.trim() ||
      (!custom && !scope.options.some((a: Row) => a.id === answer))
    )
      throw Error('Choose a displayed variant or enter a response')
    const decision = { custom, answer, version, options: scope.options }
    this.run(
      "update cards set answer=?,state='submitted' where id=?",
      JSON.stringify(decision),
      id,
    )
    this.event(task.thread, task.id, 'owner', 'decision', decision)
    this.run(
      "update tasks set input=?,state='queued' where id=?",
      'Continue after the owner’s decision: ' +
        (custom
          ? answer
          : scope.options.find((a: Row) => a.id === answer).label),
      task.id,
    )
  }
  knowledgeDir() {
    const dir = join(this.dir, 'knowledge')
    if (
      !lstatSync(dir).isDirectory() ||
      realpathSync(dir) !== join(realpathSync(this.dir), 'knowledge')
    )
      throw Error('Shared knowledge folder moved or linked')
    return dir
  }
  noteNames() {
    return readdirSync(this.knowledgeDir(), { withFileTypes: true })
      .filter(
        (entry) => entry.isFile() && /^[\w -]{1,80}\.md$/.test(entry.name),
      )
      .map((entry) => entry.name)
  }
  notes() {
    this.knowledge.sync()
    return this.rows(
      'select d.name,v.body text from knowledge_docs d join knowledge_versions v on v.id=d.head where d.active=1 order by d.name',
    )
  }
  writeNote(op: Row) {
    const { title, text } = JSON.parse(op.args)
    if (!/^[\w -]{1,80}$/.test(title)) throw Error('Invalid note title')
    const path = join(this.knowledgeDir(), title + '.md')
    const tmp = join(this.dir, '.note-' + op.id)
    if (!existsSync(tmp)) writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 })
    try {
      linkSync(tmp, path)
    } catch (e) {
      if (
        (e as NodeJS.ErrnoException).code !== 'EEXIST' ||
        lstatSync(path).ino !== lstatSync(tmp).ino
      )
        throw Error('A different note already exists')
    }
    this.tx(() => {
      this.knowledge.recordCreation(title + '.md', text, op.id, path)
      this.run("update operations set state='completed' where id=?", op.id)
    })
    unlinkSync(tmp)
  }
}
