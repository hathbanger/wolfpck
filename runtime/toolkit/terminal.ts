import { yieldToServer } from '../agent-priority.ts'
import { spawn } from 'node:child_process'
import type { Socket } from 'node:net'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { cleanCommandOutput, previewCommandOutput, type CommandLog } from './command-output.ts'
import { quietGit, rememberGroup, type Tag } from '../process-hygiene.ts'
import { KitError } from './contracts.ts'

const outputLimit = 32 * 1024
const captureLimit = 2 * 1024 * 1024

export type TerminalInput = { command: string; args?: string[]; cwd?: string; stdin?: string }
export type TerminalResult =
  | { outcome: 'ok'; exitCode: number; truncated: boolean; stdout: string; stderr: string; log?: CommandLog }
  | { outcome: 'failed' | 'unknown'; message: string }

export function terminalPath(env = process.env.PATH ?? '') {
  const home = homedir()
  return [...new Set([...env.split(delimiter).filter(isAbsolute), join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(delimiter)
}

function terminalCapture() {
  const capacity = captureLimit / 2
  const head = Buffer.allocUnsafe(capacity)
  const tail = Buffer.allocUnsafe(capacity)
  let headSize = 0
  let tailBytes = 0
  return {
    append(chunk: Buffer) {
      const length = chunk.copy(head,headSize)
      headSize += length
      const remainder = chunk.subarray(Math.max(length,chunk.length-capacity))
      const skipped = chunk.length-length-remainder.length
      tailBytes += skipped
      const at = tailBytes % capacity
      const copied = remainder.copy(tail,at)
      remainder.copy(tail,0,copied)
      tailBytes += remainder.length
    },
    get capped() { return tailBytes > capacity },
    text() {
      const prefix = head.subarray(0,headSize)
      if (tailBytes <= capacity) return cleanCommandOutput([prefix,tail.subarray(0,tailBytes)])
      const at = tailBytes % capacity
      const suffix = Buffer.concat([tail.subarray(at),tail.subarray(0,at)])
      const newline = suffix.indexOf(10)
      const end = prefix.lastIndexOf(10)
      return cleanCommandOutput([prefix.subarray(0,end < 0 ? prefix.length : end+1),
        Buffer.from('\n… capture limit reached …\n'),suffix.subarray(newline+1)])
    },
  }
}

export function runTerminal({ command, args = [], cwd, stdin = '' }: TerminalInput, signal: AbortSignal, path = terminalPath(), tag?: Tag): Promise<TerminalResult> {
  if (signal.aborted) return Promise.resolve({ outcome: 'failed', message: 'The command was cancelled before launch.' })
  return new Promise(resolve => {
    const user = userInfo()
    const child = spawn(command, args, {
      cwd: cwd ?? homedir(),
      env: {
        PATH: path, HOME: homedir(), USER: user.username, LOGNAME: user.username,
        SHELL: user.shell || '/bin/zsh', TMPDIR: tmpdir(), LANG: process.env.LANG || 'en_US.UTF-8',
        ...(process.env.SSH_AUTH_SOCK && { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK }),
        ...quietGit,
      },
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    yieldToServer(child)
    rememberGroup(child.pid, tag)
    let killTimer: NodeJS.Timeout | undefined
    let drainTimer: NodeJS.Timeout | undefined
    let finished = false
    const stdout = terminalCapture()
    const stderr = terminalCapture()
    const kill = (name: NodeJS.Signals) => {
      if (!child.pid) return
      try { process.kill(-child.pid, name) } catch { /* The process group already exited. */ }
    }
    const abort = () => {
      if (signal.reason instanceof KitError && signal.reason.reason==='grant') {
        kill('SIGKILL')
        return
      }
      kill('SIGTERM')
      killTimer = setTimeout(() => {
        kill('SIGKILL')
        // A process that left the group can hold the pipes open for as long as it lives.
        setTimeout(() => {
          child.stdout.destroy()
          child.stderr.destroy()
        }, 1000).unref()
      }, 1500)
      killTimer.unref()
    }
    const finish = (result: TerminalResult) => {
      finished = true
      clearTimeout(drainTimer)
      signal.removeEventListener('abort', abort)
      if (!signal.aborted) clearTimeout(killTimer)
      resolve(result)
    }
    child.stdout.on('data', stdout.append)
    child.stderr.on('data', stderr.append)
    child.stdin.on('error', () => { /* The command can close its input before reading it. */ })
    child.once('error', (error: NodeJS.ErrnoException) => finish({ outcome: 'failed', message: `Could not launch the command (${error.code ?? 'unknown error'}). Check the command and working directory.` }))
    const report = (exitCode: number, stillOpen: boolean) => {
      const out = stdout.text()
      const err = stderr.text()
      const preview = previewCommandOutput(out,err,outputLimit-Math.min(err.length,outputLimit/2),
        outputLimit-Math.min(out.length,outputLimit/2),stdout.capped || stderr.capped || stillOpen)
      finish({outcome:'ok',exitCode,...preview})
    }
    child.once('exit', exitCode => {
      if (exitCode === null || signal.aborted) return
      // Background work can hold the pipes open after the command itself has exited.
      drainTimer = setTimeout(() => {
        if (finished || signal.aborted) return
        report(exitCode,true)
        for (const [stream,capture] of [[child.stdout,stdout],[child.stderr,stderr]] as const) {
          // Keep reading, so a closed pipe does not stop that work when it next prints.
          stream.off('data',capture.append)
          stream.resume()
          ;(stream as Socket).unref()
        }
      },500)
    })
    child.once('close', exitCode => {
      if (finished) return
      if (signal.aborted || exitCode === null)
        return finish({ outcome: 'unknown', message: 'The command was interrupted. Inspect the destination before retrying.' })
      report(exitCode,false)
    })
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    child.stdin.end(stdin)
  })
}
