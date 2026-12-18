import { AsyncLocalStorage } from 'node:async_hooks'
import type { ChildProcess } from 'node:child_process'

const scope = new AsyncLocalStorage<RuntimeChildren>()
const graceMs = 500

// One owner per runtime; importing the runtime does not install process hooks.
export class RuntimeChildren {
  #closing = false
  #children = new Set<() => Promise<number | null>>()

  readonly onExit?: (code: number | null) => void

  constructor(onExit?: (code: number | null) => void) {
    this.onExit = onExit
  }

  run<T>(fn: () => T): T {
    return scope.run(this, fn)
  }

  add(stop: () => Promise<number | null>, exited: Promise<number | null>) {
    this.#children.add(stop)
    void exited.then(() => this.#children.delete(stop))
  }

  assertOpen() {
    if (this.#closing) throw Error('Runtime is shutting down')
  }

  async close() {
    this.#closing = true
    await Promise.all([...this.#children].map(stop => stop()))
  }
}

export function runtimeChild<T extends ChildProcess>(launch: () => { child: T; stop?: () => void }) {
  const owner = scope.getStore()
  owner?.assertOpen()
  const { child, stop } = launch()
  const { promise: exited, resolve } = Promise.withResolvers<number | null>()
  let finished = false
  let force: NodeJS.Timeout | undefined
  const finish = (code: number | null) => {
    finished = true
    clearTimeout(force)
    resolve(code)
  }
  child.once('exit', (code) => {
    finish(code)
    owner?.onExit?.(code)
  })
  child.on('error', () => {
    // A failed signal does not mean the process exited.
    if (!child.pid) finish(null)
  })
  const close = () => {
    if (!finished && !force) {
      force = setTimeout(() => child.kill('SIGKILL'), graceMs)
      if (stop) stop()
      else child.kill('SIGTERM')
    }
    return exited
  }
  owner?.add(close, exited)
  return { child, close, exited, alive: () => !finished && !force }
}
