import { wolfActivity } from './wolf-activity.ts'
import { basename } from 'node:path'
import { z } from 'zod'
import { captureAgentWorkspace } from '../agent-instructions.ts'
import { storedWorkspace } from '../pack-config.ts'
import { visibleReply } from '../reply-samples.ts'
import { digest, type Pack } from '../store.ts'
import { patchAgentProfile, readAgentProfile } from '../teammate-profile.ts'
import { scrub } from '../credential-redaction.ts'

const week = 7 * 86400000
const minimum = 5
export type BlueprintProfile = ReturnType<typeof readAgentProfile>['profile']
export type Indicators = { completed: number; stopped: number; rated: number; positive: number }
export function compareSignals(a: Indicators, b: Indicators): 'early' | 'down' | 'up' | 'mixed' | 'flat' {
  const directions: number[] = []
  function compare(x: number, m: number, y: number, n: number) {
    if (Math.min(m, n) >= minimum) directions.push(Math.sign(y * m - x * n))
  }
  compare(a.completed, a.completed + a.stopped, b.completed, b.completed + b.stopped)
  compare(a.positive, a.rated, b.positive, b.rated)
  if (!directions.length) return 'early'
  if (directions.includes(-1)) return directions.includes(1) ? 'mixed' : 'down'
  return directions.includes(1) ? 'up' : 'flat'
}

// Count each settled job once. Exclude work with recorded events on both
// sides of a revision. Replies without owner feedback have no implied rating.
function evidence(p: Pack, member: string, from: number, until: number): Indicators {
  const jobs = p.one(
    `select count(*) filter(where state='completed') completed,
   count(*) filter(where state!='completed') stopped from (
     select t.state from tasks t join events e on e.task=t.id
     where t.owner=? and t.state in ('completed','blocked','failed','interrupted')
     group by t.id having min(e.at)>=? and max(e.at)<?)`,
    member,
    from,
    until,
  )
  const feedback = p.one(
    `select count(*) rated,count(*) filter(where f.verdict='nailed') positive
   from reply_feedback f join events e on e.id=f.event ${visibleReply}
   and e.author=? and e.at>=? and e.at<?`,
    member,
    from,
    until,
  )
  return { completed: jobs.completed, stopped: jobs.stopped, rated: feedback.rated, positive: feedback.positive }
}

function sources(p: Pack, member: string) {
  try {
    const w = captureAgentWorkspace(p, member)
    const settings = storedWorkspace(p)
    return {
      mode: settings.instructionMode,
      files: w.files.map((f) => ({ name: basename(f.file), bytes: Buffer.byteLength(f.text) })),
      bytes: Buffer.byteLength(settings.instructionText) + w.files.reduce((n, f) => n + Buffer.byteLength(f.text), 0),
      engineer: !!w.manifest.workshopEngineerBrief,
      version: digest(w.system),
    }
  } catch {
    return null
  }
}

// Keep owner-only history in the same Pack and under the same query exclusions
// as therapy. No private notebook, linked file text, prompt or binding is copied.
type Entry = {
  id: number
  at: number
  reason: string
  before: BlueprintProfile
  profile: BlueprintProfile
  version: string
  prior: Indicators
  review?: BlueprintReview | null
  priorDrift?: boolean
  start: number
  closed: { at: number; counts: Indicators; drift: boolean } | null
}
const hasHistory = (p: Pack) =>
  p.rows("select 1 from sqlite_master where type='table' and name='therapy_blueprint_edits'").length > 0
function entries(p: Pack, member: string, limit: number): Entry[] {
  if (!hasHistory(p)) return []
  return p
    .rows(
      'select id,at,record,closed from therapy_blueprint_edits where member=? order by id desc limit ?',
      member,
      limit,
    )
    .map((row) => ({ id: row.id, at: row.at, ...JSON.parse(row.record), closed: row.closed && JSON.parse(row.closed) }))
}
function snapshot(p: Pack, member: string) {
  const { profile } = readAgentProfile(p, member)
  const source = sources(p, member)
  const binding = p.one('select binding from active_agents where id=?', member).binding
  return { profile, source, version: digest(JSON.stringify([p.id, member, profile, source?.version, binding])) }
}
function outcome(p: Pack, member: string, entry: Entry, version: string, now: number) {
  const end = Math.min(entry.closed?.at ?? now + 1, entry.at + week)
  const after = entry.closed?.counts ?? evidence(p, member, entry.at, end)
  const changed = entry.priorDrift || (entry.closed?.drift ?? entry.version !== version)
  const signal = changed ? ('changed' as const) : compareSignals(entry.prior, after)
  return { end, after, signal }
}
export function blueprintState(p: Pack, member: string, now = Date.now()) {
  const { profile, source, version } = snapshot(p, member)
  const edits = entries(p, member, 20)
  return {
    profile,
    source,
    revision: digest(version + ':' + (edits[0]?.id ?? 0)),
    now,
    minimum,
    history: edits.map((e) => ({
      id: e.id,
      at: e.at,
      reason: e.reason,
      review: e.review ?? null,
      before: e.before,
      profile: e.profile,
      start: e.start,
      prior: e.prior,
      ...outcome(p, member, e, version, now),
    })),
  }
}
export type BlueprintState = ReturnType<typeof blueprintState>

export function blueprintRoster(p: Pack, oracleFor?: Pack, now = Date.now()) {
  const stats = wolfActivity(p, now)
  const host = oracleFor ?? p
  const packName = host.one('select name from pack').name as string
  const brief = storedWorkspace(p).instructionMode
  const rows = p.rows(`select a.id,a.name,a.avatar,a.portrait_index,a.color,a.pattern,a.glasses,a.role,
   (coalesce(trim(d.ownership),'')='') noOwner,
   (coalesce(trim(d.description),'')='')+(coalesce(trim(d.ownership),'')='')+(coalesce(trim(d.dayToDay),'')='')+(coalesce(trim(d.specialties),'')='') blanks,
   exists(select 1 from pack_alpha where member=a.id) alpha,
   exists(select 1 from pack_second where member=a.id) second,
   exists(select 1 from issue_build_members where member=a.id) session,
   exists(select 1 from council_members where kind='agent' and id=a.id) council,
   (select count(*) from member_instructions where member=a.id) linked
   from active_agents a left join teammate_profiles d on d.member=a.id order by alpha desc,session,a.name collate nocase`)
  const tracked = hasHistory(p)
    ? new Set(p.rows('select distinct member from therapy_blueprint_edits').map((r) => r.member))
    : null
  return rows.map(({ role, ...r }) => {
    const id = String(r.id)
    const latest = tracked?.has(id) ? entries(p, id, 1)[0] : undefined
    const signal = latest ? outcome(p, id, latest, snapshot(p, id).version, now).signal : null
    return {
      id,
      name: String(r.name),
      avatar: r.avatar,
      portrait_index: r.portrait_index,
      color: r.color,
      pattern: r.pattern,
      glasses: r.glasses,
      packName,
      source: p.id,
      oracle: !!oracleFor,
      alpha: !!r.alpha,
      second: !!r.second,
      session: !!r.session,
      council: !!r.council,
      linked: Number(r.linked),
      size: String(role).length,
      brief,
      signal,
      edited: latest?.at ?? null,
      review: latest?.review?.value ?? null,
      missing: Number(r.blanks),
      noOwner: !!r.noOwner,
      activity: stats(id),
    }
  })
}
export type BlueprintWolf = ReturnType<typeof blueprintRoster>[number]

const save = z.strictObject({
  member: z.uuid(),
  key: z.uuid(),
  revision: z.string().length(64),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(280)
    .refine((v) => scrub(v) === v, 'Keep credentials out of the change note.'),
  changes: z.record(
    z.string(),
    z.strictObject({
      base: z.string().max(4000),
      value: z
        .string()
        .max(4000)
        .refine((v) => scrub(v) === v, 'Keep credentials out of instructions.'),
    }),
  ),
})
export function saveBlueprint(p: Pack, input: unknown, now = Date.now()) {
  const edit = save.parse(input)
  const { member, key, revision, reason, changes } = edit
  const request = digest(JSON.stringify(edit))
  return p.tx(() => {
    p.run(`create table if not exists therapy_blueprint_edits(
    id integer primary key,member text not null references agents(id),key text unique not null,
    request text not null,at integer not null,record text not null,closed text)`)
    const replay = p.rows('select request,id from therapy_blueprint_edits where key=?', key)[0]
    if (replay) {
      if (replay.request !== request) throw Error('This change was already used. Reload the blueprint.')
      return { id: Number(replay.id) }
    }
    const last = entries(p, member, 1)[0]
    const before = snapshot(p, member)
    if (digest(before.version + ':' + (last?.id ?? 0)) !== revision)
      throw Error('This blueprint changed. Reload it and review your edit again.')
    const start = Math.max(now - week, last?.at ?? 0)
    const prior = evidence(p, member, start, now)
    const result = patchAgentProfile(p, member, changes)
    if (result.conflicts.length) throw Error('The saved profile changed. Reload the blueprint.')
    const next = snapshot(p, member)
    if (JSON.stringify(before.profile) === JSON.stringify(next.profile)) throw Error('Choose a change before saving.')
    // A switch between saves can affect both the previous result and the new baseline.
    const priorDrift = !!last && last.version !== before.version
    if (last) {
      const counts = evidence(p, member, last.at, Math.min(last.at + week, now))
      p.run(
        'update therapy_blueprint_edits set closed=? where id=?',
        JSON.stringify({ counts, at: now, drift: priorDrift }),
        last.id,
      )
    }
    const record = JSON.stringify({
      before: before.profile,
      profile: next.profile,
      version: next.version,
      reason,
      start,
      prior,
      priorDrift,
    })
    const row = p.run(
      'insert into therapy_blueprint_edits(member,key,request,at,record) values(?,?,?,?,?)',
      member,
      key,
      request,
      now,
      record,
    )
    return { id: Number(row.lastInsertRowid) }
  })
}

const feedbackSchema = z.object({
  edit: z.number().int().positive(),
  expected: z.number().int().positive().nullable(),
  value: z.enum(['better', 'same', 'worse']).nullable(),
  note: z
    .string()
    .trim()
    .max(280)
    .refine((text) => scrub(text) === text, 'Keep credentials out of feedback.')
    .default(''),
})
export type BlueprintReview = { value: NonNullable<z.infer<typeof feedbackSchema>['value']>; note: string; at: number }

// This belongs to one exact edit, independently of its measured outcome.
// Keep it under the same owner-only exclusions as the rest of the history.
export function reviewBlueprint(p: Pack, member: string, raw: unknown) {
  const { edit, expected, value, note } = feedbackSchema.parse(raw)
  return p.tx(() => {
    const row =
      hasHistory(p) && p.rows('select record from therapy_blueprint_edits where id=? and member=?', edit, member)[0]
    if (!row) throw Error('This edit is unavailable for this wolf.')
    const record = JSON.parse(row.record)
    const previous: BlueprintReview | null = record.review ?? null
    if ((previous?.value ?? null) === value && (!value || previous?.note === note)) return { edit, review: previous }
    if ((previous?.at ?? null) !== expected)
      throw Error('This review changed. Refresh and check it before rating again.')
    const review = value ? { value, note, at: Math.max(Date.now(), (previous?.at ?? 0) + 1) } : null
    p.run(
      'update therapy_blueprint_edits set record=? where id=? and member=?',
      JSON.stringify({ ...record, review }),
      edit,
      member,
    )
    return { edit, review }
  })
}
