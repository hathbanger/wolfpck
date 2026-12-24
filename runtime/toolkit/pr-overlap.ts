import { KitError, type Row } from './contracts.ts'

export type KnownPull = { number: number; title: string; url: string; open: boolean; branch: string; files: string[] }

const noise =
  /^(?:\.changeset\/|docs\/|(?:[^/]+\/)*package(?:-lock)?\.json$|(?:[^/]+\/)*(?:pnpm-lock\.yaml|yarn\.lock|CHANGELOG\.md|CONTRIBUTING\.md|README\.md)$)/
const filler = new Set(
  'the and for with when from its not after before over out one each their they that this let make keep show fix add use using instead than what where how who all any your you into only'.split(
    ' ',
  ),
)
const words = (title: string) =>
  new Set(
    (title.toLowerCase().match(/[a-z]{3,}/g) ?? [])
      .filter((word) => !filler.has(word))
      .map((word) => word.replace(/(?:ing|ed|es|s)$/, '')),
  )
const sources = (files: string[]) => new Set(files.filter((file) => !noise.test(file)))

function rarity(sets: Set<string>[]) {
  const seen = new Map<string, number>()
  for (const set of sets) for (const item of set) seen.set(item, (seen.get(item) ?? 0) + 1)
  return (item: string) => Math.log((sets.length + 1) / (seen.get(item) ?? 1))
}
const total = (items: Iterable<string>, weight: (item: string) => number) =>
  [...items].reduce((sum, item) => sum + weight(item), 0)

// A file every change touches says little, and so does a common word. Both have to match for two pull
// requests to look like the same work: on 387 real ones this asked about 1 in 20 and caught the repeats.
export function overlappingPulls(title: string, files: string[], known: KnownPull[]) {
  const mine = { files: sources(files), words: words(title) }
  const others = known.map((pull) => ({ pull, files: sources(pull.files), words: words(pull.title) }))
  const file = rarity([mine.files, ...others.map((other) => other.files)])
  const word = rarity([mine.words, ...others.map((other) => other.words)])
  return others
    .filter(({ pull, files, words }) => {
      if (!pull.open || !files.size || !mine.files.size) return false
      const sharedFiles = total(mine.files.intersection(files), file)
      const smaller = Math.min(total(mine.files, file), total(files, file))
      const sharedWords = total(mine.words.intersection(words), word)
      const allWords = total(mine.words.union(words), word)
      return smaller > 0 && allWords > 0 && sharedFiles / smaller >= 0.3 && sharedWords / allWords >= 0.15
    })
    .map(({ pull }) => pull)
}

const query = `query($o:String!,$r:String!){repository(owner:$o,name:$r){
  recent:pullRequests(last:100){nodes{...pull}} open:pullRequests(last:60,states:OPEN){nodes{...pull}}}}
  fragment pull on PullRequest{number title url state headRefName files(first:60){nodes{path}}}`

export async function knownPulls(
  repo: string,
  graphql: (query: string, owner: string, name: string) => Promise<Row>,
): Promise<KnownPull[]> {
  const [owner, name] = repo.split('/')
  const repository = (await graphql(query, owner, name)).data?.repository
  const nodes: Row[] = [...(repository?.recent?.nodes ?? []), ...(repository?.open?.nodes ?? [])]
  return [...new Map(nodes.map((node) => [node.number, node])).values()].map((node) => ({
    number: node.number,
    title: String(node.title),
    url: String(node.url),
    open: node.state === 'OPEN',
    branch: String(node.headRefName),
    files: (node.files?.nodes ?? []).map((file: Row) => String(file.path)),
  }))
}

export function assertSeparateWork(o: {
  title: string
  files: string[]
  branch: string
  known: KnownPull[]
  sameJob: string[]
  separateFrom?: number[]
}) {
  const open = o.known.filter((pull) => pull.open && pull.branch !== o.branch && !o.separateFrom?.includes(pull.number))
  const mine = open.filter((pull) => o.sameJob.includes(pull.url.toLowerCase()))
  const list = (pulls: KnownPull[]) => pulls.map((pull) => pull.url + ' “' + pull.title.slice(0, 120) + '”').join(', ')
  const again = (pulls: KnownPull[]) =>
    'If this really is separate work, open it again with separateFrom=[' +
    pulls.map((pull) => pull.number).join(',') +
    '].'
  if (mine.length)
    throw new KitError(
      'conflict',
      'This job already has an open pull request: ' +
        list(mine) +
        '. Add this change to it with action=update and its URL as target. ' +
        again(mine),
    )
  const alike = overlappingPulls(
    o.title,
    o.files,
    o.known.filter((pull) => open.includes(pull) || !pull.open),
  )
  if (alike.length)
    throw new KitError(
      'conflict',
      'An open pull request looks like the same work: ' +
        list(alike) +
        '. Read it first. If it covers this, add what is missing to it with ' +
        'action=update, or stop and say which pull request has it. ' +
        again(alike),
    )
}
