import { stripVTControlCharacters } from 'node:util'
import { scrub } from './contracts.ts'

const omitted = '\n… output omitted …\n'
const storedLimit = 96 * 1024
export const commandLogKind = 'application/vnd.wolfpack.command-output+json'

export function cleanCommandOutput(chunks: Buffer[]) {
  return scrub(stripVTControlCharacters(Buffer.concat(chunks).toString('utf8'))
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ''))
}

function headAndTail(text: string, limit: number) {
  if (text.length <= limit) return text
  const head = Math.floor((limit - omitted.length) / 2)
  return text.slice(0, head) + omitted + text.slice(-(limit - head - omitted.length))
}

export type CommandLog = { stdout: string; stderr: string; capped: boolean }

export function previewCommandOutput(stdout: string, stderr: string, stdoutLimit: number, stderrLimit: number, captureCapped = false) {
  const clipped = stdout.length > stdoutLimit || stderr.length > stderrLimit
  const log: CommandLog | undefined = clipped && !captureCapped ? {
    stdout: headAndTail(stdout,storedLimit),
    stderr: headAndTail(stderr,storedLimit),
    capped: stdout.length > storedLimit || stderr.length > storedLimit,
  } : undefined
  return {
    stdout: headAndTail(stdout,stdoutLimit),
    stderr: headAndTail(stderr,stderrLimit),
    truncated: clipped || captureCapped,
    log,
  }
}
