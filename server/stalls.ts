import { loadavg } from 'node:os'
import { resolve } from 'node:path'
import { PerformanceObserver } from 'node:perf_hooks'
import { Worker } from 'node:worker_threads'

export type Stall = {
  at: string
  ms: number
  cpu: number
  gc: number
  watcherLate: number
  load: number
  samples: { after: number; stack: string[] }[]
}
type Report = { from: bigint; samples: Stall['samples']; watcherLate: number }

const cpuMs = () => {
  const { user, system } = process.threadCpuUsage()
  return (user + system) / 1000
}

export function watchStalls(
  onStall: (stall: Stall) => void,
  threshold = Number(process.env.WOLFPACK_STALL_MS ?? 1000),
) {
  if (!Number.isFinite(threshold) || threshold <= 0) return () => {}
  const interval = Math.min(100, threshold / 5)
  const shared = new SharedArrayBuffer(8)
  const beat = new BigInt64Array(shared)
  const reports = new Map<bigint, Report>()
  let gc = 0
  const collections = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) gc += e.duration
  })
  collections.observe({ entryTypes: ['gc'] })
  const worker = new Worker(new URL('./stall-worker.ts', import.meta.url), {
    execArgv: [],
    // Preloads meant for the server would load it again here, and terminating a
    // worker while it is still importing them aborts the whole process.
    env: { ...process.env, NODE_OPTIONS: '' },
    workerData: { shared, root: resolve(import.meta.dirname, '..'), threshold },
  })
  worker.unref()
  worker.on('error', () => {})
  worker.on('message', (report: Report) => reports.set(report.from, report))

  let last = process.hrtime.bigint()
  let cpu = cpuMs()
  Atomics.store(beat, 0, last)
  const timer = setInterval(() => {
    const from = last
    const before = cpu
    last = process.hrtime.bigint()
    cpu = cpuMs()
    Atomics.store(beat, 0, last)
    const ms = Number(last - from) / 1e6 - interval
    if (ms < threshold) {
      gc = 0
      return
    }
    const stall = {
      at: new Date().toISOString(),
      ms: Math.round(ms),
      cpu: Math.round(cpu - before),
      load: Math.round(loadavg()[0] * 10) / 10,
    }
    setTimeout(() => {
      const report = reports.get(from)
      reports.clear()
      onStall({ ...stall, gc: Math.round(gc), watcherLate: report?.watcherLate ?? 0, samples: report?.samples ?? [] })
      gc = 0
    }, 300).unref()
  }, interval)
  timer.unref()
  const release = () => {
    Atomics.store(beat, 0, 0n)
  }
  process.on('exit', release)

  return () => {
    clearInterval(timer)
    process.off('exit', release)
    release()
    collections.disconnect()
    void worker.terminate()
  }
}
