import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { assertSnapshotContract } from './snapshot-contract.ts'

export type BrokerReply = { result: unknown } | { error: string }
type BrokerScript = (args: Record<string, any>, reply: (response: BrokerReply) => void) => void

export function forkRuntime(
  dir: string,
  scripts: Readonly<Record<string, BrokerScript>>,
  options: { env?: NodeJS.ProcessEnv; entry?: URL } = {},
) {
  const child = fork(options.entry ?? new URL('../../runtime/service.ts', import.meta.url), [dir], {
    execArgv: [],
    env: { ...process.env, ...options.env },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const ready = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const inflight = new Map<string, ReturnType<typeof Promise.withResolvers<any>>>()
  function rejectPending(error: Error) {
    ready.reject(error)
    for (const waiter of inflight.values()) waiter.reject(error)
    inflight.clear()
  }
  child.on('error', (error) => {
    rejectPending(error)
    if (child.pid === undefined) closed.resolve()
  })
  child.once('exit', (code, signal) => {
    rejectPending(Error(`Runtime closed (${signal ?? code})`))
    closed.resolve()
  })
  child.on('message', (message: Record<string, any>) => {
    if (message.ready) return ready.resolve()
    if (message.broker) {
      let replied = false
      const reply = (response: BrokerReply) => {
        if (replied || !child.connected) return
        replied = true
        child.send({ reply: message.broker, ...response })
      }
      const script = Object.hasOwn(scripts, message.op) ? scripts[message.op] : undefined
      if (script) script(message.args, reply)
      else reply({ error: `Unscripted broker operation: ${message.op}` })
      return
    }
    const waiter = inflight.get(message.id)
    if (!waiter) return
    inflight.delete(message.id)
    if (message.error) waiter.reject(Error(message.error))
    else waiter.resolve(message.result)
  })
  function call(action: string, args: Record<string, unknown> = {}) {
    if (!child.connected) return Promise.reject(Error('Runtime is disconnected'))
    const id = randomUUID()
    const waiter = Promise.withResolvers<any>()
    inflight.set(id, waiter)
    child.send({ id, action, args })
    return waiter.promise.then((result) => {
      assertSnapshotContract(action, result)
      return result
    })
  }
  async function close() {
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
    try {
      if (child.connected) child.disconnect()
      await closed.promise
    } finally {
      clearTimeout(timer)
    }
  }
  async function crash() {
    child.kill('SIGKILL')
    await closed.promise
  }
  return { ready: ready.promise, call, close, crash }
}
