import { DatabaseSync } from 'node:sqlite'
import type { AgentCheck } from '../runtime/extensions/api.ts'
import type { Handler, Route } from './http.ts'

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
type Surface = 'groupChatSeats' | 'hostedAgentRooms'
type Outcome = 'verified' | 'rejected' | 'unavailable' | 'unsigned'
type Counts = Record<Outcome, number>
type MetricsSources = {
  activity(): { publicHttpResponses: number; modelCalls: number }
  tapEnabled(): boolean
}
type Row = { bucket: number; surface: Surface; outcome: Outcome; n: number }

const counts = (): Counts => ({ verified: 0, rejected: 0, unavailable: 0, unsigned: 0 })
export type RecordTap = (surface: Surface, outcome: Outcome) => void

/** Observe the final verifier decision before application authorization or message processing. */
export async function observeTap(
  check: () => Promise<AgentCheck>,
  request: Request,
  surface: Surface,
  record?: RecordTap,
) {
  if (!record) return check()
  const signed = request.headers.has('signature') || request.headers.has('signature-input')
  let outcome: Outcome = signed ? 'unavailable' : 'unsigned'
  try {
    const result = await check()
    if (result.ok) outcome = 'verified'
    else if (signed && !result.code.endsWith('_unavailable')) outcome = 'rejected'
    return result
  } finally {
    record(surface, outcome)
  }
}

export function publicMetrics(file: string, sources: MetricsSources, now = Date.now) {
  const db = new DatabaseSync(file)
  db.exec(`
    pragma journal_mode=wal;
    pragma synchronous=normal;
    create table if not exists coverage (id integer primary key check(id=1), started integer not null);
    create table if not exists tap_minutes (minute integer primary key);
    create table if not exists tap_hours (
      bucket integer not null, surface text not null, outcome text not null, n integer not null,
      primary key(bucket,surface,outcome)
    ) without rowid;
  `)
  db.prepare('insert or ignore into coverage values(1,?)').run(now())
  const started = Number(db.prepare('select started from coverage where id=1').get()!.started)
  const add = db.prepare(
    'insert into tap_hours values(?,?,?,1) on conflict(bucket,surface,outcome) do update set n=n+1',
  )
  const history = db.prepare('select bucket,surface,outcome,n from tap_hours where bucket>=? and bucket<=?')
  const totals = db.prepare('select surface,outcome,sum(n) as n from tap_hours group by surface,outcome')
  const mark = db.prepare('insert or ignore into tap_minutes values(?)')
  const prune = db.prepare('delete from tap_minutes where minute < ?')
  const samples = db.prepare('select minute from tap_minutes where minute between ? and ? order by minute')
  let lastMinute: number | undefined
  function markObserved(at: number) {
    const bucket = Math.floor(at / minute) * minute
    if (bucket === lastMinute) return
    mark.run(bucket)
    if (lastMinute === undefined || Math.floor(lastMinute / day) !== Math.floor(bucket / day))
      prune.run(bucket - 8 * day)
    lastMinute = bucket
  }
  function sample() {
    try {
      if (sources.tapEnabled()) markObserved(now())
    } catch (error) {
      console.error('Could not sample public TAP metrics', error)
    }
  }
  sample()
  const timer = setInterval(sample, minute).unref()
  const record: RecordTap = (surface, outcome) => {
    try {
      const at = now()
      markObserved(at)
      add.run(Math.floor(at / hour) * hour, surface, outcome)
    } catch (error) {
      console.error('Could not record public TAP metrics', error)
    }
  }

  function snapshot(at: number) {
    const currentHour = Math.floor(at / hour) * hour
    const today = Math.floor(at / day) * day
    sample()
    const observed = samples.all(today - 6 * day, at) as { minute: number }[]
    const rows = history.all(today - 6 * day, currentHour) as Row[]
    const sinceRecording = counts()
    const bySurface = { groupChatSeats: counts(), hostedAgentRooms: counts() }
    for (const row of totals.all() as Omit<Row, 'bucket'>[]) {
      sinceRecording[row.outcome] += row.n
      bySurface[row.surface][row.outcome] += row.n
    }
    function period(start: number, duration: number) {
      const end = start + duration
      const observedMinutes = observed.filter((row) => row.minute >= start && row.minute < end).length
      const result = counts()
      const surfaces = { groupChatSeats: counts(), hostedAgentRooms: counts() }
      let hasEvents = false
      for (const row of rows) {
        if (row.bucket < start || row.bucket >= end) continue
        result[row.outcome] += row.n
        surfaces[row.surface][row.outcome] += row.n
        hasEvents = true
      }
      const measured = observedMinutes > 0 || hasEvents
      return {
        start: new Date(start).toISOString(),
        coverage: measured ? 'observed' : end <= started ? 'beforeCollection' : 'unobserved',
        observedMinutes,
        minutesInPeriod: duration / minute,
        counts: measured ? result : null,
        bySurface: measured ? surfaces : null,
      }
    }
    const { publicHttpResponses, modelCalls } = sources.activity()
    return {
      schemaVersion: 1,
      generatedAt: new Date(at).toISOString(),
      activity: { publicHttpResponses, modelCalls },
      tap: {
        scope: 'Inbound verification on this Wolfpack server',
        verifierEnabled: sources.tapEnabled(),
        collectionStartedAt: new Date(started).toISOString(),
        sinceRecording,
        bySurface,
        signedRequests: sinceRecording.verified + sinceRecording.rejected + sinceRecording.unavailable,
        verificationRate:
          sinceRecording.verified + sinceRecording.rejected === 0
            ? null
            : sinceRecording.verified / (sinceRecording.verified + sinceRecording.rejected),
        last24CompletedHours: period(currentHour - 24 * hour, 24 * hour),
        hourly: Array.from({ length: 24 }, (_, i) => period(currentHour - (23 - i) * hour, hour)),
        daily: Array.from({ length: 7 }, (_, i) => period(today - (6 - i) * day, day)),
      },
    }
  }

  let cached = '',
    expires = 0
  const serve: Handler = (req, res) => {
    const at = now()
    if (!cached || at >= expires) {
      cached = JSON.stringify(snapshot(at))
      expires = (Math.floor(at / 60_000) + 1) * 60_000
    }
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
      'cache-control': 'public, max-age=' + Math.floor((expires - at) / 1000),
      'x-content-type-options': 'nosniff',
    })
    res.end(req.method === 'HEAD' ? undefined : cached)
  }
  const path = /^\/v1\/metrics$/
  const routes: Route[] = [
    ['GET', path, serve],
    ['HEAD', path, serve],
  ]
  return {
    record,
    routes,
    close: () => {
      clearInterval(timer)
      db.close()
    },
  }
}
