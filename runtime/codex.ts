import { dirname } from 'node:path'
import { realpathSync } from 'node:fs'
import { lowPriority } from './agent-priority.ts'

export function codexSandbox(cwd?: string, toolkit?: { tools: ReadonlyArray<{ id: string }> }) {
  return cwd && toolkit?.tools.some(tool => tool.id === 'workspace.edit')
    ? 'workspace-write' : 'read-only'
}

// A working directory is not consent to run repo-local Codex integrations.
export function workspaceFlags(cwd?: string) {
  if (!cwd) return []
  const paths = []
  for (let dir = cwd; ; dir = dirname(dir)) {
    paths.push(JSON.stringify(dir) + ' = { trust_level = "untrusted" }')
    if (dir === dirname(dir)) break
  }
  return ['-c', 'projects={' + paths.join(', ') + '}']
}
export function includesInstruction(
  sources: string[] | undefined,
  file: string,
) {
  return (
    sources?.some((source) => {
      if (source === file) return true
      try {
        return realpathSync(source) === file
      } catch {
        return false
      }
    }) ?? false
  )
}
import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { ProviderStopped } from './account-errors.ts'
import { runtimeChild } from './runtime-children.ts'

export class CodexRpcTimeout extends Error {
  readonly method: string

  constructor(method: string) {
    super(method + ' timed out')
    this.method = method
  }
}
export class CodexRolloutMissing extends Error {
  readonly thread: string

  constructor(thread: string) {
    super('Codex: no rollout found for thread id ' + thread)
    this.thread = thread
  }
}
export function codexServer(
  executable: string,
  home: string,
  cwd: string,
  extra: string[] = [],
  notify: (method: string, params: any) => void = () => {},
  codexHome: string = home,
  dynamic?: (params: any) => Promise<unknown>,
  launch?: (args: string[]) => { child: ChildProcess; stop: () => void },
) {
  const args = ['app-server', '--listen', 'stdio://', ...extra]
  const { child, close } = runtimeChild(() => {
    const confined = launch?.(args)
    const child = confined?.child ?? spawn(...lowPriority(executable, args), {
      cwd,
      env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: codexHome },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    return { child, stop: () => {
      child.stdin?.end()
      if (confined) confined.stop()
      else child.kill('SIGTERM')
    } }
  })
  const { stdin, stdout } = child
  if (!stdin || !stdout) {
    void close()
    throw Error('Codex stdio unavailable')
  }
  const exited = new Promise<number | null>((resolve) => child.once('close', resolve))
  const pending = new Map<
    number,
    ReturnType<typeof Promise.withResolvers<any>> & { missingRolloutFor?: string }
  >()
  let seq = 0
  const stop = () => {
    for (const p of pending.values()) p.reject(new ProviderStopped('Codex disconnected'))
    pending.clear()
  }
  child.on('error', stop)
  child.on('exit', stop)
  stdin.on('error', stop)
  const write = (value: unknown) =>
    stdin.write(JSON.stringify(value) + '\n')
  createInterface({ input: stdout }).on('line', (line) => {
    let msg
    try { msg = JSON.parse(line) }
    catch { stop(); void close(); return }
    if (dynamic && msg.method === 'item/tool/call' && msg.id !== undefined) {
      void dynamic(msg.params).then(
        (result) => {
          if (!stdin.destroyed) write({ id: msg.id, result })
        },
        () => {
          if (!stdin.destroyed)
            write({
              id: msg.id,
              error: { code: -32602, message: 'Toolkit call declined' },
            })
        },
      )
    } else if (msg.method && msg.id !== undefined)
      write({
        id: msg.id,
        error: { code: -32601, message: 'Unsupported native request' },
      })
    else if (msg.method) notify(msg.method, msg.params)
    else if (msg.error) {
      const request = pending.get(msg.id)
      const thread = request?.missingRolloutFor
      request?.reject(thread && msg.error.message === 'no rollout found for thread id ' + thread
        ? new CodexRolloutMissing(thread)
        : Error('Codex: ' + String(msg.error.message).slice(0, 200)))
    } else pending.get(msg.id)?.resolve(msg.result)
  })
  async function rpc(method: string, params: unknown) {
    const id = ++seq,
      p = Promise.withResolvers<any>()
    const thread = method === 'thread/resume' && (params as { threadId?: unknown } | null)?.threadId
    pending.set(id, typeof thread === 'string' ? { ...p, missingRolloutFor: thread } : p)
    // Session setup can spend time loading Codex state. Wait for the original
    // request so a slow response cannot cause a second thread to be created.
    const openingThread = method === 'thread/start' || method === 'thread/resume'
    const timer = setTimeout(() => p.reject(new CodexRpcTimeout(method)), openingThread ? 30_000 : 15_000)
    try {
      write({ id, method, params })
      return await p.promise
    } finally {
      clearTimeout(timer)
      pending.delete(id)
    }
  }
  return {
    rpc,
    exited,
    async init() {
      await rpc('initialize', {
        clientInfo: { name: 'wolfpack', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      })
      write({ method: 'initialized' })
    },
    close,
  }
}
