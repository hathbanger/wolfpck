import cluster, { type Worker } from 'node:cluster'
import { setTimeout as delay } from 'node:timers/promises'

export type HandoffMessage =
  | { wolfpack: 'handoff' }
  | { wolfpack: 'restart' }
  | { wolfpack: 'warm' }
  | { wolfpack: 'listen' }
  | { wolfpack: 'listening' }
  | { wolfpack: 'retire' }
  | { wolfpack: 'released' }
  | { wolfpack: 'ready' }
  | { wolfpack: 'handoff-failed' }

type Limits = { warm: number; release: number; exit: number }

const record = (event: string, fields: Record<string, string | number> = {}) =>
  process.stdout.write(JSON.stringify({ at: new Date().toISOString(), event, ...fields }) + '\n')

const kind = (message: unknown) =>
  typeof message === 'object' && message !== null && typeof (message as { wolfpack?: unknown }).wolfpack === 'string'
    ? (message as HandoffMessage).wolfpack : undefined

export function supervise(limits: Limits = { warm: 120_000, release: 60_000, exit: 30_000 }) {
  cluster.schedulingPolicy = cluster.SCHED_NONE
  const env = { WOLFPACK_SUPERVISOR_PID: String(process.env.WOLFPACK_SERVER_HELPER ? process.ppid : process.pid) }
  const launchd = process.env.XPC_SERVICE_NAME === 'com.wolfpack.wolfpackd'
  let active: Worker
  let next: Worker | undefined
  let stopping = false
  let code = 0

  const send = (worker: Worker, message: HandoffMessage) => {
    if (worker.isConnected()) worker.send(message, () => {})
  }

  function adopt(worker: Worker) {
    worker.on('message', (message: unknown) => {
      const type = kind(message)
      if (type === 'handoff') handoff()
      else if (type === 'restart') launchd ? stop() : handoff()
      else if (type === 'released' && worker !== active) send(active, { wolfpack: 'released' })
    })
    return worker
  }

  function handoff() {
    if (next || stopping) return
    const old = active
    const started = Date.now()
    const candidate = next = adopt(cluster.fork({ ...env, WOLFPACK_HANDOFF: '1' }))
    record('handoff.start', { from: old.process.pid ?? 0, to: candidate.process.pid ?? 0 })
    const fail = (reason: string) => {
      if (next !== candidate) return
      next = undefined
      clearTimeout(timer)
      record('handoff.failed', { reason })
      candidate.process.kill('SIGKILL')
      send(old, { wolfpack: 'handoff-failed' })
    }
    const timer = setTimeout(() => fail('timeout'), limits.warm)
    candidate.once('exit', () => fail('exit'))
    candidate.on('message', (message: unknown) => {
      const type = kind(message)
      if (type === 'warm' && next === candidate) send(candidate, { wolfpack: 'listen' })
      else if (type === 'listening' && next === candidate) {
        clearTimeout(timer)
        next = undefined
        active = candidate
        send(old, { wolfpack: 'retire' })
        const release = setTimeout(() => old.process.kill('SIGKILL'), limits.release)
        old.once('message', (m: unknown) => {
          if (kind(m) !== 'released') return
          clearTimeout(release)
          setTimeout(() => old.process.kill('SIGKILL'), limits.exit).unref()
        })
        old.once('exit', () => clearTimeout(release))
      } else if (type === 'ready') record('handoff.done', { ms: Date.now() - started })
    })
  }

  async function stop() {
    if (stopping) return
    stopping = true
    for (const worker of Object.values(cluster.workers ?? {})) worker?.process.kill('SIGTERM')
    while (Object.keys(cluster.workers ?? {}).length) await delay(50)
    process.exit(code)
  }

  cluster.on('exit', (worker, exitCode, signal) => {
    if (worker !== active || stopping) return
    record('supervisor.worker_exit', { code: exitCode ?? (signal ? 128 : 1) })
    code = exitCode ?? 1
    void stop()
  })
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  process.on('SIGHUP', handoff)
  active = adopt(cluster.fork(env))
}

export function handoffClient(port: Pick<NodeJS.Process, 'on' | 'off' | 'send'> = process, poll = 50, patience = 90_000) {
  const waiting = (type: HandoffMessage['wolfpack']) => new Promise<void>((resolve) => {
    const on = (message: unknown) => {
      if (kind(message) !== type) return
      port.off('message', on)
      resolve()
    }
    port.on('message', on)
  })
  const send = (message: HandoffMessage) => port.send?.(message)
  return {
    async warm() {
      const listen = waiting('listen')
      send({ wolfpack: 'warm' })
      await listen
    },
    listening: () => send({ wolfpack: 'listening' }),
    ready: () => send({ wolfpack: 'ready' }),
    async lock<T>(acquire: () => T): Promise<T> {
      let wake = () => {}
      const on = (message: unknown) => { if (kind(message) === 'released') wake() }
      port.on('message', on)
      const deadline = Date.now() + patience
      try {
        for (;;) {
          try {
            return acquire()
          } catch (error) {
            if (Date.now() > deadline) throw error
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, poll)
              wake = () => { clearTimeout(timer); resolve() }
            })
          }
        }
      } finally {
        port.off('message', on)
      }
    },
  }
}

export type HandoffClient = ReturnType<typeof handoffClient>
