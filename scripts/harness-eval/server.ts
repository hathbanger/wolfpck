import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export type Server = {
  call: (action: string, args: unknown) => Promise<any>
  root: string
  url: () => string
  child: ChildProcess
  restart: () => Promise<void>
}

/** Starts a throwaway wolfpackd from a checkout, with its own data folder and port. */
export async function startServer(checkout: string): Promise<Server> {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-eval-root-'))
  const { NODE_COMPILE_CACHE: _, ...inherited } = process.env
  const link = process.env.WOLFPACK_PEER_LINK,
    target = process.env.WOLFPACK_PEER_TARGET
  if (link && target) {
    const peer = join(checkout, link)
    if (!existsSync(peer)) symlinkSync(target, peer)
  }
  const launch = async () => {
    const child = spawn(
      process.execPath,
      [join(checkout, 'server/main.ts'), '--root', root, '--port', '0', '--public-port', '0'],
      {
        cwd: checkout,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...inherited,
          WOLFPACK_MASTER_KEY: 'a'.repeat(64),
          WOLFPACK_CODEX_ACCOUNT_HOME: process.env.CODEX_HOME || join(homedir(), '.codex'),
        },
      },
    )
    child.stderr!.on('data', (d) => {
      if (process.env.EVAL_STDERR) process.stderr.write(d)
    })
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('wolfpackd did not start')), 60000)
      child.stdout!.on('data', (d) => {
        for (const line of String(d).split('\n'))
          try {
            const e = JSON.parse(line)
            if (e.event === 'listening') {
              clearTimeout(timer)
              resolve(e.port)
            }
          } catch {}
      })
    })
    return { child, port }
  }
  let current = await launch()
  const token = () => readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const server: Server = {
    root,
    url: () => `http://127.0.0.1:${current.port}`,
    child: current.child,
    call: async (action, args) => {
      const res = await fetch(`http://127.0.0.1:${current.port}/v1/command`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token(), 'content-type': 'application/json' },
        body: JSON.stringify({ action, args }),
      })
      const body = await res.json()
      if (!res.ok) throw Error(`${action}: ${body.error ?? res.status}`)
      return body.result
    },
    restart: async () => {
      const old = current.child
      const exited = new Promise((r) => old.once('exit', r))
      old.kill('SIGTERM')
      await Promise.race([exited, sleep(15000)])
      if (old.exitCode === null) {
        old.kill('SIGKILL')
        await sleep(1000)
      }
      current = await launch()
      server.child = current.child
    },
  }
  return server
}
