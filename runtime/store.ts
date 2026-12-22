import { isTokenPassModel } from './token-pass.ts'
import { defaultPackColor } from './pack-colors.ts'
import { recoverSwarmWaits, releaseOrphanSwarmWaits, swarmSchema } from './swarm-state.ts'
import { reviewReadySchema } from './apps/watch-review-ready.ts'
import { coordinationMigration } from './job-coordination.ts'
import { jobToolAllowance, jobToolkitCalls, migrateJobBudgetRenewals } from './job-budget-renewals.ts'
import { applyMigrations } from './migrations.ts'
import { claimOwnerGoalWakes, durableGoalSchema, goalForTask, hasPendingOwnerGoalWake, recoverOwnerGoalWaits, signalOwnerGoal } from './durable-goals.ts'
import { requestedReadOnlyScope } from './read-only.ts'
import { nativeXHandoffIntent, requestsNativeX } from './x-dm-intent.ts'
import { connectedMessageIntent, connectedScheduleIntent } from './connected-message.ts'
import { assertCouncilActive, councilSettingsSchema } from './council-settings.ts'
import { councilOutputSchema } from './council-outputs.ts'
import { councilRequestSchema } from './council-convene.ts'
import type { CopiedChatQuote } from './issue-chat-context.ts'
import { liveMessageSchema } from './live-messages.ts'
import { pruneSyncLog, syncFeedSchema } from './sync-feed.ts'
import { messageReactionSchema } from './message-reactions.ts'
import { councilRecipients, councilSchema, isCouncil } from './council.ts'
import { deckSchema } from './deck.ts'
import { hearingSchema } from './council-hearing.ts'
import { assertGroupActive, directMention, groupFormat, groupRoomSchema, startRound, startsRound, upgradeGroupRoom } from './group-room.ts'
import { seatSchema } from './council-seat.ts'
import { packResidentSchema } from './pack-resident.ts'
import { assignmentDisplayTitle } from './assignment-title.ts'
import { claimConversationWork, conversationHasUnconfirmedEffects, conversationSchema, finishConversationWork, obsoleteConversationAttempt, reconcileConversationCancellation, switchWaitingConversationWork } from './conversation-work.ts'
import { noteRestart } from './restart-recovery.ts'
import { taskInboxSchema } from './task-inbox.ts'
import { watchSignalSchema } from './watch-signals.ts'
import { ensurePageAccessColumns, pageSchema } from './pages.ts'
import { wateringSchema } from './watering-hole.ts'
import { pageInteractionSchema } from './page-interactions.ts'
import { ownerReportPageSchema } from './owner-report-page.ts'
import { routinePageReportsSchema } from './routine-page-report-schema.ts'
import { councilWatchSchema } from './council-watch.ts'
import { modelUsageSchema } from './model-usage.ts'
import { taskTraceSchema } from './task-trace.ts'
import { watchMergeRequestSchema } from './apps/watch-merge.ts'
import { issueBatchMigration, serialIssueBatchSchema, issueBuildLimit, prJobDraftSchema } from './issue-batches.ts'
import { telegramOwnerMigration } from './telegram-owner.ts'
import { denSchema } from './den-schema.ts'
import { packExtensionsSchema } from './extensions/installed.ts'
import { slackConversationMigration } from './slack-dm.ts'
import { migrateIssueBuildWorkflow, wakeCompletedBuildReview } from './issue-autonomy.ts'
import { builderQuestionLead, issueBuilderViewSchema } from './issue-builder-view.ts'
import { issueBuildsConflict } from './issue-build-scope.ts'
import { contextExpiredFunction, expiredTaskFunction } from './source-context.ts'
import { requestsPublishedReview } from './pr-review-handoff.ts'
import { migrateWatchPolling } from './apps/watch-policy.ts'
import { managedPRWaitSchema } from './apps/managed-pr-wait.ts'
import { migrateApps, migrateAppAccess, migrateWatchFeedback, migrateWatchCare, migrateWatchMerge } from './apps/schema.ts'
import { workMigration, captureHandoff, recordWorkReply } from './work-handoffs.ts'
import { publicIssueHandoffAllowed, publicIssueHandoffSchema } from './public-issue-handoff.ts'
import { modelReviewStillAuthorized } from './workshop/model-finding.ts'
import { addressesPermissionsResident } from './workshop/permissions-cases.ts'
import { migrateConsultations, resumeAfterConsultations, settleWaitingTeams } from './parallel-consultations.ts'
import { profileMigration } from './teammate-profile.ts'
import { firstAssignmentMigration } from './first-assignment.ts'
import {
  documentSchema,
  requestedDocument,
  recoverDocumentDecisions,
} from './document-proposals.ts'
import { agentInstructionMigration } from './agent-instructions.ts'
import { workspaceMigration, migrateWorkspaceLocation } from './pack-config.ts'
import { readAccountPacket } from './account-packet.ts'
import { inheritAccess, migrateNestedSourceLineage } from './toolkit/access.ts'
import { chatRoutineControlsSchema, chatRoutineMigration, staleRoutineTick } from './chat-routines.ts'
import { slackReportRoutineSchema } from './slack-report-routines.ts'
import { chiefReleaseGoalMigration, releaseGoalMigration, releaseGoalWakeMigration, wakeReleaseGoalFromTeammate } from './release-goals.ts'
import { sentryPrReviewSchema } from './sentry-pr-reviews.ts'
import { packOutcomesSchema } from './pack-outcomes.ts'
import { migrateWorkWatchFacts, migrateWorkWatchSignals, workWatchMigration } from './work-watches.ts'
import { workBriefMigration } from './work-brief.ts'
import { codingMigration } from './toolkit/coding/settings.ts'
import { toolkitSchema, integrationMigration, chromeReceiptMigration, windowReceiptMigration } from './toolkit/schema.ts'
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
import { canSendTeamNote, teamMessageMigration } from './team-messages.ts'
import {
  installSourceContext,
  sourcesFor,
  rememberSources,
  reconcileSources,
  taskExpired,
} from './source-context.ts'
import { workingSchema, workingCommand } from './working-note.ts'
import {
  profileDeclaration,
  profileDeclarations,
  profileSchema,
  upgradeProfileDeclarations,
} from './profile-facts.ts'
import { memorySchema, notebook } from './private-memory.ts'
import { SemanticIndex, semanticSchema } from './semantic.ts'
import { Knowledge, knowledgeSchema } from './knowledge.ts'
import { lookupPeople, personFactStatement, xPersonRequest } from './people.ts'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { randomUUID as uuid, createHash } from 'node:crypto'
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  lstatSync,
  linkSync,
  unlinkSync,
  existsSync,
  realpathSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { packEnvelope as envelope, type PackEnvelope as Envelope } from './pack-envelope.ts'
import type { Binding } from './providers.ts'
import { observeSleep, sleepGapsAfter } from './awake-clock.ts'
type Row = Record<string, any>
export class JobBudgetError extends Error {
  constructor() {
    super('This task reached its model-call or runtime budget. Continue it with a fresh allowance.')
  }
}
export const limits = {
  global: 12,
  pack: 8,
  membership: 1,
  children: 8,
  depth: 2,
  messages: 40,
  requests: 24,
  clarifications: 2,
  reviews: 2,
  retries: 2,
  computeMs: 1800000,
}
export const bindingSchema = z
  .object({
    provider: z.enum([
      'openai',
      'anthropic',
      'openrouter',
      'vercel-token-pass',
      'ollama',
      'codex-local',
      'codex-account',
      'claude-code',
      'antigravity',
    ]),
    model: z.string().regex(/^[\w.:/-]{1,120}$/),
    effort: z.string().regex(/^[a-z][a-z0-9-]{0,15}$/).optional(),
  })
  .strict()
  .refine(binding=>binding.provider!=='vercel-token-pass'||isTokenPassModel(binding.model), {message:'This model is outside the Token Pass catalog.',path:['model']})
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
  constructor(base: string, id: string, name?: string) {
    this.id = uid(id)
    this.dir = join(base, id)
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    if (
      lstatSync(this.dir).isSymbolicLink() ||
      realpathSync(this.dir) !== join(realpathSync(base), id)
    )
      throw Error('Invalid Pack directory')
    this.db = new DatabaseSync(join(this.dir, 'state.sqlite'))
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
    const version = this.one('pragma user_version').user_version
    if (version === 0)
      this.db.exec(`
      BEGIN;
      CREATE TABLE pack(name TEXT NOT NULL, paused INTEGER DEFAULT 0);
      CREATE TABLE agents(id TEXT PRIMARY KEY,name TEXT,role TEXT,avatar TEXT,memory TEXT,binding TEXT,peer TEXT UNIQUE);
      CREATE TABLE threads(id TEXT PRIMARY KEY,owner TEXT REFERENCES agents,peer TEXT REFERENCES agents, binding TEXT,file TEXT,root TEXT,unique(owner,peer));
      CREATE TABLE roots(id TEXT PRIMARY KEY,objective TEXT,requests INTEGER DEFAULT 0,messages INTEGER DEFAULT 0,ms INTEGER DEFAULT 0,cancelled INTEGER DEFAULT 0);
      CREATE TABLE tasks(id TEXT PRIMARY KEY,root TEXT REFERENCES roots,owner TEXT REFERENCES agents,thread TEXT REFERENCES threads,parent TEXT REFERENCES tasks,depth INTEGER,state TEXT,input TEXT,criteria TEXT,started INTEGER,epoch INTEGER DEFAULT 0);
      CREATE TABLE events(id TEXT PRIMARY KEY,thread TEXT REFERENCES threads,task TEXT REFERENCES tasks,author TEXT,kind TEXT,body TEXT,at INTEGER);
      CREATE INDEX timeline ON events(thread,at);
      CREATE TABLE segments(id TEXT PRIMARY KEY,thread TEXT REFERENCES threads,task TEXT REFERENCES tasks,binding TEXT,native TEXT,file TEXT,leaf TEXT,manifest TEXT);
      CREATE TABLE outbox(id TEXT PRIMARY KEY,body TEXT,state TEXT,tries INTEGER DEFAULT 0,next INTEGER DEFAULT 0);
      CREATE TABLE inbox(sender TEXT,id TEXT,PRIMARY KEY(sender,id));
      CREATE TABLE operations(id TEXT PRIMARY KEY,task TEXT REFERENCES tasks,kind TEXT,args TEXT,state TEXT);
      CREATE TABLE cards(id TEXT PRIMARY KEY,task TEXT REFERENCES tasks,kind TEXT,scope TEXT,state TEXT,answer TEXT,version INTEGER DEFAULT 1);
      CREATE TABLE artifacts(id TEXT PRIMARY KEY,version TEXT,bytes BLOB,label TEXT);
      CREATE TABLE grants(ref TEXT PRIMARY KEY,member TEXT REFERENCES agents,scope TEXT,enabled INTEGER DEFAULT 0);
      CREATE TABLE commands(id TEXT PRIMARY KEY,result TEXT);
      PRAGMA user_version=1;COMMIT;`)
    else if (version > 98) throw Error('Unsupported Pack schema')
    if (version < 2)
      this.db.exec(`BEGIN;ALTER TABLE threads ADD COLUMN previous_binding TEXT;
      CREATE TABLE registrations(path TEXT PRIMARY KEY,name TEXT);
      CREATE TABLE groups(id TEXT PRIMARY KEY REFERENCES threads, members TEXT);
      CREATE TABLE rejection(reason TEXT PRIMARY KEY,count INTEGER);
      PRAGMA user_version=2;COMMIT;`)
    if (version < 3)
      this.db.exec(
        `BEGIN;CREATE TABLE switches(thread TEXT PRIMARY KEY REFERENCES threads,binding TEXT,grant_ref TEXT);PRAGMA user_version=3;COMMIT;`,
      )
    if (version < 4)
      this.db.exec(
        `BEGIN;CREATE TABLE reports(id TEXT PRIMARY KEY,task TEXT REFERENCES tasks,version TEXT,content TEXT,status TEXT);PRAGMA user_version=4;COMMIT;`,
      )
    if (version < 5)
      this.db.exec(
        'BEGIN; ALTER TABLE roots ADD COLUMN native_turns INTEGER NOT NULL DEFAULT 0; PRAGMA user_version=5; COMMIT;',
      )
    if (version < 6)
      this.tx(() => {
        this.db.exec(`
        CREATE TABLE removed_members(member TEXT PRIMARY KEY REFERENCES agents, removed_at INTEGER NOT NULL);
        CREATE VIEW active_agents AS SELECT a.*,a.rowid-1 AS portrait_index FROM agents a WHERE NOT EXISTS(SELECT 1 FROM removed_members m WHERE m.member=a.id);
        CREATE VIEW active_threads AS SELECT h.* FROM threads h WHERE NOT EXISTS(SELECT 1 FROM removed_members m WHERE m.member=h.owner OR m.member=h.peer OR EXISTS(SELECT 1 FROM groups g,json_each(g.members) j WHERE g.id=h.id AND j.value=m.member));
        CREATE TABLE owner_relays(member TEXT NOT NULL REFERENCES agents,label TEXT NOT NULL,audience TEXT REFERENCES agents,payload TEXT NOT NULL,source TEXT NOT NULL REFERENCES events,PRIMARY KEY(member,label));
        PRAGMA user_version=6;`)
        for (const e of this.db
          .prepare(
            "select e.id,e.body,a.id member,a.name from events e join threads h on h.id=e.thread join agents a on a.id=h.owner where e.author='owner' and e.kind='text' and h.peer is null and not exists(select 1 from groups g where g.id=h.id) order by e.rowid",
          )
          .iterate()) {
          const permission = relayPermission(
            JSON.parse(String(e.body)).text,
            String(e.name),
          )
          if (!permission) continue
          this.run(
            'delete from owner_relays where member=? and label=?',
            e.member,
            permission.label,
          )
          if (
            permission.text &&
            (!permission.audience ||
              (!permission.namedOnly &&
                ['this pack', 'my pack', 'the pack'].includes(
                  permission.audience,
                )))
          )
            this.run(
              'insert into owner_relays values(?,?,NULL,?,?)',
              e.member,
              permission.label,
              permission.text,
              e.id,
            )
        }
      })
    if (version < 7)
      this.tx(() => {
        this.db.exec(`
        CREATE TABLE consultations(child TEXT PRIMARY KEY REFERENCES tasks,request TEXT UNIQUE NOT NULL REFERENCES events,continuation TEXT UNIQUE REFERENCES tasks,answer TEXT REFERENCES events);
        CREATE TABLE teammate_preferences(member TEXT REFERENCES agents,topic TEXT,rule TEXT NOT NULL,source TEXT UNIQUE REFERENCES events,PRIMARY KEY(member,topic));
        INSERT INTO consultations(child,request,answer)
          SELECT child.id,request.id,(select e.id from events e where e.task=child.id and e.author=child.owner and e.kind='text' and json_extract(e.body,'$.message') is not null order by e.rowid limit 1)
          FROM outbox o JOIN tasks child ON child.id=json_extract(o.body,'$.task')
          JOIN events request ON request.id=json_extract(o.body,'$.parent') AND request.author='owner' AND request.kind='text'
          WHERE json_extract(o.body,'$.kind')='question'
          AND child.criteria IN ('Answer the question using what you know. If you need context, say what is missing.','Return a concise recommendation with reasoning')
          AND NOT EXISTS(SELECT 1 FROM reports r WHERE r.task=child.id AND r.status!='proposed');
        UPDATE tasks SET state='completed' WHERE state='review_pending' AND id IN (SELECT child FROM consultations WHERE answer IS NOT NULL);
        PRAGMA user_version=7;`)
        for (const e of this.rows(
          "select e.id,e.body,h.owner from events e join threads h on h.id=e.thread where e.kind='text' and e.author='owner' and h.peer is null and not exists(select 1 from groups g where g.id=h.id) order by e.rowid",
        ))
          this.rememberPreference(e.owner, e.id, JSON.parse(e.body).text)
      })
    if (version < 8)
      this.db.exec(`BEGIN;
      CREATE TABLE message_handoffs(task TEXT PRIMARY KEY REFERENCES tasks,recipient TEXT NOT NULL REFERENCES agents,label TEXT NOT NULL,child TEXT UNIQUE REFERENCES tasks);
      CREATE TABLE held_messages(child TEXT PRIMARY KEY REFERENCES tasks,payload TEXT NOT NULL,source TEXT NOT NULL REFERENCES events);
      PRAGMA user_version=8;COMMIT;`)
    if (version < 9)
      this.tx(() => {
        this.db.exec(`ALTER TABLE agents ADD COLUMN color TEXT;
          ALTER TABLE consultations ADD COLUMN owner_question TEXT;
          CREATE TABLE hidden_messages(event TEXT PRIMARY KEY REFERENCES events);
          PRAGMA user_version=9;`)
        for (const row of this.rows(
          'select c.child,c.request,t.owner from consultations c join tasks t on t.id=c.child where c.answer is null',
        ))
          this.captureOwnerQuestion(row.child, row.request, row.owner)
      })
    if (version < 10) this.tx(() => this.db.exec(knowledgeSchema))
    if (version < 11) this.tx(() => this.db.exec(memorySchema))
    if (version < 12) this.tx(() => this.db.exec(semanticSchema))
    if (version < 13) this.tx(() => installSourceContext(this))
    if (version < 14) this.tx(() => this.db.exec(workingSchema))
    if (version < 15)
      this.tx(() =>
        this.db.exec(`
      ALTER TABLE owner_relays RENAME TO legacy_owner_relays;
      CREATE TABLE owner_relays(member TEXT NOT NULL REFERENCES agents,label TEXT NOT NULL,audience TEXT REFERENCES agents,payload TEXT NOT NULL,source TEXT PRIMARY KEY REFERENCES events);
      INSERT INTO owner_relays SELECT * FROM legacy_owner_relays;
      DROP TABLE legacy_owner_relays;
      CREATE UNIQUE INDEX relay_by_audience ON owner_relays(member,label,coalesce(audience,''));
      CREATE TABLE IF NOT EXISTS relay_decisions(source TEXT PRIMARY KEY REFERENCES events);
      INSERT OR IGNORE INTO relay_decisions SELECT source FROM owner_relays;
      PRAGMA user_version=15;
    `),
      )
    if (version < 16)
      this.tx(() => {
        this.db.exec(profileSchema)
        for (const e of this.rows(
          `select e.id,h.owner,json_extract(e.body,'$.text') text from events e join threads h on h.id=e.thread
           where e.kind='text' and e.author='owner' and h.peer is null and length(json_extract(e.body,'$.text'))<=320
           and not exists(select 1 from groups g where g.id=h.id) and not exists(select 1 from hidden_messages m where m.event=e.id)
           and json_extract(e.body,'$.workingRequest') is null order by e.rowid`,
        )) {
          const fact = profileDeclaration(e.text)
          if (fact) this.saveProfileFact(e.owner, e.id, fact)
        }
      })
    if (version < 17)
      this.tx(() => {
        // Recover only newly recognized owner declarations. A previously
        // recognized field might have been explicitly removed on v16.
        const seen = new Set<string>()
        for (const e of this.rows(
          `select e.id,h.owner,a.name,json_extract(e.body,'$.text') text from events e join threads h on h.id=e.thread join agents a on a.id=h.owner
           where e.kind='text' and e.author='owner' and h.peer is null and length(json_extract(e.body,'$.text'))<=320
           and not exists(select 1 from groups g where g.id=h.id) and not exists(select 1 from hidden_messages m where m.event=e.id)
           and json_extract(e.body,'$.workingRequest') is null order by e.rowid desc`,
        )) {
          const fact = profileDeclaration(e.text, e.name)
          if (!fact) continue
          const key = e.owner + '/' + fact.field
          if (seen.has(key)) continue
          seen.add(key)
          if (!profileDeclaration(e.text))
            this.saveProfileFact(e.owner, e.id, fact)
        }
        this.db.exec('pragma user_version=17')
      })
    if (version < 18) this.tx(() => this.db.exec(toolkitSchema))
    if (version < 19)
      this.tx(() => {
        if (
          !this.rows('pragma table_info(agents)').some(
            (c) => c.name === 'pattern',
          )
        )
          this.db.exec(
            "ALTER TABLE agents ADD COLUMN pattern TEXT NOT NULL DEFAULT 'solid'",
          )
        this.db.exec(
          'CREATE TABLE IF NOT EXISTS chat_file_bytes(hash TEXT PRIMARY KEY, bytes BLOB NOT NULL); PRAGMA user_version=19;',
        )
      })
    if (version < 20)
      this.tx(() => {
        // Old account continuations could resume a toolkit thread in plain-text mode.
        // Repair only agent replies linked to the actual consultation and native segment.
        for (const event of this
          .rows(`select e.id,json_extract(e.body,'$.text') as text
        from events e join segments s on s.id=json_extract(e.body,'$.segment') and s.task=e.task
        join consultations c on c.continuation=e.task and c.answer=json_extract(e.body,'$.source')
        join tasks t on t.id=e.task and t.owner=e.author
        where e.kind='text' and json_extract(s.binding,'$.provider')='codex-account'
        and substr(trim(json_extract(e.body,'$.text')),1,1)='{'`)) {
          let decoded
          try {
            decoded = readAccountPacket(event.text)
          } catch {
            continue
          }
          if (decoded.kind === 'answer')
            this.run(
              "update events set body=json_set(body,'$.text',?) where id=?",
              decoded.text,
              event.id,
            )
        }
        this.db.exec('pragma user_version=20')
      })
    if (version < 21) this.tx(() => upgradeProfileDeclarations(this))
    if (version < 22) this.tx(() => this.db.exec(documentSchema))
    if (version < 23)
      this.tx(() =>
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS goal_consultations(child TEXT PRIMARY KEY REFERENCES consultations(child), invocation TEXT UNIQUE NOT NULL REFERENCES kit_activity(id));
      PRAGMA user_version=23;`),
      )
    if (version < 24)
      this.tx(() => {
        if (
          !this.rows('pragma table_info(message_handoffs)').some(
            (c) => c.name === 'owner_only',
          )
        )
          this.db.exec(
            'ALTER TABLE message_handoffs ADD COLUMN owner_only INTEGER NOT NULL DEFAULT 0',
          )
        this.db.exec('PRAGMA user_version=24')
      })
    if (version < 25) this.tx(() => this.db.exec(workspaceMigration))
    if (version < 26) this.tx(() => this.db.exec(agentInstructionMigration))
    if (version < 27)
      this.tx(() =>
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS generated_handoffs(
        task TEXT PRIMARY KEY REFERENCES message_handoffs(task),
        invocation TEXT NOT NULL UNIQUE REFERENCES kit_activity(id));
      PRAGMA user_version=27;`),
      )
    if (version < 28) this.tx(() => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS kit_preferences(id INTEGER PRIMARY KEY CHECK(id=1), search_mode TEXT NOT NULL CHECK(search_mode IN ('auto','manual')));`)
      this.run(`insert or ignore into kit_preferences select 1,case when target is null and (select revision from kit_settings)=1 then 'auto' else 'manual' end from search_settings`)
      this.db.exec('PRAGMA user_version=28')
    })
    if (version < 29) this.tx(() => {
      if (!this.rows('pragma table_info(pack)').some(c => c.name === 'icon')) this.db.exec("alter table pack add column icon text not null default 'GiCircleForest'")
      this.db.exec('pragma user_version=29')
    })
    if (version < 30) this.tx(() => this.db.exec(`
 CREATE TABLE IF NOT EXISTS team_audit(id INTEGER PRIMARY KEY CHECK(id=1), revision TEXT NOT NULL, homebase TEXT NOT NULL, state TEXT NOT NULL, phase TEXT NOT NULL, report TEXT, at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS team_recruits(specialty TEXT PRIMARY KEY, member TEXT NOT NULL REFERENCES agents(id));
 PRAGMA user_version=30;
`))
    if (version < 31) this.tx(() => {
      const columns = new Set(this.rows('pragma table_info(team_audit)').map(c => c.name))
      if (!columns.has('entered')) this.run('delete from team_audit')
      for (const [name,definition] of Object.entries({entered:'integer not null default 0',questions:'text',answers:'text',failed_stage:'text'})) {
        if (!columns.has(name)) this.db.exec('alter table team_audit add column '+name+' '+definition)
      }
      this.db.exec('pragma user_version=31')
    })
    if (version < 32) this.tx(() => this.db.exec(firstAssignmentMigration))
    if (version < 33) this.tx(() => this.db.exec(profileMigration))
    if (version < 34) this.tx(() => migrateConsultations(this))
    if (version < 35) this.tx(() => this.db.exec(workMigration))
    if (version < 36) this.tx(() => this.db.exec(integrationMigration))
    if (version < 37) this.tx(() => {
      const columns=new Set(this.rows('pragma table_info(kit_jobs)').map(r=>r.name))
      for(const [name,definition] of Object.entries({phase:"text not null default 'files'",vector_done:'integer not null default 0',vector_total:'integer not null default 0'})) {
        if(!columns.has(name)) this.db.exec('alter table kit_jobs add column '+name+' '+definition)
      }
      if(!this.rows('pragma table_info(kit_chunks)').some(r=>r.name==='content_hash')) this.db.exec('alter table kit_chunks add column content_hash text')
      this.db.exec('create index if not exists kit_chunk_hash on kit_chunks(source,content_hash); create index if not exists kit_chunk_model on kit_chunks(source,model); pragma user_version=37')
    })
    if (version < 38) this.tx(() => {
      if (!this.rows('pragma table_info(roots)').some(row => row.name === 'budget_windows'))
        this.db.exec('ALTER TABLE roots ADD COLUMN budget_windows INTEGER NOT NULL DEFAULT 1')
      if (!this.rows('pragma table_info(roots)').some(row => row.name === 'context_root'))
        this.db.exec('ALTER TABLE roots ADD COLUMN context_root TEXT')
      this.db.exec(`CREATE INDEX IF NOT EXISTS conversation_roots ON roots(coalesce(context_root,id));
        CREATE VIEW IF NOT EXISTS conversation_roots_view AS SELECT id,coalesce(context_root,id) context FROM roots;
        CREATE TABLE IF NOT EXISTS kit_homebase_index(id INTEGER PRIMARY KEY CHECK(id=1),path TEXT NOT NULL,source TEXT REFERENCES kit_sources ON DELETE SET NULL,automatic INTEGER NOT NULL DEFAULT 0,excluded INTEGER NOT NULL DEFAULT 0,issue TEXT);
        CREATE TABLE IF NOT EXISTS kit_graph_snapshot(source TEXT PRIMARY KEY REFERENCES kit_sources ON DELETE CASCADE,signature TEXT NOT NULL,revision TEXT NOT NULL,model TEXT,files INTEGER NOT NULL,embedded INTEGER NOT NULL,projects TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS kit_graph_failures(source TEXT PRIMARY KEY REFERENCES kit_sources ON DELETE CASCADE,issue TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS kit_graph_edges(source TEXT REFERENCES kit_sources ON DELETE CASCADE,a TEXT NOT NULL,b TEXT NOT NULL,relation TEXT NOT NULL,origin TEXT NOT NULL,detail TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS kit_graph_kind ON kit_graph_edges(source,origin);
        CREATE INDEX IF NOT EXISTS kit_graph_outbound ON kit_graph_edges(source,a);
        CREATE INDEX IF NOT EXISTS kit_graph_inbound ON kit_graph_edges(source,b);
        PRAGMA user_version=38`)
    })
    if (version < 39) this.tx(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS routines(id TEXT PRIMARY KEY, member TEXT NOT NULL REFERENCES agents, clock TEXT NOT NULL, zone TEXT NOT NULL, weekdays INTEGER NOT NULL, enabled INTEGER NOT NULL, next_at INTEGER NOT NULL, revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS management_creations(request TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,member TEXT NOT NULL REFERENCES agents,thread TEXT NOT NULL REFERENCES threads);
      CREATE TABLE IF NOT EXISTS routine_runs(task TEXT PRIMARY KEY REFERENCES tasks, routine TEXT NOT NULL REFERENCES routines, occurrence TEXT NOT NULL, scheduled INTEGER NOT NULL, revision INTEGER NOT NULL, outcome TEXT, summary TEXT, finished INTEGER, UNIQUE(routine,occurrence));
      CREATE TABLE IF NOT EXISTS routine_seen(routine TEXT NOT NULL REFERENCES routines, member TEXT NOT NULL, issue TEXT NOT NULL, covered INTEGER NOT NULL, seen INTEGER NOT NULL, PRIMARY KEY(routine,member,issue));
      PRAGMA user_version=39`))
    if (version < 40) this.tx(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS github_watches(id TEXT PRIMARY KEY,member TEXT NOT NULL REFERENCES agents,thread TEXT NOT NULL REFERENCES threads,repository TEXT COLLATE NOCASE NOT NULL,number INTEGER NOT NULL,url TEXT NOT NULL,resources TEXT NOT NULL,snapshot TEXT NOT NULL,status TEXT NOT NULL,checked INTEGER NOT NULL,next_at INTEGER NOT NULL,generation INTEGER NOT NULL DEFAULT 1,error TEXT,UNIQUE(member,repository,number));
      CREATE INDEX IF NOT EXISTS due_github_watches ON github_watches(status,next_at);
      CREATE TABLE IF NOT EXISTS github_watch_checks(task TEXT PRIMARY KEY REFERENCES tasks,watch TEXT NOT NULL REFERENCES github_watches,generation INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS watch_check_lookup ON github_watch_checks(watch,generation);
      PRAGMA user_version=40`))
    if (version < 41) this.tx(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS inbox_reviewed(event TEXT PRIMARY KEY REFERENCES events ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS events_by_task_kind ON events(task,kind);
      PRAGMA user_version=41`))
    if (version < 42) this.tx(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS github_triage_seen(member TEXT NOT NULL REFERENCES agents,repository TEXT COLLATE NOCASE NOT NULL,number INTEGER NOT NULL,disposition TEXT NOT NULL,PRIMARY KEY(member,repository,number));
      CREATE TABLE IF NOT EXISTS github_triage_cursor(member TEXT NOT NULL REFERENCES agents,repository TEXT COLLATE NOCASE NOT NULL,cursor TEXT NOT NULL,PRIMARY KEY(member,repository));
      PRAGMA user_version=42`))
    if (version < 43) this.tx(() => {
      const fields=new Set(this.rows('pragma table_info(outbox)').map(row=>row.name))
      for(const field of ['queued_at','confirmed_at'])
        if(!fields.has(field))this.db.exec('alter table outbox add column '+field+' integer')
      this.db.exec(`update outbox set queued_at=contact.at from
        (select json_extract(body,'$.id') id,min(at) at from events where kind='contact' group by 1) contact
        where outbox.id=contact.id and outbox.queued_at is null;
        pragma user_version=43`)
    })
    if (version < 44) this.tx(() => this.db.exec(codingMigration))
    if (version < 45) this.tx(() => this.db.exec(chatRoutineMigration))
    if (version < 46) this.tx(() => {
      if (!this.rows('pragma table_info(roots)').some(row => row.name === 'request_limit'))
        this.db.exec('alter table roots add column request_limit integer default ' + limits.requests)
      // Migrate the owner's existing personal jobs, including any delegated segments.
      this.db.exec(`update roots set request_limit=null where id in (
        select t.root from tasks t join events e on e.task=t.id join threads h on h.id=t.thread
        where t.parent is null and h.peer is null and e.author='owner' and e.kind in ('text','upload')
        and not exists(select 1 from groups g where g.id=h.id)
        and not exists(select 1 from chat_routine_ticks c where c.task=t.id)
        and not exists(select 1 from routine_runs r where r.task=t.id)
      ); pragma user_version=46`)
    })
    if (version < 47) this.tx(() => migrateApps(this))
    if (version < 48) this.tx(() => migrateAppAccess(this))
    if (version < 49) this.tx(() => migrateWatchFeedback(this))
    if (version < 50) this.tx(() => migrateWatchCare(this))
    if (version < 51) this.tx(() => migrateWatchMerge(this))
    if (version < 52) this.tx(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS watch_live(watch TEXT PRIMARY KEY REFERENCES watch_care(watch) ON DELETE CASCADE,
        generation INTEGER NOT NULL, observed INTEGER NOT NULL, snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS watch_work_steps(invocation TEXT PRIMARY KEY REFERENCES kit_activity(id) ON DELETE CASCADE, action TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS watch_review_requests(watch TEXT REFERENCES watch_care(watch) ON DELETE CASCADE,
        head TEXT NOT NULL, phase TEXT NOT NULL, PRIMARY KEY(watch,head));
      UPDATE github_watches SET next_at=min(next_at,unixepoch()*1000) WHERE status='watching' AND id IN (SELECT watch FROM watch_care);
      PRAGMA user_version=52`))
    if (version < 53) this.tx(() => {
      if (!this.rows('pragma table_info(watch_merge)').some(row => row.name === 'ready_observed')) {
        this.db.exec(`ALTER TABLE watch_merge ADD COLUMN ready_observed INTEGER NOT NULL DEFAULT 0;
      UPDATE watch_merge SET ready_observed=1 WHERE watch IN
        (SELECT id FROM github_watches WHERE json_extract(snapshot,'$.draft')=0);
      UPDATE github_watches SET next_at=min(next_at,unixepoch()*1000) WHERE status='watching'
        AND id IN (SELECT watch FROM watch_merge WHERE ready_observed=0 AND base!='');`)
      }
      this.db.exec('PRAGMA user_version=53')
    })
    if (version < 54) this.tx(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS watch_repair_rounds(
        task TEXT PRIMARY KEY REFERENCES watch_care_jobs(task) ON DELETE CASCADE,
        head TEXT NOT NULL, strategy TEXT NOT NULL, note TEXT, dependency TEXT);
      UPDATE github_watches SET next_at=min(next_at,unixepoch()*1000)
        WHERE status='watching' AND id IN (SELECT watch FROM watch_care WHERE attempts>=3);
      PRAGMA user_version=54`))
    if (version < 55) this.tx(() => {
      migrateWatchPolling(this)
      this.db.exec('PRAGMA user_version=55')
    })
    if (version < 56) this.tx(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS watch_behavior_checks(
        task TEXT NOT NULL REFERENCES watch_repair_rounds(task) ON DELETE CASCADE,
        revision TEXT NOT NULL, verification TEXT NOT NULL, PRIMARY KEY(task,revision));
      PRAGMA user_version=56`))
    if (version < 57) this.tx(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS watch_scope_reviews(
        task TEXT PRIMARY KEY REFERENCES watch_repair_rounds(task) ON DELETE CASCADE,
        path TEXT NOT NULL, inspected_head TEXT);
      PRAGMA user_version=57`))
    if (version < 58) this.tx(() => {
      const columns = this.rows('pragma table_info(watch_review_requests)').map(row => row.name)
      if (!columns.includes('attempt')) this.db.exec('ALTER TABLE watch_review_requests ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1')
      if (!columns.includes('sent_at')) this.db.exec('ALTER TABLE watch_review_requests ADD COLUMN sent_at INTEGER')
      this.db.exec(`UPDATE watch_review_requests SET sent_at=coalesce(
        (SELECT at FROM watch_events e WHERE e.watch=watch_review_requests.watch
          AND e.stamp='sentinel-review:' || watch_review_requests.head),unixepoch()*1000)
        WHERE phase='sent' AND sent_at IS NULL;
        PRAGMA user_version=58`)
    })
    if (version < 59) this.tx(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS watch_thread_decisions(watch TEXT REFERENCES watch_care(watch) ON DELETE CASCADE,
        head TEXT NOT NULL, thread TEXT NOT NULL, activity TEXT NOT NULL, kind TEXT NOT NULL, reason TEXT, access_revision INTEGER NOT NULL,
        PRIMARY KEY(watch,head,thread));
      PRAGMA user_version=59`))
    if (version < 60) this.tx(() => this.db.exec(`
      -- An auxiliary test or contract read used to record a denial against the source file.
      DELETE FROM watch_thread_decisions AS d WHERE kind='access'
        AND reason='Choose a regular project source, test, or documentation path.'
        AND EXISTS (SELECT 1 FROM github_watches w,json_each(w.snapshot,'$.openThreads') t
          WHERE w.id=d.watch AND json_extract(w.snapshot,'$.head')=d.head
            AND json_extract(t.value,'$.id')=d.thread
            AND json_extract(t.value,'$.path') GLOB '.claude/skills/*/scripts/*');
      PRAGMA user_version=60`))
    if (version < 61) this.tx(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS consultation_attachments(child TEXT PRIMARY KEY REFERENCES work_handoffs(child), reply_event TEXT NOT NULL REFERENCES events);
      PRAGMA user_version=61`))
    if (version < 62) this.tx(() => {
      if (!this.rows('pragma table_info(consultation_attachments)').some(c => c.name === 'context_event'))
        this.db.exec('ALTER TABLE consultation_attachments ADD COLUMN context_event TEXT REFERENCES events')
      this.db.exec('PRAGMA user_version=62')
    })
    if (version < 63) this.tx(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS consultation_pr_targets(task TEXT REFERENCES tasks, url TEXT, head TEXT NOT NULL, opened INTEGER NOT NULL, home_repo INTEGER NOT NULL, PRIMARY KEY(task,url));
      CREATE TABLE IF NOT EXISTS consultation_pr_reviews(child TEXT PRIMARY KEY REFERENCES work_handoffs(child), url TEXT NOT NULL, head TEXT NOT NULL, diff_page INTEGER NOT NULL DEFAULT 1, diff_offset INTEGER NOT NULL DEFAULT 0, base TEXT, receipt TEXT);
      PRAGMA user_version=63`))
    if (version < 64) this.tx(() => this.db.exec(`
      -- Recheck active repairs that backed off before opening a provider session.
      UPDATE watch_care SET next_work=0 WHERE disposition='waiting'
        AND note='The repair runtime stopped before a result was recorded. Recheck the PR and completed operations before retrying.'
        AND watch IN (SELECT id FROM github_watches WHERE status='watching')
        AND task IN (SELECT t.id FROM tasks t JOIN roots r ON r.id=t.root WHERE t.state='blocked'
          AND r.requests=0 AND NOT EXISTS (SELECT 1 FROM segments s WHERE s.task=t.id));
      PRAGMA user_version=64`))
    if (version < 65) this.tx(() => {
      const columns = this.rows('pragma table_info(teammate_profiles)').map(row => row.name)
      for (const field of ['description', 'dayToDay'])
        if (!columns.includes(field))
          this.db.exec(`alter table teammate_profiles add column ${field} text not null default ''`)
      this.db.exec('pragma user_version=65')
    })
    if (version < 66) this.tx(() => {
      this.db.exec(`insert or ignore into kit_denials(member,resource) select id,'desktop.verify' from agents;
        create trigger if not exists kit_desktop_opt_in after insert on agents begin
          insert or ignore into kit_denials(member,resource) values(new.id,'desktop.verify');
        end;
        pragma user_version=66`)
    })
    if (version < 67) this.tx(() => this.db.exec(`
      create table if not exists watch_runner_checks(task text references watch_repair_rounds(task) on delete cascade,
        head text not null, path text not null, outcome text not null, at integer not null, primary key(task, head, path, outcome));
      pragma user_version=67`))
    if (version < 68) this.tx(() => this.db.exec(`
      create table if not exists owner_inputs(key text primary key, value text not null);
      pragma user_version=68`))
    if (version < 69) this.tx(() => this.db.exec(issueBatchMigration))
    if (version < 70) this.tx(()=>this.db.exec(`
      create table if not exists background_assignments(child text primary key references consultations,
        lead text not null references tasks, fingerprint text not null, unique(lead,fingerprint));
      pragma user_version=70;`))
    if (version < 71) this.tx(()=>this.db.exec(`
      create table if not exists consultation_steps(child text primary key references consultations(child),
        lead text not null references tasks, fingerprint text not null, read_only integer not null,
        unique(lead,fingerprint));
      pragma user_version=71;`))
    this.db.exec(serialIssueBatchSchema)
    this.db.exec(pageSchema)
    ensurePageAccessColumns(this)
    this.db.exec(ownerReportPageSchema)
    this.db.exec(pageInteractionSchema + wateringSchema)
    this.db.exec(messageReactionSchema)
    this.db.exec(modelUsageSchema)
    this.db.exec(taskTraceSchema)
    this.db.exec(watchMergeRequestSchema)
    if (!this.rows('pragma table_info(model_usage)').some(c => c.name === 'cost')) this.db.exec('alter table model_usage add column cost real')
    const parallelSchema = this.one("select sql from sqlite_schema where name='issue_batch_parallel'").sql
    if (/slots\s+BETWEEN\s+2\s+AND\s+10\b/i.test(parallelSchema)) this.tx(() => this.db.exec(`
      alter table issue_batch_parallel rename to prior_issue_batch_parallel;
      create table issue_batch_parallel (
        batch text primary key references serial_issue_batches(batch),
        slots integer not null check(slots between 2 and ${issueBuildLimit})
      );
      insert into issue_batch_parallel select batch,slots from prior_issue_batch_parallel;
      drop table prior_issue_batch_parallel;
    `))
    if (version < 72) this.tx(()=>migrateIssueBuildWorkflow(this))
    if (version < 73) this.tx(() => {
      if (!this.rows('pragma table_info(agents)').some(column=>column.name==='glasses'))
        this.db.exec("alter table agents add column glasses text not null default 'none'")
      this.db.exec('pragma user_version=73')
    })
    this.db.exec(issueBuilderViewSchema)
    this.db.exec(conversationSchema)
    this.db.exec(taskInboxSchema)
    this.db.exec(watchSignalSchema)
    this.db.exec(packResidentSchema)
    this.db.exec(liveMessageSchema)
    this.db.exec(councilSchema)
    this.db.exec(deckSchema)
    this.db.exec(councilWatchSchema)
    this.db.exec(councilRequestSchema)
    this.db.exec(councilSettingsSchema)
    this.db.exec(councilOutputSchema)
    this.db.exec(hearingSchema)
    this.db.exec(groupRoomSchema)
    upgradeGroupRoom(this)
    this.db.exec(seatSchema)
    this.run("update conversation_turns set state='queued',started=null where state='running'")
    // Additive cache: also initialize Packs which already passed migration 38.
    this.db.exec(`CREATE TABLE IF NOT EXISTS kit_graphify(source TEXT PRIMARY KEY REFERENCES kit_sources ON DELETE CASCADE, revision TEXT NOT NULL, built INTEGER NOT NULL, files INTEGER NOT NULL, graph TEXT NOT NULL);`)
    if (version < 74) this.tx(() => this.db.exec(`
      create table if not exists watch_chat_descriptions(
        id integer primary key, watch text not null references github_watches(id) on delete cascade,
        thread text not null references threads(id), text text not null, at integer not null);
      create index if not exists watch_chat_description_order on watch_chat_descriptions(watch,thread,id);
      pragma user_version=74`))
    if (version < 75) this.tx(() => {
      if (!this.rows('pragma table_info(pr_job_drafts)').some(column=>column.name==='base_revision')) {
        this.db.exec(`
          alter table pr_job_drafts rename to prior_pr_job_drafts;
          ${prJobDraftSchema}
          insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits)
          select task,repository,target,branch,revision,'',edits from prior_pr_job_drafts;
          drop table prior_pr_job_drafts;
        `)
      }
      this.db.exec('pragma user_version=75')
    })
    if (version < 76) this.tx(() => migrateWorkspaceLocation(this))
    if (version < 77) this.tx(() => this.db.exec(`
      create table if not exists assignment_approval_rules (
        fingerprint text primary key, operation text not null references operations(id)
      );
      pragma user_version=77
    `))
    if (version < 78) this.tx(() => {
      if (!this.rows('pragma table_info(tasks)').some(column => column.name === 'slept'))
        this.db.exec('ALTER TABLE tasks ADD COLUMN slept INTEGER NOT NULL DEFAULT 0')
      this.db.exec('pragma user_version=78')
    })
    if (version < 79) this.tx(() => this.db.exec(slackConversationMigration))
    if (version < 80) this.tx(() => this.db.exec(workWatchMigration))
    if (version < 81) this.tx(() => this.db.exec(workBriefMigration))
    if (version < 82) this.tx(() => this.db.exec(telegramOwnerMigration))
    if (version < 83) this.db.exec('pragma user_version=83')
    if (version < 84) this.tx(() => this.db.exec(chromeReceiptMigration))
    if (version < 85) this.tx(() => this.db.exec(teamMessageMigration))
    if (version < 86) this.tx(() => this.db.exec(windowReceiptMigration))
    if (version < 87) this.tx(() => this.db.exec(releaseGoalMigration))
    if (version < 88) this.tx(() => this.db.exec(releaseGoalWakeMigration))
    if (version < 89) this.tx(() => migrateWorkWatchFacts(this))
    if (version < 90) this.tx(() => this.db.exec(chiefReleaseGoalMigration))
    this.db.exec(chatRoutineControlsSchema)
    this.db.exec(slackReportRoutineSchema)
    if (!this.rows('pragma table_info(slack_report_requests)').some(column => column.name === 'route_revision'))
      this.db.exec('ALTER TABLE slack_report_requests ADD COLUMN route_revision TEXT')
    this.db.exec(routinePageReportsSchema)
    if (version < 91 || !this.rows("select 1 from sqlite_master where type='table' and name='work_watch_sources'").length) this.tx(() => migrateWorkWatchSignals(this))
    if (version < 92) this.tx(() => {
      if (!this.rows('pragma table_info(roots)').some(column => column.name === 'read_only_scope'))
        this.db.exec("ALTER TABLE roots ADD COLUMN read_only_scope TEXT CHECK(read_only_scope IN ('task','workspace'))")
      this.db.exec('pragma user_version=92')
    })
    if (version < 93) this.tx(() => {
      migrateNestedSourceLineage(this)
      this.db.exec('pragma user_version=93')
    })
    this.db.exec(durableGoalSchema)
    migrateJobBudgetRenewals(this)
    this.db.exec(swarmSchema)
    this.db.exec(coordinationMigration)
    if (version < 94) this.tx(() => this.db.exec(`
      create table if not exists task_pauses(task text primary key references tasks(id));
      create index if not exists tasks_by_parent on tasks(parent);
      create table if not exists task_event_waits(
        token text primary key, task text not null references tasks(id), event text unique references events(id)
      );
      create unique index if not exists task_pending_event on task_event_waits(task) where event is null;
      pragma user_version=94;
    `))
    if (version < 95) this.tx(() => this.db.exec(reviewReadySchema+'pragma user_version=95;'))
    if (version < 96) this.tx(() => {
      if (!this.rows('pragma table_info(routines)').some(column => column.name === 'hourly'))
        this.db.exec('ALTER TABLE routines ADD COLUMN hourly INTEGER NOT NULL DEFAULT 0 CHECK(hourly IN (0,1))')
      const runColumns = this.rows('pragma table_info(routine_runs)')
      if (!runColumns.some(column => column.name === 'complete'))
        this.db.exec('ALTER TABLE routine_runs ADD COLUMN complete INTEGER CHECK(complete IN (0,1))')
      if (!runColumns.some(column => column.name === 'coalesced_through'))
        this.db.exec('ALTER TABLE routine_runs ADD COLUMN coalesced_through INTEGER')
      this.db.exec('pragma user_version=96')
    })
    if (version < 97) this.tx(() => this.db.exec(packExtensionsSchema+'pragma user_version=97;'))
    if (version < 98) this.tx(() => {
      if (!this.rows('pragma table_info(tasks)').some(column => column.name === 'display_title'))
        this.db.exec('alter table tasks add column display_title text')
      const update = this.db.prepare('update tasks set display_title=? where id=?')
      for (const task of this.rows('select id,input from tasks where display_title is null')) {
        update.run(assignmentDisplayTitle(task.input), task.id)
      }
      this.db.exec('pragma user_version=98')
    })
    if (!this.rows('pragma table_info(pack)').some(column => column.name === 'colorTheme'))
      this.db.exec('ALTER TABLE pack ADD COLUMN colorTheme TEXT')
    this.db.exec('create table if not exists pack_alpha(member text primary key references agents(id), singleton integer not null unique check(singleton=1))')
    this.db.exec('create table if not exists pack_second(member text primary key references agents(id), singleton integer not null unique check(singleton=1))')
    this.db.exec('create table if not exists pack_capacity_hiring(member text primary key references agents(id), singleton integer not null unique check(singleton=1))')
    // Some long-lived Packs were already past v38 when source failure receipts were added.
    this.db.exec('CREATE TABLE IF NOT EXISTS kit_source_failures(invocation TEXT PRIMARY KEY, task TEXT NOT NULL, source TEXT NOT NULL, path TEXT NOT NULL, device INTEGER NOT NULL, inode INTEGER NOT NULL, tool TEXT NOT NULL, audience TEXT NOT NULL);')
    this.db.exec(denSchema)
    this.db.exec(publicIssueHandoffSchema)
    this.db.exec(packOutcomesSchema)
    this.db.exec("create index if not exists kit_evidence_expiry on kit_evidence(expires); create index if not exists tasks_by_state on tasks(state); create index if not exists kit_activity_queued on kit_activity(outcome) where outcome='queued'")
    this.db.exec(sentryPrReviewSchema)
    this.db.exec(`create table if not exists group_titles(thread text primary key references groups(id), title text not null, initial_title text not null default '')`)
    this.db.exec(syncFeedSchema)
    this.tx(() => this.routeExistingBuildQuestions())
    this.db.exec(`create table if not exists consultation_capacity_routes (
      root text not null references roots(id) on delete cascade,
      sender text not null references agents(id),
      fingerprint text not null,
      child text not null references consultations(child) on delete cascade,
      reason text not null,
      availability text not null,
      skill text,
      created integer not null,
      recommended integer not null default 0,
      primary key(root,sender,fingerprint)
    ); create index if not exists consultation_capacity_by_skill
      on consultation_capacity_routes(sender,skill,created) where skill is not null;
      create table if not exists capacity_hires (
        shortage text primary key references consultations(child) on delete cascade,
        member text not null unique references agents(id),
        thread text not null references threads(id),
        hired_by text not null references agents(id),
        skill text not null,
        created integer not null
      )`)
    this.db.exec('CREATE INDEX IF NOT EXISTS tasks_by_root ON tasks(root); CREATE INDEX IF NOT EXISTS outbox_by_state ON outbox(state)')
    applyMigrations(this)
    this.run("update kit_coding set state='check connection' where state='starting'")
    this.run("update kit_activity set outcome='cancelled',finished=? where outcome='queued'",Date.now())
    this.run("update kit_receipts set result='unknown' where kind='browser.verify' and result='running'")
    this.run("update kit_activity set outcome='unknown',finished=? where outcome='running' and tool='browser.verify'",Date.now())
    this.run(`update kit_activity set outcome='unknown',finished=? where outcome='running' and tool='computer.chrome'
      and id in (select invocation from kit_chrome_receipts where kind='action')`,Date.now())
    this.run(`update kit_activity set outcome='unknown',finished=? where outcome='running' and tool='computer.window'
      and id in (select invocation from kit_window_receipts where kind='action')`,Date.now())
    this.run("update kit_coding_edits set state='unknown' where state='applying'")
    this.run("update kit_activity set outcome='unknown' where id in(select id from kit_coding_edits where state='unknown')")
    this.run("update operations set state='unknown' where kind='coding.edit' and state='executing'")
    this.run(
      "update kit_activity set outcome='interrupted',finished=? where outcome='running'",
      Date.now(),
    )
    if (!this.rows('select * from pack').length)
      this.run('insert into pack(name) values(?)', name ?? 'Untitled Pack')
    this.run('update pack set colorTheme=? where colorTheme is null', defaultPackColor(this.id))
    mkdirSync(join(this.dir, 'knowledge'), { recursive: true, mode: 0o700 })
    this.tx(() => {
      this.run("update outbox set state='unknown' where state='attempting'")
      this.run("update operations set state='unknown' where state='executing'")
      this.run(`update conversation_deliveries set state='unverified',detail='X DM delivery is unconfirmed.',updated=?
        where state='waiting' and operation glob 'x-dm/*'`, Date.now())
      noteRestart(this)
      // Charge elapsed time conservatively on recovery. Never replay interrupted provider requests.
      for (const t of this.rows("select * from tasks where state='running'")) {
        const pending = this.rows(`select 1 from swarm_wakes w join roots r on r.id=?
          where w.task=? and w.consumed=0 and r.cancelled=0 limit 1`,t.root,t.id).length
        const goal = goalForTask(this,t.id)
        const goalWake = goal && !this.one('select cancelled from roots where id=?',t.root).cancelled &&
          (goal.state==='done' || hasPendingOwnerGoalWake(this,t.id))
        const uncertain = goalWake && conversationHasUnconfirmedEffects(this,t.root)
        this.finish(t,pending || goalWake && !uncertain ? 'queued' : 'interrupted',false)
        if (uncertain) this.event(t.thread,t.id,'system','error',{text:'Goal wake retained. Reconcile unconfirmed actions before retrying.'})
      }
      recoverSwarmWaits(this)
      for (const op of this.rows(
        "select o.id,o.task,t.thread from operations o join tasks t on t.id=o.task where o.state='completed' and t.state='waiting_for_approval'",
      )) {
        this.run("update tasks set state='completed' where id=?", op.task)
        this.event(op.thread, op.task, 'system', 'outcome', {
          text: 'Recovered confirmed operation',
          operation: op.id,
        })
      }
      for (const row of this.rows('select distinct t.root from conversation_work w join tasks t on t.id=w.task where w.cancel_requested is not null'))
        reconcileConversationCancellation(this,row.root)
    })
    this.knowledge = new Knowledge(this)
    managedPRWaitSchema(this)
    this.semantic = new SemanticIndex(this)
    // A link from the journal inode proves this exact create reached its destination.
    for (const op of this.rows(
      "select * from operations where kind='note.create' and state='unknown'",
    )) {
      try {
        const { title, text } = JSON.parse(op.args),
          dir = this.knowledgeDir()
        const path = join(dir, title + '.md'),
          temp = join(this.dir, '.note-' + op.id)
        if (
          !/^[\w -]{1,80}$/.test(title) ||
          !existsSync(temp) ||
          !existsSync(path)
        )
          continue
        if (
          lstatSync(temp).ino === lstatSync(path).ino &&
          readFileSync(temp, 'utf8') === text
        ) {
          this.tx(() => {
            this.knowledge.recordCreation(title + '.md', text, op.id, path)
            this.run(
              "update operations set state='completed' where id=?",
              op.id,
            )
            this.run("update tasks set state='completed' where id=?", op.task)
          })
          unlinkSync(temp)
        }
      } catch {
        /* Keep unresolved effects visible. */
      }
    }
    for (const entry of readdirSync(this.dir)) {
      const match = /^\.note-([\da-f-]{36})$/.exec(entry)
      if (
        match &&
        this.rows(
          "select 1 from operations where id=? and kind='note.create' and state='completed'",
          match[1],
        ).length
      )
        unlinkSync(join(this.dir, entry))
    }
    this.knowledge.recover()
    recoverDocumentDecisions(this)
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
  private saveProfileFact(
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
      `select c.*,e.thread,e.body,t.root,h.owner from consultations c join events e on e.id=c.request join active_threads h on h.id=e.thread join tasks t on t.id=c.child join active_threads pair on pair.id=t.thread join roots r on r.id=t.root where c.child=? and e.thread=? and c.answer is not null and r.cancelled=0`,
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
        'select 1 from consultations where continuation=? and answer is null and unavailable is null',
        id,
      ).length
    )
      throw Error('The teammate has not returned an answer yet.')
    if (
      this.rows("select 1 from operations where task=? and state='unknown'", id).length ||
      ((goalForTask(this,id) || this.rows('select 1 from conversation_work where task=?', id).length) &&
        conversationHasUnconfirmedEffects(this, t.root))
    ) throw Error('Reconcile unconfirmed actions before retrying.')
    const previousError = this.rows("select body from events where task=? and kind='error' order by rowid desc limit 1", id)[0]
    const reason = previousError && JSON.parse(previousError.body)
    const modelStopped = reason?.budgetLimit || reason?.text === 'Root job budget exhausted'
    const privateTask = !!this.rows(`select 1 from app_threads h where h.id=? and h.owner=? and h.peer is null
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
            this.consultationContext(t.thread, t.root, t.owner, (id) => {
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
      ? this.rows('select task,body from events where id=?', prior.answer)[0]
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
  message(
    thread: string,
    text: string,
    fresh = false,
    recipient?: string,
    existingJob = false,
    attachment?: 'caption' | 'only',
    replyTo?: string,
    copiedQuote?: CopiedChatQuote,
    foreground?: { accept?: (member: string, body: Record<string, unknown>) => never; source?: string; requestKey?: string; teamMessages?: boolean; connectedOwner?: boolean; peopleOwner?: boolean },
    groupRecipient?: string,
  ) {
    const sourceMessage = replyTo && this.rows(`select author,body from events where thread=? and id=? and kind='text'
      and not exists(select 1 from hidden_messages h where h.event=events.id)
      and not expired_task(events.task)
      and not context_expired(json_extract(events.body,'$.segment'))`, thread, replyTo)[0]
    if (replyTo && !sourceMessage) throw Error('The selected message is no longer available in this conversation.')
    const quote = sourceMessage ? { id: replyTo, author: sourceMessage.author, text: String(JSON.parse(sourceMessage.body).text).slice(0, 160) } : copiedQuote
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
      const target = group && !council && !groupRecipient && directMention(this, thread, text)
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
        const task = startRound(this, thread, text, ownerJob())!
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
          )
            this.event(h.thread, h.task, 'system', 'outcome', {
              text:
                this.one('select name from agents where id=?', body.from).name +
                ' saved “' +
                sent.hold.label +
                '” for you.',
              heldReceipt: sent.id,
            })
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
          if (!consult.continuation)
            this.run(
              "update tasks set state='completed' where id=? and state='waiting_for_teammate'",
              t.parent,
            )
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
            "update tasks set state=? where id=? and state='waiting_for_teammate' and not exists(select 1 from tasks child where child.parent=? and child.state!='cancelled' and not exists(select 1 from events e where e.task=child.id and e.kind='report'))",
            workReport ? 'queued' : 'completed',
            t.parent,
            t.parent,
          )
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

  claim(activeTasks: string[] = [], ordinary = true, issueBuilds = true): Row | undefined {
    if (!this.db.isTransaction) return this.tx<Row | undefined>(()=>this.claim(activeTasks,ordinary,issueBuilds))
    if (this.one('select paused from pack').paused) return
    recoverOwnerGoalWaits(this)
    // Ordinary work and repairs can share the watcher with a read-only poll.
    // Review requests, draft promotion and merge require an exclusive poll.
    // Read-only Builder consultations have isolated provider sessions and cannot write to GitHub.
    const t = this.rows(`with recursive paused_branch(id) as (
      select task from task_pauses union select t.id from tasks t join paused_branch b on t.parent=b.id
    ), active_ids(id) as (select value from json_each(?)), build_pool as materialized (
      select i.worker task,i.batch,parallel.slots,lane.lane,lane.scope from issue_batch_parallel parallel
      join issue_batch_items i on i.batch=parallel.batch join tasks lead on lead.id=parallel.batch
      left join issue_build_lanes lane on lane.task=i.worker
      where i.worker is not null and i.closed_at is null and lead.state='waiting_for_teammate'
    ), builds as (
      select task from build_pool
    ), capacity as (
      select count(*) filter(where t.id in builds) builds, count(*) filter(where t.id not in builds) ordinary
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
      select b.id,b.owner,b.thread,build.task build,review.task review,x.task poll,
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
    )
    select t.*,t.id in builds as issue_build,review.task is not null as scoped_review,
      consult.task is not null as build_consultation,exists(select 1 from busy b
      where (b.repository=poll.repository collate nocase and b.number=poll.number) or
        (b.build is not null and exists(select 1 from consultation_pr_targets pr
          where pr.task=b.id and pr.opened=1 and pr.home_repo=1 and pr.url=poll.url collate nocase)))
      as observation_during_repair,
      poll.id is not null and exists(select 1 from busy b where (b.owner=t.owner or
        (b.thread=t.thread and t.thread not in (select id from councils)))
        and b.repository is null and b.poll is null and b.build is null
        and b.consultation_issue is null) as observation_during_work
      from tasks t join roots r on r.id=t.root cross join capacity cap
    left join github_watch_checks x on x.task=t.id left join github_watches poll on poll.id=x.watch
    left join issue_build_tasks build on build.task=t.id
    left join build_pool pool on pool.task=t.id
    left join reviews review on review.task=t.id
    left join build_consultations consult on consult.task=t.id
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
        build.task is null and b.build is null and
        consult.task is null and b.consultation_issue is null and
        (poll.id is null or b.poll is not null)
        and (review.task is null or (b.review is null and b.poll is null and b.repository is null)))
      and not exists(select 1 from busy b where b.owner=t.owner and b.consultation_issue=consult.url collate nocase)
      and not exists(select 1 from busy b where
        (review.repository=b.repository collate nocase and review.number=b.number) or
        (b.build is not null and exists(select 1 from consultation_pr_targets pr
          where pr.task=b.id and pr.opened=1 and pr.home_repo=1 and pr.url=review.url collate nocase)))
      and (review.task is null or (select count(*) from busy b where b.owner=t.owner and b.review is not null)<3)
      and not exists(select 1 from issue_build_chat question join tasks build on build.id=question.build
        where question.task=t.id and build.state in ('queued','running'))
    order by case when t.epoch=0 and exists(select 1 from watch_care_jobs care where care.task=t.id)
      and not exists(select 1 from app_requests request where request.task=t.id)
      and (exists(select 1 from tasks pending join roots root on root.id=pending.root
        join active_threads h on h.id=pending.thread and h.owner=pending.owner and h.peer is null
        join events e on e.task=pending.id and e.thread=pending.thread and e.kind='text' and e.author='owner'
        where pending.owner=t.owner and pending.state='queued' and pending.parent is null and root.cancelled=0
        and h.id not in (select id from groups)
        and not exists(select 1 from switches where thread=pending.thread)
        and json_extract(e.body,'$.text')=pending.input)
        or exists(select 1 from reviews pending join tasks reviewer on reviewer.id=pending.task
          join roots root on root.id=reviewer.root
          where reviewer.owner=t.owner and reviewer.state='queued' and root.cancelled=0
          and coalesce(pending.mergeable,'')!='CONFLICTING' and reviewer.thread in (select id from active_threads)
          and not exists(select 1 from switches where thread=reviewer.thread)))
      then 1 else 0 end,t.rowid limit 1`,
      JSON.stringify(activeTasks),Number(issueBuilds),issueBuildLimit,Number(ordinary),limits.pack)[0]
    if (!t) return
    this.run(
      "update tasks set state='running',epoch=epoch+1,started=?,slept=0 where id=?",
      now(),
      t.id,
    )
    const claimed = this.one('select * from tasks where id=?', t.id)
    claimOwnerGoalWakes(this,t.id,claimed.epoch)
    this.run('update swarm_wakes set claim_epoch=? where task=? and consumed=0',claimed.epoch,t.id)
    this.run('delete from swarm_waits where task=?',t.id)
    if (t.observation_during_repair || t.observation_during_work) claimed.observationOnly = true
    if (t.observation_during_work) claimed.observationDuringWork = true
    if (t.issue_build) claimed.issueBuild = true
    if (t.scoped_review) claimed.scopedReview = true
    if (t.build_consultation) claimed.buildConsultation = true
    return claimConversationWork(this,claimed)
  }
  guard(t: Row) {
    if (t.parent && !publicIssueHandoffAllowed(this, t.id)) throw Error('The public-issue handoff is no longer authorized.')
    if (obsoleteConversationAttempt(this,t) || t.parent && this.rows(
      'select 1 from conversation_work w join tasks lead on lead.id=w.task where lead.root=? and w.revision!=w.applied and w.revision>1',t.root,
    ).length) throw Error('Work instructions changed or cancellation was requested')
    if (
      !this.rows(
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
      throw new JobBudgetError()
  }
  finish(t: Row, state: string, settleSwarmWake = true) {
    this.settleSleep()
    const active = this.rows(
      "select started,slept from tasks where id=? and epoch=? and state='running'",
      t.id,
      t.epoch,
    )[0]
    if (active) {
      this.run(
        'update roots set ms=ms+? where id=?',
        Math.max(0, now() - active.started - active.slept),
        t.root,
      )
      this.run('update tasks set state=?,started=NULL where id=?', state, t.id)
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
    this.run("update github_watches set status='paused',generation=generation+1 where member=? and status='watching'", member)
    const ids = JSON.stringify(affected.map((t) => t.id))
    for (const t of affected)
      if (t.state === 'running') this.finish(t, 'cancelled')
    this.run(
      "update tasks set state='cancelled' where state not in ('completed','cancelled') and id in (select value from json_each(?))",
      ids,
    )
    this.run(
      "update cards set state='cancelled' where state='pending' and task in (select value from json_each(?))",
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
      "update cards set state='cancelled' where state='pending' and task in (select id from tasks where root=?)",
      root,
    )
    this.run(
      "update operations set state='cancelled' where state='pending' and task in (select id from tasks where root=?)",
      root,
    )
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
    const lead = this.one('select thread from tasks where root=? and parent is null order by rowid limit 1', task.root)
    // Active parallel-build blockers belong to the backlog lead; recovery handles their legacy cards.
    const route = builderQuestionLead(this,task) ? undefined : this.buildQuestionRoute(lead.thread)
    const asker = this.one('select name from active_agents where id=?', task.owner)
    const alias = route && this.rows('select 1 from issue_build_members where member=? and builder=?', task.owner, route.member).length > 0
    return {
      thread: route?.thread ?? lead.thread,
      author: alias ? route.member : task.owner,
      name: alias ? route.name : asker.name,
      ...(route && { routedBuildQuestion: true }),
    }
  }
  private routeExistingBuildQuestions() {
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
  askOwner(t: Row, question: string, answers?: string[], nextStep?: string, context?: string, answerLabels?: string[]) {
    const existing=this.rows("select id from cards where task=? and kind='input' and state='pending'",t.id)[0]
    if (existing) return existing.id
    const target = this.ownerQuestionTarget(t)
    const scope={question,...(context && {context}),...(nextStep && {nextStep}),...(answers && {answers:[...new Set(answers)]}),...(answerLabels && {answerLabels}),askedBy:target.name,assignmentQuestion:true,originThread:target.thread}
    const id=this.card(t,'input',scope)
    if (target.thread!==t.thread) this.event(target.thread,t.id,target.author,'card',{
      id,ownerQuestion:true,notifyOwner:true,text:question,...(target.routedBuildQuestion && {routedBuildQuestion:true}),
    })
    return id
  }
  private acknowledgeTeamMessages(thread:string, task:string, owner:string, recipients:number, interval:number) {
    this.event(thread,task,owner,'text',{
      text:`Queued a message for ${recipients} ${recipients===1 ? 'teammate' : 'teammates'}, spaced at least ${interval/1000} seconds apart.`,
    })
  }
  answerAssignmentQuestion(card:Row, answer:string) {
    const batch = this.rows("select * from team_message_batches where task=? and message=''",card.task)[0]
    const message = answer.trim()
    // Older clients can still show the generic continuation shortcut.
    if (batch && message==='Continue any useful work that does not require the missing detail. Leave blocked steps on hold and tell me what remains.')
      throw Error('Write the message you want to send to the Pack.')
    if (batch && (!message || message.length>2000))
      throw Error('Enter a message of 1 to 2,000 characters.')
    if (!this.run("update cards set state='submitted',answer=? where id=? and version=? and state='pending' and exists(select 1 from tasks t join roots r on r.id=t.root where t.id=cards.task and t.state='waiting_for_input' and r.cancelled=0)",JSON.stringify({answer}),card.id,card.version).changes)
      throw Error('This question is already closed.')
    this.event(card.thread,card.task,'owner','text',{text:answer,request:card.id})
    if (batch) {
      this.run('update team_message_batches set message=? where task=?',message,card.task)
      this.run("update tasks set state='waiting_for_teammate' where id=?",card.task)
      const task = this.one('select owner from tasks where id=?',card.task)
      this.acknowledgeTeamMessages(card.thread,card.task,task.owner,JSON.parse(batch.recipients).length,batch.interval)
      return
    }
    this.run("update tasks set state='queued' where id=? and state='waiting_for_input'",card.task)
  }
  card(t: Row, kind: string, scope: Record<string, unknown>) {
    if (
      this.one(
        'select count(*) n from cards c join tasks t on t.id=c.task where t.root=? and c.kind=?',
        t.root,
        kind,
      ).n >= limits.clarifications &&
      kind === 'input' && !scope.assignmentQuestion
    )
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
  choice(id: string, version: number, answer: string, custom: boolean) {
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
