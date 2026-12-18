import { DatabaseSync } from 'node:sqlite'

export type MinuteBucket = { t: number; count: number; errors: number; sum: number; max: number }
export type SeriesTotals = { key: string; name: string; labels: string; unit: string; count: number; errors: number; sum: number; max: number; samples: number[] }
export type SeriesMinute = { key: string; t: number; count: number; errors: number; sum: number; max: number }
export type GaugeMinute = { name: string; unit: string; t: number; n: number; sum: number; min: number; max: number }
export type TelemetryBatch = { totals: SeriesTotals[]; minutes: SeriesMinute[]; gauges: GaugeMinute[] }

export const telemetryRetention = 7 * 24 * 3600

export function telemetryStore(file: string, o: { keepSeconds?: number } = {}) {
  const keep = o.keepSeconds ?? telemetryRetention
  const db = new DatabaseSync(file)
  db.exec(`
    pragma journal_mode = wal;
    pragma synchronous = normal;
    pragma busy_timeout = 5000;
    create table if not exists series (
      id integer primary key, key text not null unique, name text not null, labels text not null, unit text not null,
      count integer not null, errors integer not null, sum real not null, max real not null, samples blob, updated integer not null);
    create table if not exists series_minutes (
      series integer not null, t integer not null, count integer not null, errors integer not null, sum real not null, max real not null,
      primary key (series, t)) without rowid;
    create index if not exists series_minutes_t on series_minutes(t);
    create table if not exists gauges (id integer primary key, name text not null unique, unit text not null);
    create table if not exists gauge_minutes (
      gauge integer not null, t integer not null, n integer not null, sum real not null, min real not null, max real not null,
      primary key (gauge, t)) without rowid;
    create index if not exists gauge_minutes_t on gauge_minutes(t);
  `)
  const seriesIds = new Map<string, { id: number; name: string; labels: Record<string, string> }>()
  for (const r of db.prepare('select id, key, name, labels from series').all() as { id: number; key: string; name: string; labels: string }[])
    seriesIds.set(r.key, { id: r.id, name: r.name, labels: JSON.parse(r.labels) })
  const gaugeIds = new Map<string, number>()
  for (const r of db.prepare('select id, name from gauges').all() as { id: number; name: string }[]) gaugeIds.set(r.name, r.id)

  const upsertSeries = db.prepare(`insert into series (key, name, labels, unit, count, errors, sum, max, samples, updated) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(key) do update set unit = excluded.unit, count = excluded.count, errors = excluded.errors, sum = excluded.sum, max = excluded.max,
    samples = excluded.samples, updated = excluded.updated returning id`)
  const addMinute = db.prepare(`insert into series_minutes (series, t, count, errors, sum, max) values (?, ?, ?, ?, ?, ?)
    on conflict(series, t) do update set count = count + excluded.count, errors = errors + excluded.errors, sum = sum + excluded.sum, max = max(max, excluded.max)`)
  const addGauge = db.prepare('insert into gauges (name, unit) values (?, ?) on conflict(name) do update set unit = excluded.unit returning id')
  const addGaugeMinute = db.prepare(`insert into gauge_minutes (gauge, t, n, sum, min, max) values (?, ?, ?, ?, ?, ?)
    on conflict(gauge, t) do update set n = n + excluded.n, sum = sum + excluded.sum, min = min(min, excluded.min), max = max(max, excluded.max)`)

  const blob = (samples: number[]) => new Uint8Array(new Float64Array(samples).buffer)
  const unblob = (b: Uint8Array | null) => (b ? [...new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))] : [])

  function write(batch: TelemetryBatch, now = Date.now()) {
    if (!batch.totals.length && !batch.minutes.length && !batch.gauges.length) return
    db.exec('begin')
    try {
      for (const s of batch.totals) {
        const { id } = upsertSeries.get(s.key, s.name, s.labels, s.unit, s.count, s.errors, s.sum, s.max, blob(s.samples), now) as { id: number }
        seriesIds.set(s.key, { id, name: s.name, labels: JSON.parse(s.labels) })
      }
      for (const m of batch.minutes) {
        const id = seriesIds.get(m.key)?.id
        if (id !== undefined) addMinute.run(id, m.t, m.count, m.errors, m.sum, m.max)
      }
      for (const g of batch.gauges) {
        let id = gaugeIds.get(g.name)
        if (id === undefined) gaugeIds.set(g.name, (id = (addGauge.get(g.name, g.unit) as { id: number }).id))
        addGaugeMinute.run(id, g.t, g.n, g.sum, g.min, g.max)
      }
      db.exec('commit')
    } catch (e) {
      db.exec('rollback')
      throw e
    }
  }

  function prune(now = Date.now()) {
    const cutoff = Math.floor(now / 1000) - keep
    db.exec('begin')
    try {
      db.prepare('delete from series_minutes where t < ?').run(cutoff)
      db.prepare('delete from gauge_minutes where t < ?').run(cutoff)
      const gone = db.prepare('delete from series where updated < ? returning key').all(cutoff * 1000) as { key: string }[]
      for (const r of gone) seriesIds.delete(r.key)
      db.exec('commit')
    } catch (e) {
      db.exec('rollback')
      throw e
    }
  }

  function totals(): SeriesTotals[] {
    return (db.prepare('select key, name, labels, unit, count, errors, sum, max, samples from series').all() as any[]).map((r) => ({
      key: r.key, name: r.name, labels: r.labels, unit: r.unit, count: r.count, errors: r.errors, sum: r.sum, max: r.max, samples: unblob(r.samples),
    }))
  }

  function minutes(name: string, labels: Record<string, string> | undefined, since: number, until: number): MinuteBucket[] {
    const ids = [...seriesIds.values()]
      .filter((s) => s.name === name && (!labels || Object.entries(labels).every(([k, v]) => s.labels[k] === v)))
      .map((s) => s.id)
    if (!ids.length) return []
    return db
      .prepare(`select t, sum(count) count, sum(errors) errors, sum(sum) sum, max(max) max from series_minutes
        where series in (${ids.map(() => '?').join(',')}) and t >= ? and t <= ? group by t order by t`)
      .all(...ids, since, until) as MinuteBucket[]
  }

  function gaugeMinutes(name: string, since: number, until: number): [number, number][] {
    const id = gaugeIds.get(name)
    if (id === undefined) return []
    return (db.prepare('select t, sum, n from gauge_minutes where gauge = ? and t >= ? and t <= ? order by t').all(id, since, until) as { t: number; sum: number; n: number }[])
      .map((r) => [r.t * 1000, r.sum / r.n])
  }

  const rows = () => ({ series: seriesIds.size, gauges: gaugeIds.size })

  return { write, prune, totals, minutes, gaugeMinutes, rows, close: () => db.close() }
}

export type TelemetryStore = ReturnType<typeof telemetryStore>
