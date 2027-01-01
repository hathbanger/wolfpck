import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Pack } from '../store.ts'
import { scrub } from '../credential-redaction.ts'
import { readOwnerReportPage } from '../owner-report-page.ts'
import { pageLinks } from '../pages.ts'
import { deliveryFocus, type DeliveryFocus } from '../routine-review.ts'
import { historicalRoutineAvailable } from './routine-history.ts'
import { routineOutcome } from './routine-outcome.ts'
import {
  reasonsFor,
  usefulnessReasons,
  type Reason,
  type RatingHistory,
  type Usefulness,
} from '../routine-usefulness.ts'
import { personalReply } from '../reply-samples.ts'

const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const terminal = new Set(['completed', 'failed', 'cancelled', 'blocked', 'interrupted'])
const pageSize = 10
const reference = z.object({ source: z.uuid(), routine: z.uuid() })
const history = reference.extend({ before: z.int().positive().optional() })
const rating = reference.extend({
  task: z.uuid().nullable(),
  artifact: z.string().length(64),
  expected: z.uuid().nullable(),
  focus: z.enum(Object.keys(deliveryFocus) as DeliveryFocus[]).nullable(),
})
const reportRating = z
  .strictObject({
    task: z.uuid(),
    report: z.string().length(64),
    expected: z.uuid().nullable(),
    verdict: z.enum(['useful', 'missed']).nullable(),
    reason: z.enum(Object.keys(usefulnessReasons) as Reason[]).nullable(),
  })
  .refine(
    ({ verdict, reason }) => !reason || (verdict && reasonsFor[verdict].some((option) => option === reason)),
    'Choose a reason for this rating.',
  )
const startingReport = reference.extend({
  member: z.uuid(),
  instructionHash: z.string().length(64),
  at: z.int().positive(),
  report: z.string().trim().min(1).max(2400),
})

function sourcePacks(packs: Pack[], id: string) {
  const p = packs.find((s) => s.id === id)
  if (!p) throw Error('This Pack is no longer available.')
  return p
}

// A schedule is the scope. A scheduled task is the durable occurrence. Do not infer
// identity from the wolf's name, latest chat activity or mutable live-message card.
function deliveries(
  p: Pack,
  now: number,
  options: {
    routine?: string
    before?: number
    ended?: boolean
    detail?: boolean
    packs?: Pack[]
    task?: string
    ratedSince?: number
  } = {},
) {
  const { routine, before, ended, detail, task, ratedSince } = options
  const comparing = p.rows("select 1 from sqlite_master where type='table' and name='model_evaluation_records'").length
  const rows = p.rows(
    `select r.id,r.member,r.thread,r.instruction,n.title,den.den,a.name wolf,pack.name pack,
      r.next_at due,coalesce(c.every_minutes,r.every_minutes) minutes,
      (pack.paused or c.paused_next is not null) paused,
      (r.stopped or (r.next_at is null and c.paused_next is null)) ended,
      x.slot,x.task,t.state,coalesce(d.scheduled_at,t.started) scheduled,
      (select max(slot) from chat_routine_ticks where routine=r.id) latest,
      case when slack.routine is null and c.revision is null then
        x.slot-1-coalesce((select max(slot) from chat_routine_ticks where routine=r.id and slot<x.slot),0) end skipped,
      (select max(due) from routine_delivery_holds where routine=r.id) last_hold,
      gap.first_slot,gap.last_slot,gap.first_due,gap.interval_ms,
      tail.first_slot tail_start,tail.last_slot tail_end,tail.first_due tail_due,tail.interval_ms tail_interval,
      b.changed,b.codex,reply.id event,reply.body,
      page.token,page.title page_title,page.body page_body,
      u.report rated_report,u.revision rating_revision,u.verdict,u.reason rating_reason,u.at rated_at,
      v.revision,v.focus,v.artifact reviewed,
      base.at baselineAt,base.report,
      (select json_extract(s.manifest,'$.routineReview') from segments s where s.task=t.id and
        json_extract(s.manifest,'$.routineReview') is not null order by s.rowid desc limit 1) applied,
      (select count(*) from segments s join kit_activity k on k.run=s.id where s.task=t.id and k.member=r.member and k.outcome='ok') tools,
      exists(select 1 from events o where o.task=r.request_task and o.author='owner' and json_extract(o.body,'$.modelEvaluationRoutine')=1) comparison,
      ${comparing ? "exists(select 1 from model_evaluation_records m where m.task=t.id and m.evaluator=r.member and m.provenance='gauge_recorded')" : '0'} recorded,
      exists(select 1 from routine_leadership_reports l where l.routine=r.id and l.enabled=1 and x.slot>=l.first_slot) leadership,
      slack.routine slack,delivery.state slack_state,delivery.ts slack_ts,slack_page.token slack_token,slack_page.title slack_title,
      (t.id is not null and expired_task(t.id)) expired,
      (t.id is not null and (
        exists(select 1 from events e join hidden_messages h on h.event=e.id where e.task=t.id)
        or exists(select 1 from pages g where g.task=t.id and g.member=r.member and g.revoked is not null)
        or (context_expired(reply.body->>'segment') and not exists(
          select 1 from segments s where s.id=reply.body->>'segment' and s.task=t.id and s.thread=r.thread)))) restricted
    from chat_routines r cross join pack
      join active_threads th on th.id=r.thread and th.owner=r.member and th.peer is null
      join active_agents a on a.id=r.member
      left join routine_titles n on n.routine=r.id
      left join den_routines den on den.routine=r.id
      left join chat_routine_controls c on c.routine=r.id
      left join chat_routine_ticks x on x.routine=r.id ${detail || task || ratedSince !== undefined ? '' : 'and x.slot=(select max(slot) from chat_routine_ticks where routine=r.id)'}
      left join chat_routine_tick_schedule d on d.task=x.task
      left join tasks t on t.id=x.task and t.thread=r.thread and t.owner=r.member
      left join routine_missed_slots gap on gap.routine=r.id and gap.last_slot=x.slot-1 and gap.final=0
      left join routine_missed_slots tail on tail.routine=r.id and tail.final=1 and (x.slot=tail.first_slot-1 or x.slot is null)
      left join work_brief_runs b on b.task=t.id
      left join routine_usefulness u on u.task=x.task
      left join routine_delivery_reviews v on v.routine=r.id and v.slot=coalesce(x.slot,0)
      left join routine_baselines base on base.routine=r.id
      left join events reply on reply.id=(select e.id from events e ${personalReply}
        and e.task=t.id and e.author=r.member and e.thread=r.thread
        and not coalesce(json_extract(e.body,'$.draft'),0) and not coalesce(json_extract(e.body,'$.heldReceipt'),0)
        order by e.at desc,e.rowid desc limit 1)
      left join pages page on page.task=t.id and page.member=r.member and page.revoked is null
        and page.token=coalesce(
          (select sent.token from routine_leadership_deliveries sent where sent.task=t.id limit 1),
          (select sent.page from slack_report_deliveries sent where sent.tick=t.id),
          (select g.token from pages g where g.task=t.id and g.member=r.member and g.revoked is null order by g.published desc,g.rowid desc limit 1))
      left join slack_report_routines slack on slack.routine=r.id
      left join slack_report_deliveries delivery on delivery.tick=t.id and slack.routine is not null
      left join pages slack_page on slack_page.token=delivery.page and slack_page.task=t.id and slack_page.member=r.member and slack_page.revoked is null
    where (r.occurrences is null or r.occurrences>1)
      and not exists(select 1 from work_watches w where w.routine=r.id)
      ${routine ? 'and r.id=?' : 'and (r.stopped or (r.next_at is null and c.paused_next is null))=?'}
      ${before ? 'and x.slot<?' : ''}
      ${task ? 'and x.task=?' : ''}
      ${ratedSince !== undefined ? 'and u.verdict is not null and u.at between ? and ?' : ''}
      ${detail ? 'order by x.slot desc limit ' + (pageSize + 1) : ''}`,
    routine ?? Number(!!ended),
    ...(before ? [before] : []),
    ...(task ? [task] : []),
    ...(ratedSince !== undefined ? [ratedSince, now] : []),
  )
  return rows.map((r) => {
    const title =
      r.title ||
      (r.den ? r.instruction.slice(r.instruction.indexOf('\n') + 1) : r.instruction).split(/\r?\n|(?<=[.!?])\s/)[0]
    const complete = r.state === 'completed'
    const historical = !!r.expired && complete && !r.restricted && historicalRoutineAvailable(p, r.task)
    const expired = !!r.restricted || (!!r.task && !r.state) || (!!r.expired && !historical)
    const body = !expired && r.body ? JSON.parse(r.body) : undefined
    const ownerPage =
      typeof body?.ownerPage === 'string' ? readOwnerReportPage(p, body.ownerPage, { thread: r.thread }) : undefined
    const restricted = expired || (body?.ownerPage != null && (!ownerPage || ownerPage.task !== r.task))
    const page = !restricted && r.token ? { title: scrub(r.page_title), url: pageLinks(r.token).url } : null
    const slackPage =
      !restricted && r.slack_state === 'confirmed' && r.slack_ts && r.slack_token && r.slack_token !== r.token
        ? { title: scrub(r.slack_title), url: pageLinks(r.slack_token).url }
        : null
    const reply = restricted ? undefined : (ownerPage?.result ?? body?.text)
    const brief = !restricted && r.codex ? String(r.codex) : ''
    const content = scrub([brief, reply].filter(Boolean).join('\n\n'))
    const overdue = !r.ended && !r.paused && r.due != null && r.due < now - 60_000 && r.latest === r.slot
    function resultKind() {
      if (restricted) return 'Restricted'
      if (!r.task && r.tail_start) return 'Missing'
      if (!r.task) return r.ended ? 'Ended' : r.paused ? 'Paused' : overdue ? 'Overdue' : 'Upcoming'
      if (!terminal.has(r.state)) return 'In progress'
      if (!complete) return 'Stopped early'
      if (r.comparison && !r.recorded) return 'No evaluation'
      if (r.slack && (r.slack_state !== 'confirmed' || !r.slack_ts || !r.slack_token)) return 'Unconfirmed'
      if (page) return 'Page'
      if (brief && r.changed) return 'Brief'
      if (reply) return 'Reply'
      if (brief) return 'Quiet brief'
      return 'Missing'
    }
    const kind = resultKind()
    const fromBaseline = (!r.task || restricted) && !!r.report
    const legacyArtifact = fromBaseline
      ? digest([r.id, r.task, r.baselineAt, r.report])
      : digest([
          r.task,
          r.state,
          r.event,
          reply,
          body?.ownerPage,
          brief,
          page,
          r.recorded,
          r.slack_state,
          ...(slackPage ? [slackPage] : []),
        ])
    // Only the report itself identifies an owner rating. Delivery receipts
    // and supporting evidence can continue to arrive after it was read.
    let usefulness: Usefulness | null = null
    if (complete && !restricted && (content.trim() || page)) {
      const report = digest([
        p.id,
        r.id,
        r.member,
        r.task,
        r.event,
        reply,
        body?.ownerPage,
        brief,
        r.token,
        r.page_body,
      ])
      const match = r.rated_report === report
      usefulness = {
        report,
        revision: match ? r.rating_revision : null,
        verdict: match ? r.verdict : null,
        reason: match ? r.rating_reason : null,
        at: match && r.verdict ? r.rated_at : null,
      }
    }
    // New preferences use the same report identity as ratings so a late
    // confirmation cannot erase an instruction that reached the next run.
    // Still recognize earlier preferences on their original fingerprint.
    const artifact = usefulness?.report ?? legacyArtifact
    const applied = r.applied ? JSON.parse(r.applied) : null
    const leading = r.first_slot == null ? Number(r.skipped ?? 0) : r.last_slot - r.first_slot + 1
    const trailing = r.tail_start == null ? 0 : r.tail_end - r.tail_start + 1
    const ranges = detail
      ? [
          ...(leading
            ? [
                {
                  first: r.slot - leading,
                  count: leading,
                  interval: r.interval_ms ?? r.minutes * 60_000,
                  due: r.first_due ?? r.scheduled - leading * r.minutes * 60_000,
                },
              ]
            : []),
          ...(trailing ? [{ first: r.tail_start, count: trailing, interval: r.tail_interval, due: r.tail_due }] : []),
        ]
      : []
    const latestHold = r.last_hold != null && (r.scheduled == null || r.last_hold > r.scheduled) && r.latest === r.slot
    const holds =
      detail && r.last_hold != null && r.latest === r.slot
        ? (p.rows(
            'select due,reason,slots,interval_ms interval from routine_delivery_holds where routine=? order by due desc',
            r.id,
          ) as {
            due: number
            reason: string
            slots: number
            interval: number
          }[])
        : []
    const current = !!r.task && r.latest === r.slot
    const reviewable =
      !r.ended &&
      (current || !r.task) &&
      (!r.task || terminal.has(r.state)) &&
      (fromBaseline || (!!r.task && !restricted))
    const baseline = r.report
      ? { at: Number(r.baselineAt), report: detail ? String(r.report) : String(r.report).slice(0, 200) }
      : null
    return {
      source: p.id,
      pack: String(r.pack),
      wolf: String(r.wolf),
      member: String(r.member),
      routine: String(r.id),
      title: scrub(title || 'Recurring report').slice(0, 140),
      instructionHash: digest(r.instruction),
      slot: r.slot as number | null,
      task: r.task as string | null,
      scheduled: r.scheduled as number | null,
      due: r.paused || r.ended ? null : Number(r.due),
      paused: !!r.paused,
      ended: !!r.ended,
      fromBaseline,
      historical: historical && !restricted,
      outcome: routineOutcome(p, options.packs ?? [p], {
        task: r.task,
        member: r.member,
        kind,
        page: page ? r.token : null,
        comparison: !!r.comparison,
        slack: !!r.slack,
        leadership: !!r.leadership,
      }),
      overdue,
      skipped: leading + trailing,
      ranges,
      holds,
      latestHold,
      minutes: Number(r.minutes),
      tools: Number(r.tools),
      kind,
      baseline,
      artifact,
      reviewable,
      usefulness,
      content: detail ? content : content.slice(0, 240),
      page: detail ? page : null,
      slackPage: detail ? slackPage : null,
      review:
        r.revision && (r.reviewed === artifact || r.reviewed === legacyArtifact)
          ? { revision: String(r.revision), focus: r.focus as DeliveryFocus }
          : null,
      applied:
        applied && Object.hasOwn(deliveryFocus, applied.focus)
          ? { slot: Number(applied.slot), focus: applied.focus as DeliveryFocus, revision: String(applied.revision) }
          : null,
    }
  })
}
export function previousDeliveryReview(p: Pack, routine: string, slot: number) {
  const prior = p.rows(
    `select v.revision,v.focus,v.task,v.slot,v.artifact from routine_delivery_reviews v
    where v.routine=? and v.slot=coalesce((select max(slot) from chat_routine_ticks where routine=? and slot<?),0)`,
    routine,
    routine,
    slot,
  )[0]
  if (!prior || !Object.hasOwn(deliveryFocus, prior.focus)) return
  // Recheck the same source just before including feedback. A withdrawn or
  // replaced result must not influence the next task, even after a restart.
  if (prior.slot === 0) {
    const baseline = p.rows('select at,report from routine_baselines where routine=?', routine)[0]
    if (!baseline || prior.artifact !== digest([routine, null, baseline.at, baseline.report])) return
  } else {
    const previous = deliveries(p, Date.now(), { routine, before: slot, detail: true })[0]
    if (previous?.review?.revision !== prior.revision || previous.task !== prior.task) return
  }
  return {
    revision: String(prior.revision),
    focus: prior.focus as DeliveryFocus,
    task: prior.task as string | null,
    slot: Number(prior.slot),
  }
}

export type Deliverable = ReturnType<typeof deliveries>[number]

// Re-read the same visible results used by the reader. A replaced, hidden
// or revoked report must also disappear from the owner's counts.
function recentRatings(p: Pack, now: number, ended: boolean): RatingHistory[] {
  const ratedSince = now - 30 * 86_400_000
  if (
    !p.rows(
      'select 1 from routine_usefulness where verdict is not null and at between ? and ? limit 1',
      ratedSince,
      now,
    ).length
  )
    return []
  const rated = deliveries(p, now, { ended, ratedSince })
  // The receiving segment is the record of what actually ran. A legacy
  // preference's receipt-dependent fingerprint can change afterwards.
  // Match its exact revision and task, then require both report identities
  // and their ratings to be current. This never changes prompt eligibility.
  const byTask = new Map(rated.map((row) => [row.task, row]))
  const preferences = new Map(
    p
      .rows(
        `select v.revision,v.focus,v.task,v.routine,v.slot from routine_delivery_reviews v
     join routine_usefulness u on u.task=v.task where u.verdict is not null and u.at between ? and ?`,
        ratedSince,
        now,
      )
      .map((v) => [v.revision, v]),
  )
  return rated.flatMap((row) => {
    const grade = row.usefulness
    if (!grade?.verdict || !grade.at || !row.slot) return []
    const preference = row.applied && preferences.get(row.applied.revision)
    const before = preference && byTask.get(preference.task)
    const prior =
      before &&
      row.applied &&
      before.routine === row.routine &&
      before.slot === row.applied.slot &&
      preference.routine === row.routine &&
      preference.slot === before.slot &&
      preference.focus === row.applied.focus &&
      before.slot < row.slot &&
      before.usefulness?.verdict &&
      before.usefulness.at != null &&
      row.scheduled != null &&
      before.usefulness.at <= row.scheduled
        ? { verdict: before.usefulness.verdict, slot: before.slot, focus: row.applied.focus }
        : null
    return [
      {
        source: p.id,
        routine: row.routine,
        slot: row.slot,
        at: grade.at,
        verdict: grade.verdict,
        reason: grade.reason,
        prior,
      },
    ]
  })
}

export function workshopDeliverables(packs: Pack[], args: Record<string, unknown>, now = Date.now()) {
  if (args.routine !== undefined) {
    const req = history.parse(args)
    const items = deliveries(sourcePacks(packs, req.source), now, { ...req, detail: true, packs })
    if (!items.length && !req.before) throw Error('This routine is no longer available.')
    return { items: items.slice(0, pageSize), more: items.length > pageSize }
  }
  const items = packs.flatMap((p) => deliveries(p, now, { ended: args.ended === true, packs }))
  items.sort(
    (a, b) =>
      (b.scheduled ?? 0) - (a.scheduled ?? 0) ||
      (a.due ?? Infinity) - (b.due ?? Infinity) ||
      a.routine.localeCompare(b.routine),
  )
  return { items, more: false, ratings: packs.flatMap((p) => recentRatings(p, now, args.ended === true)) }
}

export function reviewDelivery(p: Pack, args: Record<string, unknown>) {
  return p.tx(() => {
    const { source, routine } = reference.parse(args)
    if (source !== p.id) throw Error('Choose the source Pack.')
    const now = Date.now()
    if (args.usefulness !== undefined) {
      const request = reportRating.parse(args.usefulness)
      const current = deliveries(p, now, { routine, task: request.task })[0]?.usefulness
      if (!current || current.report !== request.report)
        throw Error('This report changed or is no longer available. Refresh to check it.')
      if (current.verdict === request.verdict && current.reason === request.reason) return current
      if (current.revision !== request.expected)
        throw Error('The rating changed on another device. Refresh before rating again.')
      const revision = randomUUID()
      const at = current.verdict === request.verdict && current.at ? current.at : now
      p.run(
        `insert into routine_usefulness(task,report,revision,verdict,reason,at) values(?,?,?,?,?,?)
        on conflict(task) do update set report=excluded.report,revision=excluded.revision,verdict=excluded.verdict,reason=excluded.reason,at=excluded.at`,
        request.task,
        current.report,
        revision,
        request.verdict,
        request.reason,
        at,
      )
      return {
        report: current.report,
        revision,
        verdict: request.verdict,
        reason: request.reason,
        at: request.verdict ? at : null,
      }
    }
    const item = deliveries(p, now, { routine })[0]
    if (!item || item.ended) throw Error('This routine is no longer active.')
    if (args.baseline === true) {
      // A starting measurement is separate from the wolf's work and is never model context.
      const ref = startingReport.parse(args)
      if (
        ref.member !== item.member ||
        ref.instructionHash !== item.instructionHash ||
        ref.at > now ||
        scrub(ref.report) !== ref.report
      )
        throw Error('Check the report, date and routine before saving a baseline.')
      p.run('insert or ignore into routine_baselines(routine,at,report) values(?,?,?)', routine, ref.at, ref.report)
      const saved = p.one('select at,report from routine_baselines where routine=?', routine)
      if (saved.at !== ref.at || saved.report !== ref.report) throw Error('A different baseline already exists.')
      return { at: ref.at }
    }
    const req = rating.parse(args)
    if (!item.reviewable || item.task !== req.task || item.artifact !== req.artifact)
      throw Error('This run has changed. Refresh and review the latest result.')
    if ((item.review?.focus ?? null) === req.focus) return item.review
    const slot = item.slot ?? 0
    if ((item.review?.revision ?? null) !== req.expected)
      throw Error('Feedback changed on another device. Refresh to see it.')
    if (req.focus === null) {
      p.run('delete from routine_delivery_reviews where routine=? and slot=?', routine, slot)
      return null
    }
    const revision = randomUUID()
    p.run(
      `insert into routine_delivery_reviews(routine,slot,task,revision,artifact,focus,at) values(?,?,?,?,?,?,?)
      on conflict(routine,slot) do update set revision=excluded.revision,artifact=excluded.artifact,focus=excluded.focus,at=excluded.at`,
      routine,
      slot,
      req.task,
      revision,
      item.artifact,
      req.focus,
      now,
    )
    return { revision, focus: req.focus }
  })
}
