import { context, metrics, SpanStatusCode, trace, type Attributes, type Counter, type Histogram, type Span } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { MeterProvider, PeriodicExportingMetricReader, type IMetricReader } from '@opentelemetry/sdk-metrics'
import { BatchSpanProcessor, TracerProvider, type ReadableSpan, type SpanProcessor } from '@opentelemetry/sdk-trace'
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions'
import { telemetryRetention, telemetryStore, type GaugeMinute, type SeriesMinute, type SeriesTotals } from './telemetry-store.ts'

export type Labels = Record<string, string>
type Bucket = { t: number; count: number; errors: number; sum: number; max: number }
type Series = {
  name: string
  labels: Labels
  unit: string
  count: number
  errors: number
  sum: number
  max: number
  samples: number[]
  next: number
  seconds: Bucket[]
  flushed: number
}
type Gauge = { name: string; unit: string; help: string; read: () => number | undefined; history: [number, number][]; value?: number; flushed: number }
export type SpanRecord = {
  traceId: string
  spanId: string
  parentId?: string
  name: string
  start: number
  durationMs: number
  status: 'ok' | 'error' | 'unset'
  error?: string
  attributes: Attributes
}

const window = 900
const reservoir = 2048

const sortedLabels = (labels: Labels) => Object.entries(labels).sort(([a], [b]) => a.localeCompare(b))
const key = (name: string, labels: Labels) => name + JSON.stringify(sortedLabels(labels))
const minuteOf = (second: number) => Math.floor(second / 60) * 60
const zero = (t: number): Bucket => ({ t, count: 0, errors: 0, sum: 0, max: 0 })
function merge(into: Bucket, b: Bucket) {
  into.count += b.count
  into.errors += b.errors
  into.sum += b.sum
  into.max = Math.max(into.max, b.max)
}

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return 0
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))
  return sorted[i]
}

export type Telemetry = Awaited<ReturnType<typeof telemetry>>

export async function telemetry(o: { service?: string; version?: string; endpoint?: string; spanLimit?: number; store?: string; flushEvery?: number } = {}) {
  const service = o.service ?? 'wolfpackd'
  const resource = resourceFromAttributes({ [ATTR_SERVICE_NAME]: service, [ATTR_SERVICE_VERSION]: o.version ?? '0.0.0' })
  const endpoint = o.endpoint ?? process.env.OTEL_EXPORTER_OTLP_ENDPOINT
  const series = new Map<string, Series>()
  const gauges = new Map<string, Gauge>()
  const spans: SpanRecord[] = []
  const spanLimit = o.spanLimit ?? 2000
  const counters = new Map<string, Counter>()
  const histograms = new Map<string, Histogram>()
  const store = o.store ? telemetryStore(o.store) : undefined
  let pruned = 0
  for (const s of store?.totals() ?? [])
    series.set(s.key, { name: s.name, labels: JSON.parse(s.labels), unit: s.unit, count: s.count, errors: s.errors, sum: s.sum, max: s.max, samples: s.samples.slice(-reservoir), next: 0, seconds: [], flushed: 0 })

  const contextManager = new AsyncLocalStorageContextManager().enable()
  context.setGlobalContextManager(contextManager)

  const ring: SpanProcessor = {
    onStart() {},
    onEnd(span: ReadableSpan) {
      const [s, ns] = span.startTime
      const [d, dns] = span.duration
      spans.push({
        traceId: span.spanContext().traceId,
        spanId: span.spanContext().spanId,
        parentId: span.parentSpanContext?.spanId,
        name: span.name,
        start: s * 1000 + ns / 1e6,
        durationMs: d * 1000 + dns / 1e6,
        status: span.status.code === SpanStatusCode.ERROR ? 'error' : span.status.code === SpanStatusCode.OK ? 'ok' : 'unset',
        error: span.status.message,
        attributes: { ...span.attributes },
      })
      if (spans.length > spanLimit) spans.splice(0, spans.length - spanLimit)
    },
    forceFlush: async () => {},
    shutdown: async () => {},
  }
  const processors: SpanProcessor[] = [ring]
  const readers: IMetricReader[] = []
  if (endpoint) {
    const [{ OTLPTraceExporter }, { OTLPMetricExporter }] = await Promise.all([
      import('@opentelemetry/exporter-trace-otlp-http'),
      import('@opentelemetry/exporter-metrics-otlp-http'),
    ])
    const base = endpoint.replace(/\/$/, '')
    processors.push(new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: base + '/v1/traces' }) }))
    readers.push(new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter({ url: base + '/v1/metrics' }), exportIntervalMillis: 10_000 }))
  }
  const tracerProvider = new TracerProvider({ resource, spanProcessors: processors })
  const meterProvider = new MeterProvider({ resource, readers })
  const tracer = tracerProvider.getTracer(service, o.version)
  const meter = meterProvider.getMeter(service, o.version)

  function observe(g: Gauge) {
    meter.createObservableGauge(g.name, { unit: g.unit, description: g.help }).addCallback((r) => {
      if (g.value !== undefined) r.observe(g.value)
    })
  }

  function entry(name: string, labels: Labels, unit: string) {
    const k = key(name, labels)
    let s = series.get(k)
    if (!s) series.set(k, (s = { name, labels, unit, count: 0, errors: 0, sum: 0, max: 0, samples: [], next: 0, seconds: [], flushed: 0 }))
    return s
  }

  function bucket(s: Series, now: number) {
    const t = Math.floor(now / 1000)
    let b = s.seconds.at(-1)
    if (!b || b.t !== t) {
      s.seconds.push((b = { t, count: 0, errors: 0, sum: 0, max: 0 }))
      if (s.seconds.length > window) s.seconds.splice(0, s.seconds.length - window)
    }
    return b
  }

  function count(name: string, labels: Labels = {}, n = 1, error = false) {
    const s = entry(name, labels, '1')
    s.count += n
    if (error) s.errors += n
    const b = bucket(s, Date.now())
    b.count += n
    if (error) b.errors += n
    let c = counters.get(name)
    if (!c) counters.set(name, (c = meter.createCounter(name)))
    c.add(n, error ? { ...labels, error: 'true' } : labels)
  }

  function record(name: string, value: number, labels: Labels = {}, error = false, unit = 'ms') {
    const s = entry(name, labels, unit)
    s.count++
    s.sum += value
    if (value > s.max) s.max = value
    if (error) s.errors++
    if (s.samples.length < reservoir) s.samples.push(value)
    else s.samples[s.next++ % reservoir] = value
    const b = bucket(s, Date.now())
    b.count++
    b.sum += value
    if (value > b.max) b.max = value
    if (error) b.errors++
    let h = histograms.get(name)
    if (!h) histograms.set(name, (h = meter.createHistogram(name, { unit })))
    h.record(value, error ? { ...labels, error: 'true' } : labels)
  }

  function gauge(name: string, read: () => number | undefined, o: { unit?: string; help?: string } = {}) {
    const g: Gauge = { name, unit: o.unit ?? '1', help: o.help ?? '', read, history: [], flushed: 0 }
    gauges.set(name, g)
    observe(g)
    return g
  }

  function current(g: Gauge) {
    try { return g.read() } catch { return undefined }
  }

  function sample(now = Date.now()) {
    for (const g of gauges.values()) {
      let v: number | undefined
      try {
        v = g.read()
      } catch {
        v = undefined
      }
      if (v === undefined || !Number.isFinite(v)) continue
      g.value = v
      g.history.push([now, v])
      if (g.history.length > window) g.history.splice(0, g.history.length - window)
    }
  }
  const sampler = setInterval(sample, 1000)
  sampler.unref()

  function flush(final = false, now = Date.now()) {
    if (!store) return
    const limit = Math.floor(now / 1000) - (final ? 0 : 1)
    const totals: SeriesTotals[] = []
    const minutes: SeriesMinute[] = []
    const gaugeRows: GaugeMinute[] = []
    for (const [k, s] of series) {
      const fresh = s.seconds.filter((b) => b.t > s.flushed && b.t <= limit)
      if (!fresh.length) continue
      const by = new Map<number, Bucket>()
      for (const b of fresh) {
        const t = minuteOf(b.t)
        let m = by.get(t)
        if (!m) by.set(t, (m = zero(t)))
        merge(m, b)
      }
      for (const m of by.values()) minutes.push({ key: k, ...m })
      s.flushed = limit
      const at = s.next % reservoir
      const samples = s.samples.length < reservoir ? s.samples : [...s.samples.slice(at), ...s.samples.slice(0, at)]
      totals.push({ key: k, name: s.name, labels: JSON.stringify(Object.fromEntries(sortedLabels(s.labels))), unit: s.unit, count: s.count, errors: s.errors, sum: s.sum, max: s.max, samples })
    }
    const until = (limit + 1) * 1000
    for (const g of gauges.values()) {
      const by = new Map<number, GaugeMinute>()
      for (const [t, v] of g.history) {
        if (t <= g.flushed || t >= until) continue
        const m = minuteOf(Math.floor(t / 1000))
        const row = by.get(m)
        if (!row) by.set(m, { name: g.name, unit: g.unit, t: m, n: 1, sum: v, min: v, max: v })
        else {
          row.n++
          row.sum += v
          row.min = Math.min(row.min, v)
          row.max = Math.max(row.max, v)
        }
      }
      if (by.size) g.flushed = until - 1
      gaugeRows.push(...by.values())
    }
    try {
      store.write({ totals, minutes, gauges: gaugeRows }, now)
      if (now - pruned > 3_600_000) {
        store.prune(now)
        pruned = now
      }
    } catch (e) {
      console.error('Telemetry flush failed:', e instanceof Error ? e.message : e)
    }
  }
  const flusher = setInterval(() => flush(), o.flushEvery ?? 60_000)
  flusher.unref()

  async function span<T>(name: string, attributes: Attributes, run: (span: Span) => Promise<T> | T): Promise<T> {
    return tracer.startActiveSpan(name, { attributes }, async (s) => {
      try {
        const out = await run(s)
        s.setStatus({ code: SpanStatusCode.OK })
        return out
      } catch (e) {
        s.setStatus({ code: SpanStatusCode.ERROR, message: e instanceof Error ? e.message.slice(0, 200) : String(e) })
        throw e
      } finally {
        s.end()
      }
    })
  }

  async function timed<T>(name: string, labels: Labels, run: () => Promise<T> | T, spanName = name): Promise<T> {
    const start = performance.now()
    let failed = false
    try {
      return await span(spanName, labels, run)
    } catch (e) {
      failed = true
      throw e
    } finally {
      record(name, performance.now() - start, labels, failed)
    }
  }

  function summary(s: Series, now = Date.now()) {
    const sorted = [...s.samples].sort((a, b) => a - b)
    const since = Math.floor(now / 1000) - 60
    const recent = s.seconds.filter((b) => b.t > since)
    const lastMinute = recent.reduce((n, b) => n + b.count, 0)
    return {
      name: s.name,
      labels: s.labels,
      unit: s.unit,
      count: s.count,
      errors: s.errors,
      perMinute: lastMinute,
      errorsPerMinute: recent.reduce((n, b) => n + b.errors, 0),
      ...(s.unit === '1'
        ? {}
        : { mean: s.count ? s.sum / s.count : 0, p50: quantile(sorted, 0.5), p95: quantile(sorted, 0.95), p99: quantile(sorted, 0.99), max: s.max }),
    }
  }

  function timeline(name: string, labels?: Labels, seconds = 300, now = Date.now()) {
    const end = Math.floor(now / 1000)
    const out = new Map<number, Bucket>()
    for (let t = end - seconds + 1; t <= end; t++) out.set(t, { t, count: 0, errors: 0, sum: 0, max: 0 })
    for (const s of series.values()) {
      if (s.name !== name) continue
      if (labels && Object.entries(labels).some(([k, v]) => s.labels[k] !== v)) continue
      for (const b of s.seconds) {
        const o = out.get(b.t)
        if (!o) continue
        o.count += b.count
        o.errors += b.errors
        o.sum += b.sum
        o.max = Math.max(o.max, b.max)
      }
    }
    return [...out.values()]
  }

  function minuteTimeline(name: string, labels?: Labels, seconds = 3600, now = Date.now()) {
    const end = minuteOf(Math.floor(now / 1000))
    const since = end - Math.ceil(seconds / 60) * 60 + 60
    const rows = new Map<number, Bucket>()
    if (store) {
      flush(false, now)
      for (const r of store.minutes(name, labels, since, end)) rows.set(r.t, { ...r })
    } else
      for (const s of series.values()) {
        if (s.name !== name || (labels && Object.entries(labels).some(([k, v]) => s.labels[k] !== v))) continue
        for (const b of s.seconds) {
          const t = minuteOf(b.t)
          if (t < since) continue
          let m = rows.get(t)
          if (!m) rows.set(t, (m = zero(t)))
          merge(m, b)
        }
      }
    if (!rows.size) return []
    const out: Bucket[] = []
    for (let t = Math.min(...rows.keys()); t <= end; t += 60) out.push(rows.get(t) ?? zero(t))
    return out
  }

  function gaugeMinutes(name: string, seconds = 3600, now = Date.now()): [number, number][] {
    const end = minuteOf(Math.floor(now / 1000))
    const since = end - Math.ceil(seconds / 60) * 60 + 60
    if (store) {
      flush(false, now)
      return store.gaugeMinutes(name, since, end)
    }
    const by = new Map<number, [number, number]>()
    for (const [t, v] of gauges.get(name)?.history ?? []) {
      const m = minuteOf(Math.floor(t / 1000))
      if (m < since) continue
      const row = by.get(m) ?? [0, 0]
      row[0] += v
      row[1]++
      by.set(m, row)
    }
    return [...by].sort(([a], [b]) => a - b).map(([m, [sum, n]]) => [m * 1000, sum / n])
  }

  return {
    endpoint,
    stored: () => (store ? { file: o.store!, retentionDays: telemetryRetention / 86400, ...store.rows() } : null),
    count,
    record,
    gauge,
    sample,
    span,
    timed,
    totalCount(name: string, labels: Labels = {}) {
      let count = 0
      for (const s of series.values()) {
        if (s.name === name && Object.entries(labels).every(([key,value]) => s.labels[key] === value)) count += s.count
      }
      return count
    },
    series: (name?: string) => [...series.values()].filter((s) => !name || s.name === name).map((s) => summary(s)),
    timeline,
    minuteTimeline,
    gaugeMinutes,
    flush,
    gauges: () => [...gauges.values()].map((g) => ({ name: g.name, unit: g.unit, help: g.help, value: g.value ?? current(g) })),
    gaugeHistory: (name: string, seconds = 300) => {
      const since = Date.now() - seconds * 1000
      return gauges.get(name)?.history.filter(([t]) => t >= since) ?? []
    },
    spans: (limit = 200, filter?: string) => {
      const list = filter ? spans.filter((s) => s.name.includes(filter)) : spans
      return list.slice(-limit).reverse()
    },
    async close() {
      clearInterval(sampler)
      clearInterval(flusher)
      flush(true)
      store?.close()
      await Promise.allSettled([tracerProvider.forceFlush(), meterProvider.forceFlush()])
      await Promise.allSettled([tracerProvider.shutdown(), meterProvider.shutdown()])
      contextManager.disable()
    },
  }
}
