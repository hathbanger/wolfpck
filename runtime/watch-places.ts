// Scheduled checks of watched pull requests run beside an agent's own work. They read GitHub and use no model.

/**
 * How many one agent runs at once. With one at a time, an agent with 96 watches finished about 75 checks an hour while up
 * to 100 came due, so a short stop, such as an update, left it nearly an hour behind for the rest of the day. The hourly
 * GitHub budget is spent when a check is queued, so running more of them together doesn't read more.
 *
 * The first is a job like any other. The further ones start only in free places and are counted apart from the other jobs,
 * as builds are, so no job, repair or side quest ever finds its place taken by one.
 */
export const checksPerAgent = 3

/** How many of those further checks run at once on this machine, over all Packs. They share its few GitHub reads. */
export const extraCheckPlaces = 2

/**
 * SQL, for the claim query: agents with a job of their own that only waits for their running checks to end. They get no
 * further check beside a running one, and the job starts before the checks still queued.
 */
export const agentsHeldByChecks = `select distinct pending.owner from tasks pending
  join roots root on root.id=pending.root and root.cancelled=0
  where pending.state='queued' and pending.thread in (select id from active_threads)
  and pending.id not in (select id from paused_branch) and pending.id not in (select id from active_ids)
  and not exists(select 1 from switches s where s.thread=pending.thread)
  and not exists(select 1 from side_sessions s where s.thread=pending.thread)
  and not exists(select 1 from github_watch_checks x where x.task=pending.id)
  and not exists(select 1 from watch_care_jobs j where j.task=pending.id)
  and not exists(select 1 from issue_build_tasks i where i.task=pending.id)
  and not exists(select 1 from issue_batch_reviews r where r.task=pending.id)
  and not exists(select 1 from issue_build_chat question join tasks build on build.id=question.build
    where question.task=pending.id and build.state in ('queued','running'))
  and pending.id not in (select task from build_consultations)
  and not exists(select 1 from busy b where (b.owner=pending.owner
      or (b.thread=pending.thread and pending.thread not in (select id from councils)))
    and b.poll is null and b.care is null and b.side is null and b.build is null and b.consultation_issue is null)`
