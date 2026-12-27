import { Worker } from 'node:worker_threads'
import type { SnapshotJob, SnapshotJobResult } from './snapshot-worker.ts'

export function snapshotReader({ url = new URL('./snapshot-worker.ts', import.meta.url), deadlineMs = 5_000 } = {}) {
  type Pending = { job: SnapshotJob; waiter: PromiseWithResolvers<SnapshotJobResult> }
  let worker: Worker | undefined
  let retiring: Promise<unknown> | undefined
  let stopped = false
  let next = 0
  let active: (Pending & { request: number; timer: NodeJS.Timeout }) | undefined
  const queue: Pending[] = []

  function takeActive() {
    const running = active
    if (running) clearTimeout(running.timer)
    active = undefined
    return running
  }

  function fail(child: Worker, reason: string) {
    if (worker !== child) return
    worker = undefined
    takeActive()?.waiter.reject(Error(reason))
    // Leave undispatched jobs in the parent. They haven't started and get
    // their own deadline once a replacement worker can take them.
    retiring = child
      .terminate()
      .catch(() => {})
      .then(() => {
        retiring = undefined
        dispatch()
      })
  }

  function start() {
    const child = new Worker(url, {
      execArgv: [],
      env: { ...process.env, NODE_OPTIONS: '' },
    })
    const exited = () => fail(child, 'Snapshot worker stopped')
    child.on('error', exited)
    child.on('exit', exited)
    child.on(
      'message',
      (message: { request: number; result?: SnapshotJobResult; failed?: boolean; reason?: string }) => {
        if (worker !== child || active?.request !== message.request) return
        const waiter = takeActive()!.waiter
        if (message.result) waiter.resolve(message.result)
        else waiter.reject(Error(`Snapshot worker could not read Pack (${message.reason ?? 'unknown'})`))
        dispatch()
      },
    )
    return child
  }

  function dispatch() {
    if (stopped || active || retiring) return
    while (queue.length) {
      const pending = queue.shift()!
      let child: Worker
      try {
        child = worker ??= start()
      } catch (error) {
        pending.waiter.reject(error)
        continue
      }
      const request = ++next
      child.ref()
      const timer = setTimeout(() => fail(child, 'Snapshot worker timed out'), deadlineMs)
      active = { ...pending, request, timer }
      try {
        child.postMessage({ request, job: pending.job })
      } catch (error) {
        // A non-cloneable job hasn't reached the worker; it is safe to reuse it.
        takeActive()?.waiter.reject(error)
        continue
      }
      return
    }
    worker?.unref()
  }

  return {
    async read(job: SnapshotJob) {
      if (stopped) throw Error('Runtime is shutting down')
      const waiter = Promise.withResolvers<SnapshotJobResult>()
      queue.push({ job, waiter })
      dispatch()
      return waiter.promise
    },
    async stop() {
      stopped = true
      const reason = Error('Runtime is shutting down')
      takeActive()?.waiter.reject(reason)
      for (const { waiter } of queue.splice(0)) waiter.reject(reason)
      const child = worker
      worker = undefined
      await (child?.terminate() ?? retiring)
    },
  }
}
