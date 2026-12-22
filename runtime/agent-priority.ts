import { existsSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { constants, getPriority, setPriority } from 'node:os'

export const agentNice = 10
const nice = '/usr/bin/nice'

export function lowPriority(command: string, args: string[], available = existsSync(nice)): [string, string[]] {
  return available ? [nice, ['-n', String(agentNice), command, ...args]] : [command, args]
}

// For commands whose launch errors must reach the caller: nice(1) would report a missing program as exit code 127.
// Whatever the command starts inherits the priority.
export function yieldToServer<T extends ChildProcess>(child: T): T {
  if (child.pid)
    try {
      setPriority(child.pid, Math.min(constants.priority.PRIORITY_LOW, getPriority() + agentNice))
    } catch {
      /* The command already exited. */
    }
  return child
}
