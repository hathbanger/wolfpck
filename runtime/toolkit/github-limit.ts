import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { KitError } from './contracts.ts'

const exec = promisify(execFile)

/** GitHub answers 403 both for missing access and for a spent request allowance. Only the text tells them apart. */
export function spentGithubLimit(error: unknown) {
  return /rate limit|abuse detection/i.test(String((error as { stderr?: string } | undefined)?.stderr ?? ''))
}

const resets = new Map<string, { at: number; until: number | undefined }>()

async function resetTime(gh: string, env: NodeJS.ProcessEnv) {
  const account = env.GH_CONFIG_DIR ?? ''
  const known = resets.get(account)
  if (known && Date.now() - known.at < 60_000) return known.until
  // This endpoint is free: it doesn't count against the allowance it reports.
  const until = await exec(gh, ['api', '--hostname', 'github.com', 'rate_limit'], {
    cwd: '/',
    env,
    timeout: 5000,
    maxBuffer: 100_000,
  })
    .then(({ stdout }) => {
      const { core, graphql } = JSON.parse(stdout).resources
      const spent = [core, graphql].filter((limit) => limit?.remaining === 0).map((limit) => Number(limit.reset) * 1000)
      return spent.length ? Math.max(...spent) : undefined
    })
    .catch(() => undefined)
  resets.set(account, { at: Date.now(), until })
  return until
}

export async function githubLimitError(gh: string, env: NodeJS.ProcessEnv) {
  const until = await resetTime(gh, env)
  const wait = until ? Math.max(1, Math.ceil((until - Date.now()) / 60_000)) : undefined
  return new KitError(
    'limited',
    'GitHub is temporarily refusing requests because the connected account reached its request limit. ' +
      (wait ? `It resets in about ${wait} minute${wait === 1 ? '' : 's'}. ` : 'Wait a few minutes. ') +
      'This is not a permission problem. Continue work that does not need GitHub, then retry.',
  )
}
