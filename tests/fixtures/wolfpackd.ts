import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const repo = join(import.meta.dirname, '..', '..')
export const serverEnv = { ...process.env, WOLFPACK_MASTER_KEY: randomBytes(32).toString('hex') }

// Start a real wolfpackd process on a root folder. Resolves `listening` with its ports.
export function launch(root: string, env: NodeJS.ProcessEnv = serverEnv) {
  const child = spawn(process.execPath, [join(repo, 'server/main.ts'), '--root', root, '--port', '0', '--public-port', '0'], {
    env: { ...env, HOME: root },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = '',
    err = ''
  child.stderr!.on('data', (c) => (err += c))
  const listening = new Promise<{ port: number; publicPort: number }>((resolve, reject) => {
    child.stdout!.on('data', (c) => {
      out += c
      for (const line of out.split('\n')) {
        try {
          const e = JSON.parse(line)
          if (e.event === 'listening') resolve(e)
        } catch {}
      }
    })
    child.once('exit', (code) => reject(Error(`wolfpackd exited ${code}: ${err}`)))
  })
  return { child, listening, output: () => out + err }
}

export const exited = (child: ChildProcess) =>
  new Promise<number | null>((r) =>
    child.exitCode !== null || child.signalCode !== null ? r(child.exitCode) : child.once('exit', r))

// A disposable wolfpackd and a typed command call. Use it to test runtime behaviour without the desktop app.
export async function wolfpackd(t: { after: (fn: () => unknown) => void }, env: NodeJS.ProcessEnv = serverEnv) {
  const root = mkdtempSync(join(tmpdir(), 'wolfpackd-'))
  const server = launch(root, env)
  t.after(async () => {
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root, { recursive: true, force: true })
  })
  const { port, publicPort } = await server.listening
  const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const url = `http://127.0.0.1:${port}`
  async function command<T = any>(action: string, args: Record<string, unknown> = {}): Promise<T> {
    const res = await fetch(url + '/v1/command', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ action, args }),
    })
    const body = await res.json()
    if (!res.ok) throw Error(body.error)
    return body.result
  }
  return { root, url, publicUrl: `http://127.0.0.1:${publicPort}`, token, command, server }
}
