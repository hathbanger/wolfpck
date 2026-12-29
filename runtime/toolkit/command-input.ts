import type { ZodError } from 'zod'
import type { Row } from './contracts.ts'

const program = /^[a-zA-Z0-9_][a-zA-Z0-9_+.@-]*$/
const systemPath = /^\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?s?bin\/(?=[a-zA-Z0-9_][a-zA-Z0-9_+.@-]*(?:\s|$))/
const plainWords = /^[a-zA-Z0-9_./:=@%+, -]+$/

/** The rejected value stays out of the message, because it can hold a secret. */
export const commandHint = (tool: string, error: ZodError) =>
  tool === 'computer.run' && error.issues.some(({ path }) => path[0] === 'command')
    ? ' command takes a program name, and everything else goes in args. To run a program by its path, use {"command":"sh","args":["-c","./path/to/program its arguments"]}.'
    : ''

/**
 * The command an agent meant, written the way the tool takes it. This runs before anything reads the call, so every
 * later check sees the program that really runs. It changes spelling only: the result is a call the agent could have
 * made itself, with the same access.
 */
export function commandInput(given: unknown): unknown {
  if (!given || typeof given !== 'object' || Array.isArray(given)) return given
  const { source, ...rest } = given as Row
  const input: Row = source === '' && rest.files === undefined ? rest : { ...(given as Row) }
  if (typeof input.command !== 'string') return input
  const command = input.command.trim().replace(systemPath, '')
  if (program.test(command)) return { ...input, command }
  if (!/\s/.test(command) || (Array.isArray(input.args) ? input.args.length : input.args !== undefined)) return input
  const [first, ...args] = command.split(/ +/)
  return plainWords.test(command) && program.test(first)
    ? { ...input, command: first, args }
    : { ...input, command: 'sh', args: ['-c', command] }
}
