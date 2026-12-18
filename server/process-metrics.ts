import { readdirSync } from 'node:fs'
import { freemem, loadavg, totalmem } from 'node:os'
import { monitorEventLoopDelay, performance, PerformanceObserver } from 'node:perf_hooks'
import { systemMemory } from './system-memory.ts'
import type { Telemetry } from './telemetry.ts'

const gcKinds: Record<number, string> = { 1: 'minor', 2: 'major', 4: 'incremental', 8: 'weakcb', 15: 'all' }

export function processMetrics(t: Telemetry) {
  const delay = monitorEventLoopDelay({ resolution: 10 })
  delay.enable()
  let cpu = process.cpuUsage()
  let cpuAt = performance.now()
  let elu = performance.eventLoopUtilization()
  let gcMs = 0
  let gcCount = 0
  const gc = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      const kind = gcKinds[(e as { detail?: { kind?: number } }).detail?.kind ?? 0] ?? 'other'
      gcMs += e.duration
      gcCount++
      t.record('process.gc.duration', e.duration, { kind })
    }
  })
  gc.observe({ entryTypes: ['gc'] })

  const fdDir = process.platform === 'linux' ? '/proc/self/fd' : '/dev/fd'
  const mb = (n: number) => n / 1048576
  let mem = process.memoryUsage()
  const refresh = setInterval(() => (mem = process.memoryUsage()), 1000)
  refresh.unref()

  t.gauge('process.cpu.percent', () => {
    const now = performance.now()
    const used = process.cpuUsage(cpu)
    const pct = ((used.user + used.system) / 1000 / (now - cpuAt)) * 100
    cpu = process.cpuUsage()
    cpuAt = now
    return pct
  }, { unit: '%', help: 'CPU used by wolfpackd, user and system' })
  t.gauge('process.memory.rss', () => mb(mem.rss), { unit: 'MB', help: 'Resident set size' })
  t.gauge('process.memory.heap_used', () => mb(mem.heapUsed), { unit: 'MB', help: 'V8 heap in use' })
  t.gauge('process.memory.heap_total', () => mb(mem.heapTotal), { unit: 'MB', help: 'V8 heap reserved' })
  t.gauge('process.memory.external', () => mb(mem.external), { unit: 'MB', help: 'Memory held outside the V8 heap' })
  t.gauge('process.memory.array_buffers', () => mb(mem.arrayBuffers), { unit: 'MB', help: 'ArrayBuffer and Buffer memory' })
  t.gauge('process.event_loop.utilization', () => {
    const next = performance.eventLoopUtilization()
    const used = performance.eventLoopUtilization(next, elu).utilization * 100
    elu = next
    return used
  }, { unit: '%', help: 'Share of time the event loop was busy' })
  t.gauge('process.event_loop.delay_p50', () => delay.percentile(50) / 1e6, { unit: 'ms', help: 'Median event-loop delay' })
  t.gauge('process.event_loop.delay_p99', () => delay.percentile(99) / 1e6, { unit: 'ms', help: '99th-percentile event-loop delay' })
  t.gauge('process.event_loop.delay_max', () => {
    const max = delay.max / 1e6
    delay.reset()
    return max
  }, { unit: 'ms', help: 'Longest event-loop delay in the last second' })
  t.gauge('process.gc.ms_per_second', () => {
    const v = gcMs
    gcMs = 0
    return v
  }, { unit: 'ms', help: 'Garbage-collection pause time in the last second' })
  t.gauge('process.gc.per_second', () => {
    const v = gcCount
    gcCount = 0
    return v
  }, { unit: '1', help: 'Garbage collections in the last second' })
  t.gauge('process.handles', () => process.getActiveResourcesInfo().length, { help: 'Active libuv handles and requests' })
  t.gauge('process.open_fds', () => readdirSync(fdDir).length, { help: 'Open file descriptors' })
  t.gauge('process.uptime', () => process.uptime(), { unit: 's', help: 'Seconds since wolfpackd started' })
  t.gauge('system.load_1m', () => loadavg()[0], { help: 'One-minute load average' })
  t.gauge('system.memory.free', () => mb(freemem()), { unit: 'MB', help: 'Free system memory' })
  const system = systemMemory()
  t.gauge('system.memory.available', () => mb(system.available()), { unit: 'MB', help: 'Memory available without paging: free, inactive, speculative and purgeable pages on macOS; MemAvailable on Linux' })
  t.gauge('system.memory.used_percent', () => (1 - system.available() / totalmem()) * 100, { unit: '%', help: 'System memory in use, excluding reclaimable cache' })
  if (process.platform === 'darwin') t.gauge('system.memory.pressure', system.pressure, { help: 'macOS memory pressure level: 1 normal, 2 warning, 4 critical' })

  return () => {
    system.stop()
    clearInterval(refresh)
    delay.disable()
    gc.disconnect()
  }
}
