import { basename } from 'node:path'
import { scrub } from './contracts.ts'

const network = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
])

type Fault = Error & { code?: string | number; cmd?: string; killed?: boolean; cause?: { code?: string } }

// Command errors and parser errors can quote private input, so only fixed wording and known codes leave this file.
export function describeFault(tool: string, error: unknown) {
  const fault = (error instanceof Error ? error : Error('')) as Fault
  const code = String(fault.code ?? fault.cause?.code ?? '')
  if (fault.name === 'TimeoutError' || fault.killed || code === 'ETIMEDOUT')
    return `${tool} timed out before it finished. Check whether it took effect, then retry with a smaller request.`
  if (network.has(code))
    return `${tool} temporarily lost its connection (${code}). Retry once, then continue without it.`
  if (fault.cmd !== undefined) {
    const program = basename(fault.cmd.split(' ')[0])
    // gh exits 4 when it needs a sign-in. The command and its output stay private.
    if (program === 'gh' && code === '4')
      return `${tool} stopped: GitHub access is missing on the computer running Wolfpack. Run \`gh auth login\` there, then retry. This work is blocked until then.`
    return `${tool} could not finish because ${program} failed${/^\d+$/.test(code) ? ' with code ' + code : ''}. Check the target and inputs before retrying.`
  }
  if (code === 'ENOENT')
    return `${tool} could not find a file or program it needs. Check the path or that the project is still mounted.`
  if (code === 'EACCES' || code === 'EPERM') return `${tool} was refused access to a file by the operating system.`
  const reason =
    fault.constructor === Error && !code
      ? scrub(fault.message.split('\n')[0])
          .replace(/(?:\/[^\s/:'"]+){2,}/g, (path) => basename(path))
          .slice(0, 200)
      : ''
  return (
    `${tool} hit an internal Wolfpack error${reason ? ': ' + reason.replace(/[.\s]+$/, '') : fault.name === 'Error' ? '' : ' (' + fault.name + ')'}. ` +
    'Repeating the same call is unlikely to help. Continue another way and mention this in your report.'
  )
}

export function logFault(tool: string, error: unknown) {
  const fault = error as Fault
  console.error(
    JSON.stringify({
      event: 'tool.fault',
      tool,
      name: fault?.name,
      code: fault?.code ?? fault?.cause?.code,
      at: String(fault?.stack ?? '')
        .split('\n')
        .filter((line) => /^\s+at /.test(line))
        .slice(0, 4)
        .map((line) => line.trim().replace(/\(?(?:file:\/\/)?\/.*\/((?:runtime|server)\/)/, '($1')),
    }),
  )
}
