import type { Pack } from './store.ts'

export type Merged = ReadonlySet<string>

/** Pull requests a question names, as owner/repo#number. A bare number needs exactly one repository in the same text. */
export function namedPullRequests(text: string) {
  const linked = [...text.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/giu)].map((match) =>
    `${match[1]}#${match[2]}`.toLowerCase(),
  )
  const repositories = new Set([
    ...linked.map((ref) => ref.split('#')[0]),
    ...[...text.replace(/https?:\/\/\S+/gu, ' ').matchAll(/(?:^|[\s(])([\w.-]+\/[\w.-]*\w)(?=$|[\s),.?!:;])/gu)].map(
      (match) => match[1].toLowerCase(),
    ),
  ])
  const numbers = [...text.matchAll(/(?:^|[\s(,])#(\d+)\b/gu)].map((match) => match[1])
  if (repositories.size !== 1)
    return numbers.some((number) => !linked.some((ref) => ref.endsWith('#' + number))) ? [] : [...new Set(linked)]
  const [repository] = repositories
  return [...new Set([...linked, ...numbers.map((number) => `${repository}#${number}`)])]
}

export function pullRequestsAsked(text: string, context?: string | null) {
  const named = namedPullRequests(text)
  if (named.length) return named
  const numbers = new Set([...text.matchAll(/#(\d+)\b/gu)].map((match) => match[1]))
  const linked = namedPullRequests(
    (context ?? '').match(/https:\/\/github\.com\/\S+\/pull\/\d+/gu)?.join('\n') ?? '',
  ).filter((ref) => numbers.has(ref.split('#')[1]))
  return linked.length === numbers.size ? linked : []
}
export const asksToMerge = (text: string) => /\bmerg(?:e|ing)\b/iu.test(text)

export function mergedPullRequests(packs: Pack[]): Merged {
  return new Set(
    packs.flatMap((p) =>
      p
        .rows(
          `select lower(repository)||'#'||number ref from github_watches
    where status='finished' and json_extract(snapshot,'$.state')='MERGED'`,
        )
        .map((row) => String(row.ref)),
    ),
  )
}

/** When Wolfpack saw each watched pull request merge. */
export function mergeTimes(packs: Pack[]) {
  return new Map(
    packs.flatMap((p) =>
      p
        .rows(
          `select lower(repository)||'#'||number ref,checked from github_watches
    where status='finished' and json_extract(snapshot,'$.state')='MERGED'`,
        )
        .map((row) => [String(row.ref), Number(row.checked ?? 0)] as const),
    ),
  )
}
