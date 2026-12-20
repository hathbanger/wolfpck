import { existsSync } from 'node:fs'

export const agentNice = 10
const nice = '/usr/bin/nice'

export function lowPriority(command: string, args: string[], available = existsSync(nice)): [string, string[]] {
  return available ? [nice, ['-n', String(agentNice), command, ...args]] : [command, args]
}
