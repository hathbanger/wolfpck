import { sideCheckSchema } from './side-checks.ts'
import { sideAnswerSchema } from './side-answers.ts'
import { messageStartSchema } from './message-starts.ts'
import { sideGoalSchema, sideKindSchema, sideSchema } from './side-sessions.ts'
import type { Pack } from './store.ts'
import { routineTitleSchema } from './routine-titles.ts'
import { syncConversationLiveMessage } from './conversation-work.ts'
import { ownerSummarySchema } from './owner-summary.ts'
import { ownerDecisionSchema } from './authority/decide.ts'
import { refusalSchema } from './authority/refusals.ts'
import { retireBabysitting } from './apps/retired.ts'
import { savedMergeApprovalSchema } from './apps/saved-merge-approval.ts'
import { tuningSchema } from './profile-tuning-schema.ts'
import { taughtSchema } from './taught-lessons.ts'
import { memorySourceContextMigration } from './source-context.ts'

export type Migration = {
  up(p: Pack): void
  after?: readonly string[]
}

export const migrations: Record<string, Migration> = {
  'access-proposals': {
    up(p) {
      p.db.exec(`create table access_proposals(code text primary key, task text not null references tasks on delete cascade,
        alpha text not null references agents, thread text not null references threads, settings text not null,
        created integer not null, opened integer)`)
      p.db.exec('create index access_proposals_task on access_proposals(task)')
    },
  },
  'check-receipts': {
    up(p) {
      p.db.exec(`create table check_receipts(invocation text primary key references kit_activity on delete cascade, command text not null,
        project text not null, result text not null check(result in ('passed','failed','unverified')), files text)`)
    },
  },
  // The primary key held a second copy of every row. This keeps the same rows once.
  'compact-access-lineage': {
    up(p) {
      // The old table accepted empty values. Such a Pack keeps its table as it is, so no row is lost and it still opens.
      if (p.rows('select 1 from kit_exposure where context is null or member is null or resource is null limit 1').length) return
      p.db.exec(`create table kit_exposure_compact(context text not null, member text not null, resource text not null, epoch integer not null,
        primary key(context,member,resource,epoch)) without rowid`)
      p.db.exec('insert into kit_exposure_compact select context,member,resource,epoch from kit_exposure order by context,member,resource,epoch')
      const count = (table: string) => p.one(`select count(*) n from ${table}`).n
      if (count('kit_exposure') !== count('kit_exposure_compact')) throw Error('Access lineage could not be copied')
      p.db.exec('drop table kit_exposure')
      // Views and triggers already name kit_exposure, so the rename must leave them as they are.
      p.db.exec('pragma legacy_alter_table=on')
      try {
        p.db.exec('alter table kit_exposure_compact rename to kit_exposure')
      } finally {
        p.db.exec('pragma legacy_alter_table=off')
      }
    },
  },
  'conversation-owner-summaries': {
    up(p) {
      p.db.exec(ownerSummarySchema)
      p.db.exec(`create trigger sync_conversation_owner_summaries_insert after insert on conversation_owner_summaries begin
        insert into sync_log(kind,key) values('work',new.task); end`)
    },
  },
  // One mark covered both an agent's own notes and messages meant for one person. Keep the second kind held.
  'held-messages': {
    up(p) {
      p.db.exec(`with held(thread) as (
          select thread from events where kind='text' and (json_extract(body,'$.forwardedFrom') is not null or json_extract(body,'$.verbatim')=1)
          union select lead.thread from events e join tasks child on child.id=e.task join tasks lead on lead.id=child.parent
            where e.kind='text' and json_extract(e.body,'$.verbatim')=1)
        update segments set manifest=json_set(manifest,'$.heldMessage',1) where json_extract(manifest,'$.privatePeerReply')=1
          and (thread in (select thread from held)
            or exists(select 1 from kit_activity a where a.run=segments.id and a.tool='connections.send')
            or exists(select 1 from message_handoffs h where h.task=segments.task))`)
    },
  },
  'inline-conversation-results': {
    after: ['conversation-owner-summaries'],
    up(p) {
      // Refresh cached work on connected clients and update existing native cards in place.
      // Original reply events remain the source of the full text.
      p.db.exec(`insert into sync_log(kind,key) select distinct 'work',task from conversation_owner_summaries
        where method in ('model','fallback')`)
      for (const { task } of p.rows(`select distinct s.task from conversation_owner_summaries s
        join live_messages m on m.source='task/'||s.task
        where s.method in ('model','fallback') and json_extract(m.body,'$.summary')=s.text`))
        syncConversationLiveMessage(p, task)
    },
  },
  'manual-work-watch-checks': {
    up(p) {
      p.db.exec(`create table manual_work_watch_checks(
        routine text primary key references work_watches(routine) on delete cascade,
        task text unique references tasks(id) on delete cascade
      )`)
    },
  },
  'mcp-connections': {
    up(p) {
      p.db.exec(`create table mcp_connections(id text primary key, url text not null unique, name text not null, namespace text not null unique,
          state text not null check(state in ('adding','signing_in','connected','needs_sign_in','disconnected')),
          tools text not null default '[]', checked integer not null default 0, card text, created integer not null);
        create table mcp_allowed(connection text not null references mcp_connections on delete cascade, tool text not null,
          definition text not null, at integer not null, primary key(connection, tool));
        create table mcp_approvals(card text primary key references cards on delete cascade, root text not null, action text not null,
          state text not null check(state in ('asked','used')), created integer not null)`)
    },
  },
  'memory-source-context': {
    up(p) {
      p.db.exec(memorySourceContextMigration)
    },
  },
  'merge-rechecks': {
    up(p) {
      p.db.exec(`create table merge_rechecks(root text not null references roots, pulls text not null, task text not null references tasks,
        at integer not null, primary key(root,pulls))`)
      p.db.exec('create index merge_rechecks_task on merge_rechecks(task)')
    },
  },
  'merge-waits': {
    up(p) {
      p.db.exec(`create table merge_waits(watch text primary key references github_watches on delete cascade, consent text not null,
        task text not null, head text not null, at integer not null)`)
      p.db.exec('create index merge_waits_task on merge_waits(task)')
      p.db.exec(`create table side_feedback(side text not null, watch text not null, link text not null, at integer not null,
        reminded integer not null default 0, passed integer not null default 0, primary key(side,watch,link)) without rowid`)
      p.db.exec('alter table watch_repair_rounds add column queued_at integer')
      p.db.exec('alter table watch_repair_rounds add column must_run integer not null default 0')
    },
  },
  'message-starts': {
    up(p) {
      p.db.exec(messageStartSchema)
    },
  },
  'model-call-traces': {
    up(p) {
      p.db.exec('alter table model_usage add column trace text')
    },
  },
  'outside-content': {
    up(p) {
      p.db.exec(`create table outside_content(task text not null references tasks on delete cascade, source text not null, origin text not null,
        via text, at integer not null, primary key(task,source,origin))`)
      p.db.exec(`create table outside_effects(invocation text primary key references kit_activity on delete cascade,
        task text not null references tasks on delete cascade, effect text not null, sources text not null,
        direct integer not null)`)
      p.db.exec('create index outside_effects_task on outside_effects(task)')
    },
  },
  'outside-content-asks': {
    up(p) {
      p.db.exec(`create table outside_asks(invocation text primary key references kit_activity on delete cascade,
        task text not null references tasks on delete cascade, effect text not null, origins text not null,
        named integer not null check(named in (0,1)), at integer not null)`)
      p.db.exec('create index outside_asks_task on outside_asks(task)')
    },
  },
  'owner-decisions': {
    up(p) {
      p.db.exec(ownerDecisionSchema)
    },
  },
  'page-notes': {
    up(p) {
      p.db.exec(`create table page_notes(
        page text not null references pages(token) on delete cascade, scope text not null, id text not null,
        start integer not null, quote text not null, tags text not null, comment text not null, version integer not null,
        primary key(page,scope,id))`)
    },
  },
  'plan-step-reports': {
    up(p) {
      p.db.exec(`create table plan_step_reports(work text not null references page_work(id),step integer not null check(step between 1 and 24),
        status text not null check(status in ('done','blocked','skipped')),detail text not null,segment text not null,at integer not null,primary key(work,step))`)
    },
  },
  'pr-finish': {
    up(p) {
      p.db.exec(`create table pr_finish_policy(id integer primary key check(id=1), consent text not null,
        repository text not null collate nocase, homebase text not null)`)
      p.db.exec(`create table pr_finish_watches(watch text primary key references github_watches on delete cascade, task text,
        consent text, head text, sensitive text, nudged text, finisher text, held integer not null default 0,
        heard integer not null default 0, listener text, listening integer)`)
      p.db.exec('create table pr_authors(url text not null collate nocase, member text not null, primary key(url,member)) without rowid')
    },
  },
  'pr-push-tests': {
    up(p) {
      p.db.exec(`create table pr_push_tests(head text not null, url text not null, root text not null references roots on delete cascade,
        passed integer not null, left_to_ci integer not null, at integer not null, ci text, ci_at integer, primary key(head,url))`)
    },
  },
  'pr-tool-calls': {
    up(p) {
      p.db.exec(`create table pr_tool_calls(id integer primary key, root text not null references roots on delete cascade,
        action text not null, outcome text not null, steps integer not null, ms integer not null, at integer not null)`)
      p.db.exec('create index pr_tool_calls_root on pr_tool_calls(root)')
    },
  },
  'profile-tunings': {
    up(p) {
      p.db.exec(tuningSchema)
    },
  },
  'push-type-checks': {
    up(p) {
      p.db.exec(`create table push_type_checks(repository text not null, tree text not null, told text not null,
        state text not null check(state in ('none','clean','errors','left')), errors text not null, why text, held integer not null,
        ms integer not null, at integer not null, head text, pushed integer, primary key(repository,tree))`)
      p.db.exec(`create table push_type_times(repository text not null, dir text not null, lock text not null,
        prepare integer not null, own integer not null, at integer not null, primary key(repository,dir,lock))`)
    },
  },
  'refusal-codes': {
    up(p) {
      p.db.exec(refusalSchema)
    },
  },
  // The feedback and failed checks a repair was given, so a held one can tell new ones from a check that merely ran again.
  'repair-feedback': {
    up(p) {
      p.db.exec('alter table watch_repair_rounds add column given text')
    },
  },
  // Repairs that GitHub's request limit stopped, and those a person asked for.
  'repair-github-limit': {
    after: ['repair-restarts'],
    up(p) {
      p.db.exec(`alter table watch_repair_rounds add column limited_until integer;
        alter table watch_repair_rounds add column asked integer not null default 0`)
      // The last repair of a pull request stopped there when GitHub answered none of its calls after a refusal.
      const calls = `segments s join kit_activity k on k.run=s.id where s.task=watch_repair_rounds.task
        and k.tool in ('github.pull_request','github.repository','github.issue_update')`
      p.db.exec(`update watch_repair_rounds set limited_until=(select max(k.at) from ${calls} and k.outcome='limited')
        where task in (select c.task from watch_care c join tasks t on t.id=c.task where c.disposition='waiting' and t.state='completed')
          and (select max(k.at) from ${calls} and k.outcome='limited')>coalesce((select max(k.at) from ${calls} and k.outcome='ok'),0)`)
    },
  },
  'repair-restarts': {
    up(p) {
      p.db.exec(`alter table watch_repair_rounds add column missing text;
        alter table watch_repair_rounds add column ability integer;
        alter table watch_repair_rounds add column target text;
        alter table watch_repair_rounds add column restart text;
        alter table watch_repair_rounds add column started integer`)
    },
  },
  'reply-feedback': {
    up(p) {
      p.db.exec(`create table reply_feedback(
        event text primary key references events(id) on delete cascade,
        verdict text not null, at integer not null, evidence text not null
      ); create index reply_feedback_at on reply_feedback(at)`)
    },
  },
  'repository-review-bots': {
    up(p) {
      for (const { repository } of p.rows('select distinct lower(repository) repository from github_watches')) {
        if (p.rows('select 1 from repository_merge_reviewers where repository=? collate nocase', repository).length) continue
        const reviewed = (bot: string) => p.rows(`select 1 from github_watches where lower(repository)=? and json_valid(snapshot)
          and (json_extract(snapshot,'$.reviewers.'||?||'.open') is not null
            or json_extract(snapshot,'$.reviewers.'||?||'.previousReviewAt') is not null
            or json_extract(snapshot,'$.reviewers.'||?||'.pending')=1) limit 1`, repository, bot, bot, bot).length > 0
        const bots = ['Sentinel', 'Sentry'].filter(reviewed)
        if (bots.length) p.run('insert into repository_merge_reviewers values(?,?)', repository, JSON.stringify(bots))
      }
    },
  },
  'restart-interruptions': {
    up(p) {
      p.db.exec(`create table restart_interruptions(task text not null references tasks, epoch integer not null,
        at integer not null, outcome text, primary key(task,epoch))`)
    },
  },
  // One record of every stop and one of every write replace the two tables that covered only some of each.
  'retired-babysitting-app': { up: retireBabysitting },
  'review-verdicts': {
    up(p) {
      p.db.exec(`create table review_verdicts(url text not null, review integer not null, link text not null, head text not null,
        verdict text not null check(verdict in ('changes','ready','waiting')), member text not null references agents, at integer not null,
        primary key(url,review))`)
      p.db.exec(`create table watch_change_requests(watch text not null references github_watches on delete cascade, review integer not null,
        task text, primary key(watch,review))`)
    },
  },
  // Routines saved or run by hand before their text was marked. A message that is not exactly that text stays the owner's.
  'routine-deliverables': {
    up(p) {
      p.db.exec(`create table routine_missed_slots(
        routine text not null references chat_routines on delete cascade, first_slot integer not null,
        last_slot integer not null, first_due integer not null, interval_ms integer not null,
        final integer not null, primary key(routine,last_slot));
        create table routine_delivery_holds(
          routine text not null references chat_routines on delete cascade, due integer not null,
          reason text not null, slots integer not null default 1, interval_ms integer not null default 0,
          primary key(routine,due));
        create table routine_baselines(
        routine text primary key references chat_routines on delete cascade, at integer not null, report text not null);
        create table routine_delivery_reviews(
        routine text not null references chat_routines on delete cascade, slot integer not null,
        task text references chat_routine_ticks on delete cascade, revision text unique not null,
        artifact text not null, focus text not null, at integer not null, primary key(routine,slot));`)
    },
  },
  'routine-text-messages': {
    up(p) {
      p.db.exec(`update events set body=json_set(body,'$.routineText',1) where author='owner' and kind='text'
        and json_extract(body,'$.requestKey') is null and json_extract(body,'$.peopleOwner') is null
        and exists(select 1 from chat_routines r where r.request_task=events.task and json_extract(body,'$.text') like 'Routine · %'
          and substr(json_extract(body,'$.text'),-length(r.instruction)-2)=char(10,10)||r.instruction)`)
      if (!p.rows("select 1 from sqlite_master where name='routine_manual_runs'").length) return
      p.db.exec(`update events set body=json_set(body,'$.routineText',1) where rowid in (
        select min(e.rowid) from routine_manual_runs m join chat_routines r on r.id=m.routine join tasks t on t.id=m.task
          join tasks o on o.root=t.root join events e on e.task=o.id and e.thread=r.thread
          where e.author='owner' and e.kind='text' and json_extract(e.body,'$.text')=r.instruction group by m.task)`)
    },
  },
  'routine-titles': {
    up(p) {
      p.db.exec(routineTitleSchema)
    },
  },
  'routine-usefulness': {
    after: ['routine-deliverables'],
    up(p) {
      // Only the owner rates a particular report. Keep a revision on undo
      // so a delayed write from another window cannot restore the rating.
      p.db.exec(`create table routine_usefulness(
        task text primary key references chat_routine_ticks(task) on delete cascade,
        report text not null, revision text not null unique, at integer not null,
        verdict text check(verdict in ('useful','missed')), reason text);
        create index routine_usefulness_at on routine_usefulness(at) where verdict is not null`)
    },
  },
  'run-stops': {
    after: ['self-continuations'],
    up(p) {
      p.db.exec(`create table run_stops(task text not null references tasks on delete cascade, epoch integer not null,
        root text not null references roots, cause text not null, provider text, steps integer not null, at integer not null,
        position integer not null, resumed integer, primary key(task,epoch))`)
      p.db.exec('create index run_stops_root on run_stops(root,cause)')
      p.db.exec('create index run_stops_open on run_stops(at) where resumed is null')
      p.db.exec(`insert into run_stops select task,epoch,root,case kind when 'command' then 'cut-off' else kind end,null,-1,at,0,at
        from self_continuations`)
      p.db.exec('drop table self_continuations')
      p.db.exec(`create table write_attempts(invocation text primary key, root text not null, tool text not null, at integer not null,
        place text, list text, marker text, held integer, settled integer)`)
      p.db.exec('create index write_attempts_root on write_attempts(root,place)')
      p.db.exec('create index write_attempts_marker on write_attempts(marker) where marker is not null')
      p.db.exec(`insert into write_attempts(invocation,root,tool,at,held) select c.invocation,c.root,'computer.terminal',c.at,c.at
        from terminal_commands c join kit_activity k on k.id=c.invocation where k.outcome='cancelled'`)
      p.db.exec('drop table terminal_commands')
    },
  },
  'saved-merge-approvals': {
    up(p) {
      p.db.exec(savedMergeApprovalSchema)
    },
  },
  'self-continuations': {
    up(p) {
      p.db.exec(`create table self_continuations(task text not null references tasks, epoch integer not null, root text not null references roots,
        kind text not null, at integer not null, primary key(task,epoch))`)
      p.db.exec('create index self_continuations_root on self_continuations(root)')
      p.db.exec('create table terminal_commands(invocation text primary key, root text not null, digest text not null, at integer not null)')
      p.db.exec('create index terminal_commands_root on terminal_commands(root,digest)')
    },
  },
  'side-answers': {
    up(p) {
      p.db.exec(sideAnswerSchema)
    },
  },
  'side-checks': {
    after: ['side-sessions'],
    up(p) {
      p.db.exec(sideCheckSchema)
    },
  },
  'side-quest-reports': {
    after: ['side-sessions'],
    up(p) {
      p.db.exec(`alter table side_sessions add column report_task text references tasks(id);
        create unique index one_open_report_quest on side_sessions(report_task) where report_task is not null and closed is null`)
    },
  },
  'side-quest-titles': {
    after: ['side-sessions'],
    up(p) {
      p.db.exec('alter table side_sessions add column display_title text')
    },
  },
  'side-sessions': {
    up(p) {
      p.db.exec(sideSchema)
    },
  },
  // One from before shows that it ended unmet only where saved facts prove it: it waited for a merge, that pull request is
  // still open, and its own report left work for the main session.
  'side-sessions-goals': {
    after: ['side-sessions'],
    up(p) {
      p.db.exec(sideGoalSchema)
    },
  },
  'side-sessions-kinds': {
    after: ['side-sessions'],
    up(p) {
      p.db.exec(sideKindSchema)
    },
  },
  'source-birth-identity': {
    up(p) {
      p.db.exec('alter table kit_sources add column birth text')
    },
  },
  'taught-lessons': {
    up(p) {
      p.db.exec(taughtSchema)
    },
  },
  // A document whose name was in the teammate list goes out of date with a new name, not with new text.
  'teammate-list-documents': {
    after: ['memory-source-context'],
    up(p) {
      p.db.exec(memorySourceContextMigration)
    },
  },
  // The teammate list shows only the title of a shared note, so only a new title or a withdrawn note changes it.
  // 'directory-memory/' still covers handoffs, which quote the text, so there every edit counts.
  'teammate-list-notes': {
    up(p) {
      p.db.exec(`create trigger teammate_list_changed after insert on kit_versions
          when exists(select 1 from kit_versions v where v.memory=new.memory and v.version<new.version)
            and not exists(select 1 from kit_versions v where v.memory=new.memory and v.version=new.version-1
              and v.state='active' and new.state='active' and v.title=new.title)
        begin
          insert into kit_epoch(member,resource,epoch)
            select distinct member,resource,1 from kit_exposure where resource='teammate-list/'||new.memory
            on conflict(member,resource) do update set epoch=epoch+1;
        end`)
    },
  },
  'toolkit-failure-reasons': {
    up(p) {
      p.db.exec(`create table toolkit_failure_reasons(invocation text primary key references kit_activity on delete cascade,
        reason text not null)`)
    },
  },
  'watch-agent-stops': {
    up(p) {
      p.db.exec('create table watch_agent_stops(watch text primary key, generation integer not null, root text not null)')
    },
  },
  // Its own agent moving a pull request between a side quest and that quest's main chat is not a new holder, so merge
  // when ready stays on and the request behind it goes along. Any other move, a stopped quest and any change of status
  // still end it.
  'watch-merge-side-moves': {
    after: ['side-sessions'],
    up(p) {
      const ownChats = `exists(select 1 from side_sessions s where s.member=new.member and s.stage!='stopped'
        and ((s.thread=old.thread and s.parent=new.thread) or (s.parent=old.thread and s.thread=new.thread)))`
      p.db.exec(`drop trigger if exists clear_watch_merge;
        create trigger clear_watch_merge after update of member,thread,status on github_watches
        when new.status!='watching' or new.member!=old.member or (new.thread!=old.thread and not ${ownChats})
        begin delete from watch_merge where watch=new.id; end;
        create trigger move_watch_merge_request after update of member,thread,status on github_watches
        when new.status='watching' and new.member=old.member and new.thread!=old.thread and ${ownChats}
        begin update or ignore watch_merge_requests set thread=new.thread
          where watch=new.id and thread=old.thread and member=new.member; end`)
    },
  },
  'watch-passive': {
    up(p) {
      // Packs created on 24 December already have it from the numbered ladder.
      p.db.exec('create table if not exists watch_passive(watch text primary key)')
    },
  },
  'watch-repair-trials': {
    up(p) {
      p.db.exec(`create table watch_repair_evidence(
        task text primary key references watch_repair_rounds(task) on delete cascade,
        assigned integer not null, signature text not null, published text, published_at integer,
        green_at integer, confirmed_at integer);
        create index watch_repair_publication on watch_repair_evidence(published) where published is not null;
        create table watch_conflict_holds(
        task text primary key references watch_repair_rounds(task) on delete cascade, at integer not null);
        create table watch_runner_setup(
        task text references watch_repair_rounds(task) on delete cascade, head text not null,
        path text not null, at integer not null, primary key(task,head,path));
        create table watch_repair_cohorts(
        version integer not null, pr text not null, arm text not null check(arm in ('hint','control')),
        primary key(version,pr));
        create table watch_repair_stops(version integer primary key, at integer not null);
        create table watch_repair_trials(
        task text primary key references watch_repair_rounds(task) on delete cascade,
        version integer not null, at integer not null, arm text not null check(arm in ('hint','control')),
        threshold integer not null, hits integer not null, sample integer not null, paths text not null)`)
    },
  },
  'watch-required-checks': {
    up(p) {
      p.db.exec(`create table watch_required_checks(watch text not null references github_watches on delete cascade, base text not null,
        name text not null, ran integer not null, added integer not null, primary key(watch,base,name)) without rowid`)
    },
  },
  'watch-stops': {
    after: ['watch-agent-stops'],
    up(p) {
      p.db.exec(`create table watch_stops(watch text primary key references github_watches on delete cascade,
        generation integer not null, by text not null check(by in ('owner','agent','wolfpack','unknown')), root text, at integer not null)`)
      // Stopping in the app set next_at to that moment. Any other stop came before the check that was due then, or before
      // it got its turn, which is at most an hour later.
      p.db.exec(`insert into watch_stops select w.id,w.generation,case when a.root is not null then 'agent' when w.error is not null then 'wolfpack' else 'unknown' end,
        a.root,w.next_at+3600000 from github_watches w left join watch_agent_stops a on a.watch=w.id and a.generation=w.generation
        where w.status in ('stopped','paused')`)
      // The version before this one still reads and writes watch_agent_stops, so going back to it keeps working.
    },
  },
  'watch-suite-results': {
    up(p) {
      p.db.exec(`create table watch_suite_results(
        task text not null references watch_repair_rounds(task) on delete cascade, head text not null, script text not null,
        baseline integer not null, outcome text not null, at integer not null);
        create index watch_suite_results_task on watch_suite_results(task)`)
    },
  },
  'watering-followups': {
    up(p) {
      p.db.exec(`create table watering_followups(request text primary key, page text not null references watering_holes, sender text not null,
        payload text not null, task text not null references tasks on delete cascade, thread text not null, member text not null,
        operator text not null, text text not null, created integer not null, failed text)`)
      p.db.exec('create index watering_followups_task on watering_followups(task)')
    },
  },
  'watering-jobs': {
    up(p) {
      p.db.exec(`create table watering_jobs(task text primary key references tasks, page text not null references watering_holes,
        post text not null, starter text not null, instruction text not null, shared text, created integer not null)`)
      p.db.exec('create index watering_jobs_page on watering_jobs(page)')
    },
  },
  'watering-notes': {
    up(p) {
      p.db.exec(`create table watering_notes(request text primary key, page text not null references watering_holes, sender text not null,
        payload text not null, task text not null references tasks on delete cascade, thread text not null, member text not null,
        operator text not null, text text not null, epoch integer not null, state text not null default 'waiting'
        check(state in ('waiting','attached','delivered')), run text, followed integer not null default 0, created integer not null)`)
      p.db.exec('create index watering_notes_task on watering_notes(task)')
    },
  },
  'watering-queue': {
    up(p) {
      p.db.exec(`create table watering_queue(page text not null references watering_holes, request text not null, sponsor text not null,
        tries integer not null default 0, next_at integer not null default 0, failed integer, error text, primary key(page,request))`)
    },
  },
  'work-watch-wakes': {
    up(p) {
      p.db.exec(`create table work_watch_wakes(routine text primary key references work_watches(routine) on delete cascade,
        asked text not null, conditions text not null, woken text not null default '[]', progress text not null default '',
        quiet integer not null default 0, failed integer not null default 0, retry_at integer)`)
    },
  },
  'workflow-run-approvals': {
    up(p) {
      p.db.exec(`create table workflow_run_approvals(card text primary key references cards on delete cascade, root text not null,
        repository text not null, workflow integer not null, path text not null, branch text not null, head text not null,
        inputs text not null, state text not null check(state in ('asked','starting','started','rejected')), run integer, created integer not null)`)
    },
  },
  // Workshop results used to replace an assignment's input, which hid the owner's request from every later approval check.
  'workshop-handoff-inputs': {
    up(p) {
      const first = `select json_extract(e.body,'$.text') from events e where e.task=tasks.id and e.thread=tasks.thread and e.author='owner'
        and e.kind='text' and json_extract(e.body,'$.request') is null order by e.rowid limit 1`
      p.db.exec(`update tasks set input=(${first}) where parent is null and (${first}) is not null
        and input like 'Workshop handled your question for the owner. Continue with this: %'`)
    },
  },
}

export function migrationOrder(list: Record<string, Migration>): string[] {
  const ordered: string[] = [], state = new Map<string, 'visiting' | 'done'>()
  const visit = (name: string, from?: string) => {
    if (!Object.hasOwn(list, name)) throw Error(`Migration ${from} runs after ${name}, which does not exist`)
    if (state.get(name) === 'done') return
    if (state.get(name) === 'visiting') throw Error(`Migration ${name} depends on itself`)
    state.set(name, 'visiting')
    for (const dependency of [...(list[name].after ?? [])].sort()) visit(dependency, name)
    state.set(name, 'done')
    ordered.push(name)
  }
  for (const name of Object.keys(list).sort()) visit(name)
  return ordered
}

export function applyMigrations(p: Pack, list: Record<string, Migration> = migrations): string[] {
  const names = migrationOrder(list)
  if (!names.length) return []
  p.db.exec('create table if not exists schema_migrations(name text primary key, applied integer not null)')
  const applied = new Set(p.rows('select name from schema_migrations').map((row) => row.name))
  const ran: string[] = []
  for (const name of names) {
    if (applied.has(name)) continue
    p.tx(() => {
      if (p.rows('select 1 from schema_migrations where name=?', name).length) return
      list[name].up(p)
      p.run('insert into schema_migrations(name,applied) values(?,?)', name, Date.now())
      ran.push(name)
    })
  }
  return ran
}
