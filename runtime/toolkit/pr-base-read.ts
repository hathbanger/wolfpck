import { KitError } from './contracts.ts'

export function baseReadFailure(error: unknown, repo: string, branch?: string) {
  if (error instanceof KitError) return error
  const target = branch ? `branch ${branch} in ${repo}` : `the default branch name for ${repo}`
  const diagnostic = (error as { stderr?: string } | null)?.stderr ?? ''
  const status = /\bHTTP (401|403|404)\b/.exec(diagnostic)?.[1]
  if (status === '401')
    return new KitError(
      'denied',
      `GitHub rejected authentication reading ${target} (HTTP 401). Ask the connector operator to verify the existing GitHub sign-in before retrying.`,
    )
  if (status === '403')
    return new KitError(
      'denied',
      `GitHub refused to read ${target} (HTTP 403). Ask the connector operator to verify this read with the same GitHub identity; changing the agent’s Wolfpack grant will not fix this response.`,
    )
  if (status === '404')
    return new KitError(
      'failed',
      `GitHub did not find ${target} (HTTP 404). Verify the name and that the same GitHub identity can see it before retrying; a private resource can also return 404.`,
    )
  return new KitError(
    'failed',
    `GitHub could not read ${target}. Verify the repository and branch with the same GitHub identity before retrying.`,
  )
}
