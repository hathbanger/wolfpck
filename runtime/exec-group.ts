import { spawn, type ChildProcess } from 'node:child_process'

type Options = { cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal; timeout: number; maxBuffer: number }
type Output = { stdout: string; stderr: string }

// execFile kills only the process it started, so a test runner that hits its limit leaves its test files running.
// This starts the command in its own process group and stops the whole group when the command ends for any reason.
// Results and errors have the same shape as promisified execFile.
export function execGroup(file: string, args: string[], o: Options): Promise<Output> & { child: ChildProcess } {
  const child = spawn(file, args, { cwd: o.cwd, env: o.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const stop = () => {
    if (child.pid)
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        /* The group already exited. */
      }
  }
  const result = new Promise<Output>((resolve, reject) => {
    const chunks = { stdout: [] as Buffer[], stderr: [] as Buffer[] }
    let reason: Error | undefined
    const halt = (error: Error) => {
      reason ??= error
      stop()
    }
    const aborted = () =>
      halt(Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' }))
    const timer = setTimeout(() => halt(new Error('Command timed out: ' + file)), o.timeout)
    for (const name of ['stdout', 'stderr'] as const) {
      let size = 0
      child[name].on('data', (chunk: Buffer) => {
        const room = o.maxBuffer - size
        size += chunk.length
        if (room > 0) chunks[name].push(chunk.subarray(0, room))
        if (size > o.maxBuffer)
          halt(
            Object.assign(new RangeError(name + ' maxBuffer length exceeded'), {
              code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
            }),
          )
      })
    }
    const finish = (code: number | null, signal: NodeJS.Signals | null, failure?: Error) => {
      clearTimeout(timer)
      o.signal.removeEventListener('abort', aborted)
      stop()
      const output = {
        stdout: Buffer.concat(chunks.stdout).toString(),
        stderr: Buffer.concat(chunks.stderr).toString(),
      }
      const error = failure ?? reason
      if (!error && code === 0) return resolve(output)
      reject(
        Object.assign(error ?? Object.assign(new Error('Command failed: ' + file), { code }), {
          killed: !!reason,
          signal,
          ...output,
        }),
      )
    }
    child.once('error', (error) => finish(null, null, error))
    child.once('exit', stop)
    child.once('close', (code, signal) => finish(code, signal))
    o.signal.addEventListener('abort', aborted, { once: true })
    if (o.signal.aborted) aborted()
  })
  return Object.assign(result, { child })
}
