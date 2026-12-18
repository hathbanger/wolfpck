import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { userInfo } from 'node:os'

const names = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const

export const defaultCredentialFile = () => process.env.WOLFPACK_ANTHROPIC_ENV || join(userInfo().homedir, '.wolfpack', 'seat.env')

// Read only the Anthropic credential from an owner-only env file, so the desktop's embedded server can run the assistant and interviews without the desktop passing the key.
export function loadAnthropicCredential(file = defaultCredentialFile(), env: NodeJS.ProcessEnv = process.env): { source: string; name: string } | { skipped: string } {
  const present = names.find((n) => env[n])
  if (present) return { source: 'environment', name: present }
  let mode: number, uid: number
  try {
    ;({ mode, uid } = statSync(file))
  } catch {
    return { skipped: 'no credential file' }
  }
  if (uid !== process.getuid?.()) return { skipped: 'credential file is not owned by this user' }
  if (mode & 0o077) return { skipped: 'credential file is readable by other users; run chmod 600 on it' }
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN)\s*=\s*(.*?)\s*$/.exec(line)
    if (!m) continue
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2')
    if (!value) continue
    env[m[1]] = value
    return { source: file, name: m[1] }
  }
  return { skipped: 'credential file has no ANTHROPIC_API_KEY' }
}
