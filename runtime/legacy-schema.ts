import { swarmSchema } from './swarm-state.ts'
import { reviewReadySchema } from './apps/watch-review-ready.ts'
import { coordinationMigration } from './job-coordination.ts'
import { migrateJobBudgetRenewals } from './job-budget-renewals.ts'
import { durableGoalSchema } from './durable-goals.ts'
import { councilSettingsSchema } from './council-settings.ts'
import { councilOutputSchema } from './council-outputs.ts'
import { councilRequestSchema } from './council-convene.ts'
import { liveMessageSchema } from './live-messages.ts'
import { syncFeedSchema } from './sync-feed.ts'
import { messageReactionSchema } from './message-reactions.ts'
import { councilSchema } from './council.ts'
import { deckSchema } from './deck.ts'
import { hearingSchema } from './council-hearing.ts'
import { groupRoomSchema, upgradeGroupRoom } from './group-room.ts'
import { seatSchema } from './council-seat.ts'
import { packResidentSchema } from './pack-resident.ts'
import { assignmentDisplayTitle } from './assignment-title.ts'
import { conversationSchema } from './conversation-work.ts'
import { taskInboxSchema } from './task-inbox.ts'
import { watchSignalSchema } from './watch-signals.ts'
import { ensurePageAccessColumns, pageSchema, settlePageRules } from './pages.ts'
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
import { migrateIssueBuildWorkflow } from './issue-autonomy.ts'
import { issueBuilderViewSchema } from './issue-builder-view.ts'
import { migrateWatchPolling } from './apps/watch-policy.ts'
import {
  migrateApps,
  migrateAppAccess,
  migrateWatchFeedback,
  migrateWatchCare,
  migrateWatchMerge,
} from './apps/schema.ts'
import { workMigration } from './work-handoffs.ts'
import { publicIssueHandoffSchema } from './public-issue-handoff.ts'
import { migrateConsultations } from './parallel-consultations.ts'
import { profileMigration } from './teammate-profile.ts'
import { firstAssignmentMigration } from './first-assignment.ts'
import { documentSchema } from './document-proposals.ts'
import { agentInstructionMigration } from './agent-instructions.ts'
import { workspaceMigration, migrateWorkspaceLocation } from './pack-config.ts'
import { readAccountPacket } from './account-packet.ts'
import { migrateNestedSourceLineage } from './toolkit/access.ts'
import { chatRoutineControlsSchema, chatRoutineMigration } from './chat-routines.ts'
import { slackReportRoutineSchema } from './slack-report-routines.ts'
import { chiefReleaseGoalMigration, releaseGoalMigration, releaseGoalWakeMigration } from './release-goals.ts'
import { sentryPrReviewSchema } from './sentry-pr-reviews.ts'
import { packOutcomesSchema } from './pack-outcomes.ts'
import { migrateWorkWatchFacts, migrateWorkWatchSignals, workWatchMigration } from './work-watches.ts'
import { workBriefMigration } from './work-brief.ts'
import { codingMigration } from './toolkit/coding/settings.ts'
import {
  toolkitSchema,
  integrationMigration,
  chromeReceiptMigration,
  windowReceiptMigration,
} from './toolkit/schema.ts'
import { relayPermission } from './relay-memory.ts'
import { teamMessageMigration } from './team-messages.ts'
import { installSourceContext } from './source-context.ts'
import { workingSchema } from './working-note.ts'
import { profileDeclaration, profileSchema, upgradeProfileDeclarations } from './profile-facts.ts'
import { memorySchema } from './private-memory.ts'
import { semanticSchema } from './semantic.ts'
import { knowledgeSchema } from './knowledge.ts'
import { limits, type Pack } from './store.ts'

export function applyLegacySchema(p: Pack) {
  const version = p.one('pragma user_version').user_version
  if (version === 0)
    p.db.exec(`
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
    p.db.exec(`BEGIN;ALTER TABLE threads ADD COLUMN previous_binding TEXT;
      CREATE TABLE registrations(path TEXT PRIMARY KEY,name TEXT);
      CREATE TABLE groups(id TEXT PRIMARY KEY REFERENCES threads, members TEXT);
      CREATE TABLE rejection(reason TEXT PRIMARY KEY,count INTEGER);
      PRAGMA user_version=2;COMMIT;`)
  if (version < 3)
    p.db.exec(
      `BEGIN;CREATE TABLE switches(thread TEXT PRIMARY KEY REFERENCES threads,binding TEXT,grant_ref TEXT);PRAGMA user_version=3;COMMIT;`,
    )
  if (version < 4)
    p.db.exec(
      `BEGIN;CREATE TABLE reports(id TEXT PRIMARY KEY,task TEXT REFERENCES tasks,version TEXT,content TEXT,status TEXT);PRAGMA user_version=4;COMMIT;`,
    )
  if (version < 5)
    p.db.exec(
      'BEGIN; ALTER TABLE roots ADD COLUMN native_turns INTEGER NOT NULL DEFAULT 0; PRAGMA user_version=5; COMMIT;',
    )
  if (version < 6)
    p.tx(() => {
      p.db.exec(`
        CREATE TABLE removed_members(member TEXT PRIMARY KEY REFERENCES agents, removed_at INTEGER NOT NULL);
        CREATE VIEW active_agents AS SELECT a.*,a.rowid-1 AS portrait_index FROM agents a WHERE NOT EXISTS(SELECT 1 FROM removed_members m WHERE m.member=a.id);
        CREATE VIEW active_threads AS SELECT h.* FROM threads h WHERE NOT EXISTS(SELECT 1 FROM removed_members m WHERE m.member=h.owner OR m.member=h.peer OR EXISTS(SELECT 1 FROM groups g,json_each(g.members) j WHERE g.id=h.id AND j.value=m.member));
        CREATE TABLE owner_relays(member TEXT NOT NULL REFERENCES agents,label TEXT NOT NULL,audience TEXT REFERENCES agents,payload TEXT NOT NULL,source TEXT NOT NULL REFERENCES events,PRIMARY KEY(member,label));
        PRAGMA user_version=6;`)
      for (const e of p.db
        .prepare(
          "select e.id,e.body,a.id member,a.name from events e join threads h on h.id=e.thread join agents a on a.id=h.owner where e.author='owner' and e.kind='text' and h.peer is null and not exists(select 1 from groups g where g.id=h.id) order by e.rowid",
        )
        .iterate()) {
        const permission = relayPermission(JSON.parse(String(e.body)).text, String(e.name))
        if (!permission) continue
        p.run('delete from owner_relays where member=? and label=?', e.member, permission.label)
        if (
          permission.text &&
          (!permission.audience ||
            (!permission.namedOnly && ['this pack', 'my pack', 'the pack'].includes(permission.audience)))
        )
          p.run('insert into owner_relays values(?,?,NULL,?,?)', e.member, permission.label, permission.text, e.id)
      }
    })
  if (version < 7)
    p.tx(() => {
      p.db.exec(`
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
      for (const e of p.rows(
        "select e.id,e.body,h.owner from events e join threads h on h.id=e.thread where e.kind='text' and e.author='owner' and h.peer is null and not exists(select 1 from groups g where g.id=h.id) order by e.rowid",
      ))
        p.rememberPreference(e.owner, e.id, JSON.parse(e.body).text)
    })
  if (version < 8)
    p.db.exec(`BEGIN;
      CREATE TABLE message_handoffs(task TEXT PRIMARY KEY REFERENCES tasks,recipient TEXT NOT NULL REFERENCES agents,label TEXT NOT NULL,child TEXT UNIQUE REFERENCES tasks);
      CREATE TABLE held_messages(child TEXT PRIMARY KEY REFERENCES tasks,payload TEXT NOT NULL,source TEXT NOT NULL REFERENCES events);
      PRAGMA user_version=8;COMMIT;`)
  if (version < 9)
    p.tx(() => {
      p.db.exec(`ALTER TABLE agents ADD COLUMN color TEXT;
          ALTER TABLE consultations ADD COLUMN owner_question TEXT;
          CREATE TABLE hidden_messages(event TEXT PRIMARY KEY REFERENCES events);
          PRAGMA user_version=9;`)
      for (const row of p.rows(
        'select c.child,c.request,t.owner from consultations c join tasks t on t.id=c.child where c.answer is null',
      ))
        p.captureOwnerQuestion(row.child, row.request, row.owner)
    })
  if (version < 10) p.tx(() => p.db.exec(knowledgeSchema))
  if (version < 11) p.tx(() => p.db.exec(memorySchema))
  if (version < 12) p.tx(() => p.db.exec(semanticSchema))
  if (version < 13) p.tx(() => installSourceContext(p))
  if (version < 14) p.tx(() => p.db.exec(workingSchema))
  if (version < 15)
    p.tx(() =>
      p.db.exec(`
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
    p.tx(() => {
      p.db.exec(profileSchema)
      for (const e of p.rows(
        `select e.id,h.owner,json_extract(e.body,'$.text') text from events e join threads h on h.id=e.thread
           where e.kind='text' and e.author='owner' and h.peer is null and length(json_extract(e.body,'$.text'))<=320
           and not exists(select 1 from groups g where g.id=h.id) and not exists(select 1 from hidden_messages m where m.event=e.id)
           and json_extract(e.body,'$.workingRequest') is null order by e.rowid`,
      )) {
        const fact = profileDeclaration(e.text)
        if (fact) p.saveProfileFact(e.owner, e.id, fact)
      }
    })
  if (version < 17)
    p.tx(() => {
      // Recover only newly recognized owner declarations. A previously
      // recognized field might have been explicitly removed on v16.
      const seen = new Set<string>()
      for (const e of p.rows(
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
        if (!profileDeclaration(e.text)) p.saveProfileFact(e.owner, e.id, fact)
      }
      p.db.exec('pragma user_version=17')
    })
  if (version < 18) p.tx(() => p.db.exec(toolkitSchema))
  if (version < 19)
    p.tx(() => {
      if (!p.rows('pragma table_info(agents)').some((c) => c.name === 'pattern'))
        p.db.exec("ALTER TABLE agents ADD COLUMN pattern TEXT NOT NULL DEFAULT 'solid'")
      p.db.exec(
        'CREATE TABLE IF NOT EXISTS chat_file_bytes(hash TEXT PRIMARY KEY, bytes BLOB NOT NULL); PRAGMA user_version=19;',
      )
    })
  if (version < 20)
    p.tx(() => {
      // Old account continuations could resume a toolkit thread in plain-text mode.
      // Repair only agent replies linked to the actual consultation and native segment.
      for (const event of p.rows(`select e.id,json_extract(e.body,'$.text') as text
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
          p.run("update events set body=json_set(body,'$.text',?) where id=?", decoded.text, event.id)
      }
      p.db.exec('pragma user_version=20')
    })
  if (version < 21) p.tx(() => upgradeProfileDeclarations(p))
  if (version < 22) p.tx(() => p.db.exec(documentSchema))
  if (version < 23)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS goal_consultations(child TEXT PRIMARY KEY REFERENCES consultations(child), invocation TEXT UNIQUE NOT NULL REFERENCES kit_activity(id));
      PRAGMA user_version=23;`),
    )
  if (version < 24)
    p.tx(() => {
      if (!p.rows('pragma table_info(message_handoffs)').some((c) => c.name === 'owner_only'))
        p.db.exec('ALTER TABLE message_handoffs ADD COLUMN owner_only INTEGER NOT NULL DEFAULT 0')
      p.db.exec('PRAGMA user_version=24')
    })
  if (version < 25) p.tx(() => p.db.exec(workspaceMigration))
  if (version < 26) p.tx(() => p.db.exec(agentInstructionMigration))
  if (version < 27)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS generated_handoffs(
        task TEXT PRIMARY KEY REFERENCES message_handoffs(task),
        invocation TEXT NOT NULL UNIQUE REFERENCES kit_activity(id));
      PRAGMA user_version=27;`),
    )
  if (version < 28)
    p.tx(() => {
      p.db.exec(
        `CREATE TABLE IF NOT EXISTS kit_preferences(id INTEGER PRIMARY KEY CHECK(id=1), search_mode TEXT NOT NULL CHECK(search_mode IN ('auto','manual')));`,
      )
      p.run(
        `insert or ignore into kit_preferences select 1,case when target is null and (select revision from kit_settings)=1 then 'auto' else 'manual' end from search_settings`,
      )
      p.db.exec('PRAGMA user_version=28')
    })
  if (version < 29)
    p.tx(() => {
      if (!p.rows('pragma table_info(pack)').some((c) => c.name === 'icon'))
        p.db.exec("alter table pack add column icon text not null default 'GiCircleForest'")
      p.db.exec('pragma user_version=29')
    })
  if (version < 30)
    p.tx(() =>
      p.db.exec(`
 CREATE TABLE IF NOT EXISTS team_audit(id INTEGER PRIMARY KEY CHECK(id=1), revision TEXT NOT NULL, homebase TEXT NOT NULL, state TEXT NOT NULL, phase TEXT NOT NULL, report TEXT, at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS team_recruits(specialty TEXT PRIMARY KEY, member TEXT NOT NULL REFERENCES agents(id));
 PRAGMA user_version=30;
`),
    )
  if (version < 31)
    p.tx(() => {
      const columns = new Set(p.rows('pragma table_info(team_audit)').map((c) => c.name))
      if (!columns.has('entered')) p.run('delete from team_audit')
      for (const [name, definition] of Object.entries({
        entered: 'integer not null default 0',
        questions: 'text',
        answers: 'text',
        failed_stage: 'text',
      })) {
        if (!columns.has(name)) p.db.exec('alter table team_audit add column ' + name + ' ' + definition)
      }
      p.db.exec('pragma user_version=31')
    })
  if (version < 32) p.tx(() => p.db.exec(firstAssignmentMigration))
  if (version < 33) p.tx(() => p.db.exec(profileMigration))
  if (version < 34) p.tx(() => migrateConsultations(p))
  if (version < 35) p.tx(() => p.db.exec(workMigration))
  if (version < 36) p.tx(() => p.db.exec(integrationMigration))
  if (version < 37)
    p.tx(() => {
      const columns = new Set(p.rows('pragma table_info(kit_jobs)').map((r) => r.name))
      for (const [name, definition] of Object.entries({
        phase: "text not null default 'files'",
        vector_done: 'integer not null default 0',
        vector_total: 'integer not null default 0',
      })) {
        if (!columns.has(name)) p.db.exec('alter table kit_jobs add column ' + name + ' ' + definition)
      }
      if (!p.rows('pragma table_info(kit_chunks)').some((r) => r.name === 'content_hash'))
        p.db.exec('alter table kit_chunks add column content_hash text')
      p.db.exec(
        'create index if not exists kit_chunk_hash on kit_chunks(source,content_hash); create index if not exists kit_chunk_model on kit_chunks(source,model); pragma user_version=37',
      )
    })
  if (version < 38)
    p.tx(() => {
      if (!p.rows('pragma table_info(roots)').some((row) => row.name === 'budget_windows'))
        p.db.exec('ALTER TABLE roots ADD COLUMN budget_windows INTEGER NOT NULL DEFAULT 1')
      if (!p.rows('pragma table_info(roots)').some((row) => row.name === 'context_root'))
        p.db.exec('ALTER TABLE roots ADD COLUMN context_root TEXT')
      p.db.exec(`CREATE INDEX IF NOT EXISTS conversation_roots ON roots(coalesce(context_root,id));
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
  if (version < 39)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS routines(id TEXT PRIMARY KEY, member TEXT NOT NULL REFERENCES agents, clock TEXT NOT NULL, zone TEXT NOT NULL, weekdays INTEGER NOT NULL, enabled INTEGER NOT NULL, next_at INTEGER NOT NULL, revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS management_creations(request TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,member TEXT NOT NULL REFERENCES agents,thread TEXT NOT NULL REFERENCES threads);
      CREATE TABLE IF NOT EXISTS routine_runs(task TEXT PRIMARY KEY REFERENCES tasks, routine TEXT NOT NULL REFERENCES routines, occurrence TEXT NOT NULL, scheduled INTEGER NOT NULL, revision INTEGER NOT NULL, outcome TEXT, summary TEXT, finished INTEGER, UNIQUE(routine,occurrence));
      CREATE TABLE IF NOT EXISTS routine_seen(routine TEXT NOT NULL REFERENCES routines, member TEXT NOT NULL, issue TEXT NOT NULL, covered INTEGER NOT NULL, seen INTEGER NOT NULL, PRIMARY KEY(routine,member,issue));
      PRAGMA user_version=39`),
    )
  if (version < 40)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS github_watches(id TEXT PRIMARY KEY,member TEXT NOT NULL REFERENCES agents,thread TEXT NOT NULL REFERENCES threads,repository TEXT COLLATE NOCASE NOT NULL,number INTEGER NOT NULL,url TEXT NOT NULL,resources TEXT NOT NULL,snapshot TEXT NOT NULL,status TEXT NOT NULL,checked INTEGER NOT NULL,next_at INTEGER NOT NULL,generation INTEGER NOT NULL DEFAULT 1,error TEXT,UNIQUE(member,repository,number));
      CREATE INDEX IF NOT EXISTS due_github_watches ON github_watches(status,next_at);
      CREATE TABLE IF NOT EXISTS github_watch_checks(task TEXT PRIMARY KEY REFERENCES tasks,watch TEXT NOT NULL REFERENCES github_watches,generation INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS watch_check_lookup ON github_watch_checks(watch,generation);
      PRAGMA user_version=40`),
    )
  if (version < 41)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS inbox_reviewed(event TEXT PRIMARY KEY REFERENCES events ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS events_by_task_kind ON events(task,kind);
      PRAGMA user_version=41`),
    )
  if (version < 42)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS github_triage_seen(member TEXT NOT NULL REFERENCES agents,repository TEXT COLLATE NOCASE NOT NULL,number INTEGER NOT NULL,disposition TEXT NOT NULL,PRIMARY KEY(member,repository,number));
      CREATE TABLE IF NOT EXISTS github_triage_cursor(member TEXT NOT NULL REFERENCES agents,repository TEXT COLLATE NOCASE NOT NULL,cursor TEXT NOT NULL,PRIMARY KEY(member,repository));
      PRAGMA user_version=42`),
    )
  if (version < 43)
    p.tx(() => {
      const fields = new Set(p.rows('pragma table_info(outbox)').map((row) => row.name))
      for (const field of ['queued_at', 'confirmed_at'])
        if (!fields.has(field)) p.db.exec('alter table outbox add column ' + field + ' integer')
      p.db.exec(`update outbox set queued_at=contact.at from
        (select json_extract(body,'$.id') id,min(at) at from events where kind='contact' group by 1) contact
        where outbox.id=contact.id and outbox.queued_at is null;
        pragma user_version=43`)
    })
  if (version < 44) p.tx(() => p.db.exec(codingMigration))
  if (version < 45) p.tx(() => p.db.exec(chatRoutineMigration))
  if (version < 46)
    p.tx(() => {
      if (!p.rows('pragma table_info(roots)').some((row) => row.name === 'request_limit'))
        p.db.exec('alter table roots add column request_limit integer default ' + limits.requests)
      // Migrate the owner's existing personal jobs, including any delegated segments.
      p.db.exec(`update roots set request_limit=null where id in (
        select t.root from tasks t join events e on e.task=t.id join threads h on h.id=t.thread
        where t.parent is null and h.peer is null and e.author='owner' and e.kind in ('text','upload')
        and not exists(select 1 from groups g where g.id=h.id)
        and not exists(select 1 from chat_routine_ticks c where c.task=t.id)
        and not exists(select 1 from routine_runs r where r.task=t.id)
      ); pragma user_version=46`)
    })
  if (version < 47) p.tx(() => migrateApps(p))
  if (version < 48) p.tx(() => migrateAppAccess(p))
  if (version < 49) p.tx(() => migrateWatchFeedback(p))
  if (version < 50) p.tx(() => migrateWatchCare(p))
  if (version < 51) p.tx(() => migrateWatchMerge(p))
  if (version < 52)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS watch_live(watch TEXT PRIMARY KEY REFERENCES watch_care(watch) ON DELETE CASCADE,
        generation INTEGER NOT NULL, observed INTEGER NOT NULL, snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS watch_work_steps(invocation TEXT PRIMARY KEY REFERENCES kit_activity(id) ON DELETE CASCADE, action TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS watch_review_requests(watch TEXT REFERENCES watch_care(watch) ON DELETE CASCADE,
        head TEXT NOT NULL, phase TEXT NOT NULL, PRIMARY KEY(watch,head));
      UPDATE github_watches SET next_at=min(next_at,unixepoch()*1000) WHERE status='watching' AND id IN (SELECT watch FROM watch_care);
      PRAGMA user_version=52`),
    )
  if (version < 53)
    p.tx(() => {
      if (!p.rows('pragma table_info(watch_merge)').some((row) => row.name === 'ready_observed')) {
        p.db.exec(`ALTER TABLE watch_merge ADD COLUMN ready_observed INTEGER NOT NULL DEFAULT 0;
      UPDATE watch_merge SET ready_observed=1 WHERE watch IN
        (SELECT id FROM github_watches WHERE json_extract(snapshot,'$.draft')=0);
      UPDATE github_watches SET next_at=min(next_at,unixepoch()*1000) WHERE status='watching'
        AND id IN (SELECT watch FROM watch_merge WHERE ready_observed=0 AND base!='');`)
      }
      p.db.exec('PRAGMA user_version=53')
    })
  if (version < 54)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS watch_repair_rounds(
        task TEXT PRIMARY KEY REFERENCES watch_care_jobs(task) ON DELETE CASCADE,
        head TEXT NOT NULL, strategy TEXT NOT NULL, note TEXT, dependency TEXT);
      UPDATE github_watches SET next_at=min(next_at,unixepoch()*1000)
        WHERE status='watching' AND id IN (SELECT watch FROM watch_care WHERE attempts>=3);
      PRAGMA user_version=54`),
    )
  if (version < 55)
    p.tx(() => {
      migrateWatchPolling(p)
      p.db.exec('PRAGMA user_version=55')
    })
  if (version < 56)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS watch_behavior_checks(
        task TEXT NOT NULL REFERENCES watch_repair_rounds(task) ON DELETE CASCADE,
        revision TEXT NOT NULL, verification TEXT NOT NULL, PRIMARY KEY(task,revision));
      PRAGMA user_version=56`),
    )
  if (version < 57)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS watch_scope_reviews(
        task TEXT PRIMARY KEY REFERENCES watch_repair_rounds(task) ON DELETE CASCADE,
        path TEXT NOT NULL, inspected_head TEXT);
      PRAGMA user_version=57`),
    )
  if (version < 58)
    p.tx(() => {
      const columns = p.rows('pragma table_info(watch_review_requests)').map((row) => row.name)
      if (!columns.includes('attempt'))
        p.db.exec('ALTER TABLE watch_review_requests ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1')
      if (!columns.includes('sent_at')) p.db.exec('ALTER TABLE watch_review_requests ADD COLUMN sent_at INTEGER')
      p.db.exec(`UPDATE watch_review_requests SET sent_at=coalesce(
        (SELECT at FROM watch_events e WHERE e.watch=watch_review_requests.watch
          AND e.stamp='sentinel-review:' || watch_review_requests.head),unixepoch()*1000)
        WHERE phase='sent' AND sent_at IS NULL;
        PRAGMA user_version=58`)
    })
  if (version < 59)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS watch_thread_decisions(watch TEXT REFERENCES watch_care(watch) ON DELETE CASCADE,
        head TEXT NOT NULL, thread TEXT NOT NULL, activity TEXT NOT NULL, kind TEXT NOT NULL, reason TEXT, access_revision INTEGER NOT NULL,
        PRIMARY KEY(watch,head,thread));
      PRAGMA user_version=59`),
    )
  if (version < 60)
    p.tx(() =>
      p.db.exec(`
      -- An auxiliary test or contract read used to record a denial against the source file.
      DELETE FROM watch_thread_decisions AS d WHERE kind='access'
        AND reason='Choose a regular project source, test, or documentation path.'
        AND EXISTS (SELECT 1 FROM github_watches w,json_each(w.snapshot,'$.openThreads') t
          WHERE w.id=d.watch AND json_extract(w.snapshot,'$.head')=d.head
            AND json_extract(t.value,'$.id')=d.thread
            AND json_extract(t.value,'$.path') GLOB '.claude/skills/*/scripts/*');
      PRAGMA user_version=60`),
    )
  if (version < 61)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS consultation_attachments(child TEXT PRIMARY KEY REFERENCES work_handoffs(child), reply_event TEXT NOT NULL REFERENCES events);
      PRAGMA user_version=61`),
    )
  if (version < 62)
    p.tx(() => {
      if (!p.rows('pragma table_info(consultation_attachments)').some((c) => c.name === 'context_event'))
        p.db.exec('ALTER TABLE consultation_attachments ADD COLUMN context_event TEXT REFERENCES events')
      p.db.exec('PRAGMA user_version=62')
    })
  if (version < 63)
    p.tx(() =>
      p.db.exec(`
      CREATE TABLE IF NOT EXISTS consultation_pr_targets(task TEXT REFERENCES tasks, url TEXT, head TEXT NOT NULL, opened INTEGER NOT NULL, home_repo INTEGER NOT NULL, PRIMARY KEY(task,url));
      CREATE TABLE IF NOT EXISTS consultation_pr_reviews(child TEXT PRIMARY KEY REFERENCES work_handoffs(child), url TEXT NOT NULL, head TEXT NOT NULL, diff_page INTEGER NOT NULL DEFAULT 1, diff_offset INTEGER NOT NULL DEFAULT 0, base TEXT, receipt TEXT);
      PRAGMA user_version=63`),
    )
  if (version < 64)
    p.tx(() =>
      p.db.exec(`
      -- Recheck active repairs that backed off before opening a provider session.
      UPDATE watch_care SET next_work=0 WHERE disposition='waiting'
        AND note='The repair runtime stopped before a result was recorded. Recheck the PR and completed operations before retrying.'
        AND watch IN (SELECT id FROM github_watches WHERE status='watching')
        AND task IN (SELECT t.id FROM tasks t JOIN roots r ON r.id=t.root WHERE t.state='blocked'
          AND r.requests=0 AND NOT EXISTS (SELECT 1 FROM segments s WHERE s.task=t.id));
      PRAGMA user_version=64`),
    )
  if (version < 65)
    p.tx(() => {
      const columns = p.rows('pragma table_info(teammate_profiles)').map((row) => row.name)
      for (const field of ['description', 'dayToDay'])
        if (!columns.includes(field))
          p.db.exec(`alter table teammate_profiles add column ${field} text not null default ''`)
      p.db.exec('pragma user_version=65')
    })
  if (version < 66)
    p.tx(() => {
      p.db.exec(`insert or ignore into kit_denials(member,resource) select id,'desktop.verify' from agents;
        create trigger if not exists kit_desktop_opt_in after insert on agents begin
          insert or ignore into kit_denials(member,resource) values(new.id,'desktop.verify');
        end;
        pragma user_version=66`)
    })
  if (version < 67)
    p.tx(() =>
      p.db.exec(`
      create table if not exists watch_runner_checks(task text references watch_repair_rounds(task) on delete cascade,
        head text not null, path text not null, outcome text not null, at integer not null, primary key(task, head, path, outcome));
      pragma user_version=67`),
    )
  if (version < 68)
    p.tx(() =>
      p.db.exec(`
      create table if not exists owner_inputs(key text primary key, value text not null);
      pragma user_version=68`),
    )
  if (version < 69) p.tx(() => p.db.exec(issueBatchMigration))
  if (version < 70)
    p.tx(() =>
      p.db.exec(`
      create table if not exists background_assignments(child text primary key references consultations,
        lead text not null references tasks, fingerprint text not null, unique(lead,fingerprint));
      pragma user_version=70;`),
    )
  if (version < 71)
    p.tx(() =>
      p.db.exec(`
      create table if not exists consultation_steps(child text primary key references consultations(child),
        lead text not null references tasks, fingerprint text not null, read_only integer not null,
        unique(lead,fingerprint));
      pragma user_version=71;`),
    )
  p.db.exec(serialIssueBatchSchema)
  p.db.exec(pageSchema)
  ensurePageAccessColumns(p)
  settlePageRules(p)
  p.db.exec(ownerReportPageSchema)
  p.db.exec(pageInteractionSchema + wateringSchema)
  p.db.exec(messageReactionSchema)
  p.db.exec(modelUsageSchema)
  p.db.exec(taskTraceSchema)
  p.db.exec(watchMergeRequestSchema)
  if (!p.rows('pragma table_info(model_usage)').some((c) => c.name === 'cost'))
    p.db.exec('alter table model_usage add column cost real')
  const parallelSchema = p.one("select sql from sqlite_schema where name='issue_batch_parallel'").sql
  if (/slots\s+BETWEEN\s+2\s+AND\s+10\b/i.test(parallelSchema))
    p.tx(() =>
      p.db.exec(`
      alter table issue_batch_parallel rename to prior_issue_batch_parallel;
      create table issue_batch_parallel (
        batch text primary key references serial_issue_batches(batch),
        slots integer not null check(slots between 2 and ${issueBuildLimit})
      );
      insert into issue_batch_parallel select batch,slots from prior_issue_batch_parallel;
      drop table prior_issue_batch_parallel;
    `),
    )
  if (version < 72) p.tx(() => migrateIssueBuildWorkflow(p))
  if (version < 73)
    p.tx(() => {
      if (!p.rows('pragma table_info(agents)').some((column) => column.name === 'glasses'))
        p.db.exec("alter table agents add column glasses text not null default 'none'")
      p.db.exec('pragma user_version=73')
    })
  p.db.exec(issueBuilderViewSchema)
  p.db.exec(conversationSchema)
  p.db.exec(taskInboxSchema)
  p.db.exec(watchSignalSchema)
  p.db.exec(packResidentSchema)
  p.db.exec(liveMessageSchema)
  p.db.exec(councilSchema)
  p.db.exec(deckSchema)
  p.db.exec(councilWatchSchema)
  p.db.exec(councilRequestSchema)
  p.db.exec(councilSettingsSchema)
  p.db.exec(councilOutputSchema)
  p.db.exec(hearingSchema)
  p.db.exec(groupRoomSchema)
  upgradeGroupRoom(p)
  p.db.exec(seatSchema)
  p.run("update conversation_turns set state='queued',started=null where state='running'")
  // Additive cache: also initialize Packs which already passed migration 38.
  p.db.exec(
    `CREATE TABLE IF NOT EXISTS kit_graphify(source TEXT PRIMARY KEY REFERENCES kit_sources ON DELETE CASCADE, revision TEXT NOT NULL, built INTEGER NOT NULL, files INTEGER NOT NULL, graph TEXT NOT NULL);`,
  )
  if (version < 74)
    p.tx(() =>
      p.db.exec(`
      create table if not exists watch_chat_descriptions(
        id integer primary key, watch text not null references github_watches(id) on delete cascade,
        thread text not null references threads(id), text text not null, at integer not null);
      create index if not exists watch_chat_description_order on watch_chat_descriptions(watch,thread,id);
      pragma user_version=74`),
    )
  if (version < 75)
    p.tx(() => {
      if (!p.rows('pragma table_info(pr_job_drafts)').some((column) => column.name === 'base_revision')) {
        p.db.exec(`
          alter table pr_job_drafts rename to prior_pr_job_drafts;
          ${prJobDraftSchema}
          insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits)
          select task,repository,target,branch,revision,'',edits from prior_pr_job_drafts;
          drop table prior_pr_job_drafts;
        `)
      }
      p.db.exec('pragma user_version=75')
    })
  if (version < 76) p.tx(() => migrateWorkspaceLocation(p))
  if (version < 77)
    p.tx(() =>
      p.db.exec(`
      create table if not exists assignment_approval_rules (
        fingerprint text primary key, operation text not null references operations(id)
      );
      pragma user_version=77
    `),
    )
  if (version < 78)
    p.tx(() => {
      if (!p.rows('pragma table_info(tasks)').some((column) => column.name === 'slept'))
        p.db.exec('ALTER TABLE tasks ADD COLUMN slept INTEGER NOT NULL DEFAULT 0')
      p.db.exec('pragma user_version=78')
    })
  if (version < 79) p.tx(() => p.db.exec(slackConversationMigration))
  if (version < 80) p.tx(() => p.db.exec(workWatchMigration))
  if (version < 81) p.tx(() => p.db.exec(workBriefMigration))
  if (version < 82) p.tx(() => p.db.exec(telegramOwnerMigration))
  if (version < 83) p.db.exec('pragma user_version=83')
  if (version < 84) p.tx(() => p.db.exec(chromeReceiptMigration))
  if (version < 85) p.tx(() => p.db.exec(teamMessageMigration))
  if (version < 86) p.tx(() => p.db.exec(windowReceiptMigration))
  if (version < 87) p.tx(() => p.db.exec(releaseGoalMigration))
  if (version < 88) p.tx(() => p.db.exec(releaseGoalWakeMigration))
  if (version < 89) p.tx(() => migrateWorkWatchFacts(p))
  if (version < 90) p.tx(() => p.db.exec(chiefReleaseGoalMigration))
  p.db.exec(chatRoutineControlsSchema)
  p.db.exec(slackReportRoutineSchema)
  if (!p.rows('pragma table_info(slack_report_requests)').some((column) => column.name === 'route_revision'))
    p.db.exec('ALTER TABLE slack_report_requests ADD COLUMN route_revision TEXT')
  p.db.exec(routinePageReportsSchema)
  if (version < 91 || !p.rows("select 1 from sqlite_master where type='table' and name='work_watch_sources'").length)
    p.tx(() => migrateWorkWatchSignals(p))
  if (version < 92)
    p.tx(() => {
      if (!p.rows('pragma table_info(roots)').some((column) => column.name === 'read_only_scope'))
        p.db.exec("ALTER TABLE roots ADD COLUMN read_only_scope TEXT CHECK(read_only_scope IN ('task','workspace'))")
      p.db.exec('pragma user_version=92')
    })
  if (version < 93)
    p.tx(() => {
      migrateNestedSourceLineage(p)
      p.db.exec('pragma user_version=93')
    })
  p.db.exec(durableGoalSchema)
  migrateJobBudgetRenewals(p)
  p.db.exec(swarmSchema)
  p.db.exec(coordinationMigration)
  if (version < 94)
    p.tx(() =>
      p.db.exec(`
      create table if not exists task_pauses(task text primary key references tasks(id));
      create index if not exists tasks_by_parent on tasks(parent);
      create table if not exists task_event_waits(
        token text primary key, task text not null references tasks(id), event text unique references events(id)
      );
      create unique index if not exists task_pending_event on task_event_waits(task) where event is null;
      pragma user_version=94;
    `),
    )
  if (version < 95) p.tx(() => p.db.exec(reviewReadySchema + 'pragma user_version=95;'))
  if (version < 96)
    p.tx(() => {
      if (!p.rows('pragma table_info(routines)').some((column) => column.name === 'hourly'))
        p.db.exec('ALTER TABLE routines ADD COLUMN hourly INTEGER NOT NULL DEFAULT 0 CHECK(hourly IN (0,1))')
      const runColumns = p.rows('pragma table_info(routine_runs)')
      if (!runColumns.some((column) => column.name === 'complete'))
        p.db.exec('ALTER TABLE routine_runs ADD COLUMN complete INTEGER CHECK(complete IN (0,1))')
      if (!runColumns.some((column) => column.name === 'coalesced_through'))
        p.db.exec('ALTER TABLE routine_runs ADD COLUMN coalesced_through INTEGER')
      p.db.exec('pragma user_version=96')
    })
  if (version < 97) p.tx(() => p.db.exec(packExtensionsSchema + 'pragma user_version=97;'))
  if (version < 98)
    p.tx(() => {
      if (!p.rows('pragma table_info(tasks)').some((column) => column.name === 'display_title'))
        p.db.exec('alter table tasks add column display_title text')
      const update = p.db.prepare('update tasks set display_title=? where id=?')
      for (const task of p.rows('select id,input from tasks where display_title is null')) {
        update.run(assignmentDisplayTitle(task.input), task.id)
      }
      p.db.exec('pragma user_version=98')
    })
  if (!p.rows('pragma table_info(pack)').some((column) => column.name === 'colorTheme'))
    p.db.exec('ALTER TABLE pack ADD COLUMN colorTheme TEXT')
  p.db.exec(
    'create table if not exists pack_alpha(member text primary key references agents(id), singleton integer not null unique check(singleton=1))',
  )
  p.db.exec(
    'create table if not exists pack_second(member text primary key references agents(id), singleton integer not null unique check(singleton=1))',
  )
  p.db.exec(
    'create table if not exists pack_capacity_hiring(member text primary key references agents(id), singleton integer not null unique check(singleton=1))',
  )
  // Some long-lived Packs were already past v38 when source failure receipts were added.
  p.db.exec(
    'CREATE TABLE IF NOT EXISTS kit_source_failures(invocation TEXT PRIMARY KEY, task TEXT NOT NULL, source TEXT NOT NULL, path TEXT NOT NULL, device INTEGER NOT NULL, inode INTEGER NOT NULL, tool TEXT NOT NULL, audience TEXT NOT NULL);',
  )
  p.db.exec(denSchema)
  p.db.exec(publicIssueHandoffSchema)
  p.db.exec(packOutcomesSchema)
  p.db.exec(
    "create index if not exists kit_evidence_expiry on kit_evidence(expires); create index if not exists tasks_by_state on tasks(state); create index if not exists kit_activity_queued on kit_activity(outcome) where outcome='queued'",
  )
  p.db.exec(sentryPrReviewSchema)
  p.db.exec(
    `create table if not exists group_titles(thread text primary key references groups(id), title text not null, initial_title text not null default '')`,
  )
  p.db.exec(syncFeedSchema)
  p.tx(() => p.routeExistingBuildQuestions())
  p.db.exec(`create table if not exists consultation_capacity_routes (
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
  p.db.exec(
    'CREATE INDEX IF NOT EXISTS tasks_by_root ON tasks(root); CREATE INDEX IF NOT EXISTS outbox_by_state ON outbox(state)',
  )
}
