import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { limitInHeaders, noteGithubLimit, splitGithubResponse } from '../apps/github-read.ts'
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
  if (known && Date.now() - known.at < 60_000 && !(known.until && known.until <= Date.now())) return known.until
  // This endpoint is free: it doesn't count against the allowance it reports. GitHub counts one account's REST requests in
  // more than one place, and this shows only one of them, so the headers of the refusal itself go first.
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

/** The body of a REST answer read with --include. An answer that used up the budget says when it resets. */
export function githubBody(output: string, env: NodeJS.ProcessEnv) {
  const { headers, body } = splitGithubResponse(output)
  const until = limitInHeaders(headers)
  if (until) noteGithubLimit(until, env.GH_CONFIG_DIR)
  return body
}

/** Notes a refusal and returns when GitHub takes requests again, if it said so. */
async function refusedUntil(gh: string, env: NodeJS.ProcessEnv, error?: unknown) {
  const { headers } = splitGithubResponse(String((error as { stdout?: string } | undefined)?.stdout ?? ''))
  const until = limitInHeaders(headers) ?? (await resetTime(gh, env))
  // For a refusal without a time, GitHub's own rule is to wait at least a minute.
  const again = until ?? Date.now() + 60_000
  noteGithubLimit(again, env.GH_CONFIG_DIR)
  return { until, again }
}

/** For a request whose failure is reported in other words. */
export async function noteRefusal(gh: string, env: NodeJS.ProcessEnv, error: unknown) {
  if (spentGithubLimit(error)) return (await refusedUntil(gh, env, error)).again
}

export async function githubLimitError(gh: string, env: NodeJS.ProcessEnv, error?: unknown) {
  const { until, again } = await refusedUntil(gh, env, error)
  const wait = until ? Math.max(1, Math.ceil((until - Date.now()) / 60_000)) : undefined
  const limit = new KitError(
    'limited',
    'GitHub is temporarily refusing requests because the connected account reached its request limit. ' +
      (wait ? `It resets in about ${wait} minute${wait === 1 ? '' : 's'}. ` : 'Wait a few minutes. ') +
      'This is not a permission problem. Continue work that does not need GitHub, then retry.',
  )
  return Object.assign(limit, { githubLimit: again })
}
