import { initializeCursor, pumpFeed, startStream, stopStream } from './operational-feed.ts'
import { scanRoutineHandoffs } from './routine-handoffs.ts'
import { scanBabysitting, queueBabysittingIncident } from './babysitting.ts'
import { reconcileBabysittingReleases } from './miniapps.ts'
import type { Pack } from '../store.ts'
import { previewReview, submitReview } from './reviews.ts'
import { releaseSkill, skillCatalog, log } from './skills.ts'
import { workshopIdentity, workshopOf } from './workspace.ts'
import { dispatchSkillCanaries } from './skill-canary.ts'
import { tendGarden } from './skill-garden.ts'
import { relayWorkshopEvaluationResults } from './evaluation-results.ts'
import { sweepStaleWorkshopQueues } from './janitor.ts'

export function setAutonomy(w: Pack, source: Pack, enabled: boolean) {
  if (workshopOf(source) !== w) throw Error('Choose a Pack in this Workshop.')
  const subscribed =
    w.rows('select 1 from dexter_sources where pack=?', source.id).length > 0
  if (subscribed === enabled) return
  if (enabled) {
    // Keep a local, durable completion receipt so crashes between the two databases can be retried.
    source.tx(() =>
      source.db.exec(`
      create table if not exists dexter_completions(task text primary key references tasks);
      delete from dexter_completions;
      create trigger if not exists dexter_queue_completion after update of state on tasks
      when new.state='completed' and old.state!='completed' and new.parent is null
        and exists(select 1 from events where task=new.id and author='owner' and kind='text')
      begin insert or ignore into dexter_completions values(new.id); end;
    `),
    )
    startStream(source)
    w.tx(() => {
      const seed = w.one(
        "select * from skill_heads where scope='global' and owner='' and name='review-execution'",
      )
      if (seed.status === 'draft')
        releaseSkill(w, seed, seed.generation, 'active')
      w.run('insert into dexter_sources(pack) values(?)', source.id)
      initializeCursor(w,source)
      log(
        w,
        'autonomy-enabled',
        source.id,
        source.one('select name from pack').name,
      )
    })
  } else {
    w.tx(() => {
      for (const job of w.rows("select t.root from dexter_investigations i join tasks t on i.task=t.id where i.pack=? and t.state not in ('completed','cancelled')",source.id)) w.cancel(job.root)
      w.run('delete from dexter_sources where pack=?', source.id)
      const pending = w.rows(
        `select r.id,r.task from improvement_reviews r join dexter_jobs j on j.task=r.task
        where r.pack=? and r.status='submitted' and json_type(r.snapshot,'$.incident') is null`,
        source.id,
      )
      for (const r of pending) {
        w.run("update tasks set state='cancelled' where id=?", r.task)
        w.run(
          "update improvement_reviews set status='cancelled' where id=?",
          r.id,
        )
      }
      for (const job of w.rows(`select t.root from dexter_handoff_incidents i join tasks t on t.id=i.engineering_task
        where i.pack=? and t.state not in ('completed','cancelled')`, source.id)) w.cancel(job.root)
      log(
        w,
        'autonomy-paused',
        source.id,
        source.one('select name from pack').name,
      )
    })
    source.tx(() => {
      stopStream(source)
      source.db.exec(
        'drop trigger if exists dexter_queue_completion; delete from dexter_completions;',
      )
    })
  }
}

// Called by the existing service scheduler. Only opted-in Packs feed the queue.
export function dispatchAutonomy(w: Pack, packs: Set<Pack>, now = Date.now()) {
  if (w.one('select paused from pack').paused) return
  scanBabysitting(w, packs, now)
  reconcileBabysittingReleases(w)
  sweepStaleWorkshopQueues(w, packs, now)
  const sources = w.rows('select pack from dexter_sources order by rowid')
  let changed = false
  for (const { pack } of sources) {
    const source = [...packs].find((p) => p.id === pack)
    if (
      source &&
      !source.one('select paused from pack').paused &&
      pumpFeed(w, source)
    )
      changed = true
  }
  scanRoutineHandoffs(w, packs, sources, now, changed)
  const reviewable=[...packs].filter(p=>!p.one('select paused from pack').paused).map(p=>p.id)
  relayWorkshopEvaluationResults(w,reviewable)
  dispatchSkillCanaries(w,reviewable,now)
  try { tendGarden(w,now) } catch {}
  if (
    w.rows(
      `select 1 from dexter_jobs j join tasks t on t.id=j.task where t.state in ('running','queued') limit 1`,
    ).length
  )
    return
  const incident = w
    .rows(
      'select i.* from dexter_watch_incidents i join dexter_babysitting_sources s on s.pack=i.pack where review is null order by detected,i.rowid',
    )
    .find((i) =>
      [...packs].some(
        (p) => p.id === i.pack && !p.one('select paused from pack').paused,
      ),
    )
  if (incident) {
    const seed = w.one(
      "select * from skill_heads where scope='global' and owner='' and name='review-execution'",
    )
    if (seed.status === 'draft')
      w.tx(() => releaseSkill(w, seed, seed.generation, 'active'))
  }
  const { dexter } = workshopIdentity(w)!
  if (
    !skillCatalog(w, dexter, [dexter]).some(
      (k) => k.name === 'review-execution',
    )
  )
    return
  // A retained grant is history, not evidence that the same Pack is online.
  const available = [...packs].filter(p => !p.one('select paused from pack').paused).map(p => p.id)
  const retry = w.rows(
    // Interrupted and blocked tasks are sparse compared with historical Dexter jobs.
    `select j.task from tasks t cross join dexter_jobs j on j.task=t.id
    cross join improvement_reviews r on r.task=j.task cross join dexter_review_access s on s.task=r.task
    join roots root on root.id=t.root
    where r.status='submitted' and t.state in ('interrupted','blocked') and root.cancelled=0
    and s.pack in (select value from json_each(?))
    and not exists(select 1 from operations op where op.task=j.task and op.state='unknown')
    and j.retries<2 and j.retry_after<=? order by j.retry_after,j.task limit 1`,
    JSON.stringify(available), now,
  )[0]
  if (retry) {
    w.tx(() => {
      w.retry(retry.task)
      w.run(
        'update dexter_jobs set retries=retries+1,retry_after=? where task=?',
        now + 300_000,
        retry.task,
      )
    })
    return
  }
  // Take the oldest eligible completion across Packs so one busy team cannot starve the others.
  let next: { source: Pack; task: string; at: number } | undefined
  for (const s of sources) {
    const p = [...packs].find((candidate) => candidate.id === s.pack)
    if (!p || p.one('select paused from pack').paused) continue
    const row =
      p.rows(`select q.task, (select max(at) from events where task=q.task) at
      from dexter_completions q order by q.rowid limit 1`)[0]
    if (row && (!next || row.at < next.at))
      next = { source: p, task: row.task, at: row.at }
  }
  if (incident && (!next || incident.detected <= next.at)) {
    const source = [...packs].find((p) => p.id === incident.pack)
    if (source && !source.one('select paused from pack').paused) {
      queueBabysittingIncident(w, source, incident)
      return
    }
  }
  if (!next) return
  const { source, task } = next
  const eligible = source.rows(
    `select t.owner from tasks t join active_threads h on h.id=t.thread
    where t.id=? and t.state='completed' and t.parent is null and h.peer is null
    and not exists(select 1 from groups where id=h.id)
    and not exists(select 1 from chat_routine_ticks where task=t.id)
    and not exists(select 1 from routine_runs where task=t.id)
    and not exists(select 1 from github_watch_checks where task=t.id)
    and not exists(select 1 from watch_care_jobs where task=t.id)
    and exists(select 1 from events e where e.task=t.id and e.author='owner' and e.kind='text'
      and not exists(select 1 from hidden_messages x where x.event=e.id))
    and exists(select 1 from events e where e.task=t.id and e.author=t.owner and e.kind='text'
      and not exists(select 1 from hidden_messages x where x.event=e.id))`,
    task,
  )[0]
  if (
    eligible &&
    !(source === w && eligible.owner === dexter) &&
    !w.rows(
      'select 1 from improvement_reviews where pack=? and source=?',
      source.id,
      task,
    ).length
  ) {
    const preview = previewReview(source, task)
    submitReview(source, task, preview.digest, preview)
  }
  source.run('delete from dexter_completions where task=?', task)
}
