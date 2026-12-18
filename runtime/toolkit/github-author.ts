// GraphQL identifies Apps as Bot actors. REST appends "[bot]" to their login.
export function githubAuthor(actor?: { login?: string; __typename?: string; type?: string } | null) {
  if (!actor?.login) return null
  const type = actor.__typename || actor.type || 'Unknown'
  return { login: type === 'Bot' ? actor.login.replace(/\[bot\]$/i, '') : actor.login, type }
}

export const githubAuthorPattern = /^@?(?:app\/[a-z0-9][a-z0-9_-]*|[a-z0-9][a-z0-9_-]*(?:\[bot\])?)$/i

export function githubAuthorFilter(value: string) {
  if (!githubAuthorPattern.test(value)) throw Error('Invalid GitHub author.')
  const login = value.replace(/^@/, '').toLowerCase()
  if (login === 'dependabot') return 'app/dependabot'
  if (login.endsWith('[bot]')) return 'app/' + login.slice(0, -5)
  return login
}
