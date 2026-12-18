import { skillCatalog } from './workshop/skills.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'

const publishers = [
  { repo: 'openai/skills', directory: 'skills/.curated' },
  { repo: 'anthropics/skills', directory: 'skills' },
  { repo: 'cloudflare/skills', directory: 'skills' },
] as const

type Publisher = (typeof publishers)[number]
type Candidate = { repo: string; path: string; name: string; url: string }
type Lookup = (url: URL, signal: AbortSignal) => Promise<unknown>
const catalogue = new Map<string, { expires: number; items: Candidate[] }>()
const descriptions = new Map<string, { expires: number; value: string }>()
const timeout = 5500
const namePattern = /^[a-z0-9][a-z0-9-]{1,75}$/i

async function github(url: URL, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    redirect: 'error',
    headers: { accept: 'application/vnd.github+json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
  })
  if (!response.ok)
    throw Error('Public skill catalogue returned HTTP ' + response.status)
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of response.body ?? []) {
    bytes += chunk.byteLength
    if (bytes > 256000) throw Error('Public catalogue response is too large.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

const endpoint = (repo: string, path: string) =>
  new URL('https://api.github.com/repos/' + repo + '/contents/' + path)

async function listPublisher(
  publisher: Publisher,
  signal: AbortSignal,
  lookup: Lookup,
  cache: boolean,
) {
  const saved = cache && catalogue.get(publisher.repo)
  if (saved && saved.expires > Date.now()) return saved.items
  const entries = await lookup(
    endpoint(publisher.repo, publisher.directory),
    signal,
  )
  if (!Array.isArray(entries))
    throw Error('Public skill catalogue unavailable.')
  const items: Candidate[] = []
  for (const item of entries) {
    if (
      item?.type !== 'dir' ||
      typeof item.name !== 'string' ||
      !namePattern.test(item.name)
    )
      continue
    const path = publisher.directory + '/' + item.name
    const url = new URL(String(item.html_url ?? ''), 'https://github.com')
    if (
      url.origin !== 'https://github.com' ||
      !url.pathname.startsWith('/' + publisher.repo + '/tree/') ||
      !url.pathname.endsWith('/' + path)
    )
      continue
    items.push({
      repo: publisher.repo,
      path,
      name: item.name.toLowerCase(),
      url: url.toString(),
    })
  }
  if (cache)
    catalogue.set(publisher.repo, { expires: Date.now() + 30 * 60000, items })
  return items
}

async function describe(
  candidate: Candidate,
  signal: AbortSignal,
  lookup: Lookup,
  cache: boolean,
) {
  const saved = cache && descriptions.get(candidate.url)
  if (saved && saved.expires > Date.now()) return saved.value
  const data = await lookup(
    endpoint(candidate.repo, candidate.path + '/SKILL.md'),
    signal,
  )
  if (
    !data ||
    typeof data !== 'object' ||
    !('content' in data) ||
    typeof data.content !== 'string' ||
    !('encoding' in data) ||
    data.encoding !== 'base64'
  )
    return ''
  const markdown = Buffer.from(data.content, 'base64').toString('utf8')
  // Read the publisher's description only. Do not send the skill's instructions
  // or supporting scripts to the model as part of discovery.
  const frontMatter =
    /^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n/.exec(markdown)?.[1] ?? ''
  const field =
    /^description:\s*([^\n].*)$/m.exec(frontMatter)?.[1]?.trim() ?? ''
  const value =
    field === '|' || field === '>' || !field
      ? ''
      : scrub(field)
          .replace(/^["']|["']$/g, '')
          .slice(0, 400)
  if (cache)
    descriptions.set(candidate.url, { expires: Date.now() + 30 * 60000, value })
  return value
}

export async function discoverPublicPackSkills(
  p: Pack,
  member: string,
  topic: string,
  signal: AbortSignal,
  lookup: Lookup = github,
) {
  const terms = new Set(
    topic
      .toLowerCase()
      .match(/[a-z0-9]{3,}/g)
      ?.filter(
        (word) =>
          ![
            'the',
            'and',
            'for',
            'with',
            'skill',
            'skills',
            'our',
            'pack',
          ].includes(word),
      ) ?? [],
  )
  const installed = skillCatalog(p, member, [member]).map(
    ({ name, scope, version }) => ({ name, scope, version }),
  )
  const settled = await Promise.allSettled(
    publishers.map((publisher) =>
      listPublisher(publisher, signal, lookup, lookup === github),
    ),
  )
  signal.throwIfAborted()
  const used = new Set(installed.map((item) => item.name.toLowerCase()))
  const ranked = new Map<string, { candidate: Candidate; score: number }>()
  for (const result of settled) {
    if (result.status !== 'fulfilled') continue
    for (const candidate of result.value) {
      if (
        used.has(candidate.name) ||
        /(?:exploit|offensive|phishing|red-team|malware|vulnerability|penetration)/i.test(
          candidate.name,
        )
      )
        continue
      const score = [...terms].filter((term) =>
        candidate.name.includes(term),
      ).length
      if ((score || !terms.size) && !ranked.has(candidate.name))
        ranked.set(candidate.name, { candidate, score })
    }
  }
  const shortlist = [...ranked.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
  const candidates = await Promise.all(
    shortlist.map(async ({ candidate }) => ({
      name: candidate.name,
      source: candidate.url,
      publisher: candidate.repo,
      description: await describe(
        candidate,
        signal,
        lookup,
        lookup === github,
      ).catch(() => ''),
    })),
  )
  signal.throwIfAborted()
  return {
    installed,
    candidates,
    unavailable: publishers
      .filter((_, i) => settled[i].status === 'rejected')
      .map((publisher) => publisher.repo),
  }
}
