import { defineExtension, KitError, z, type ToolContext } from 'wolfpack/extension'

export const summaryLimit = 600

export function fitSummary(lines: string[], max = summaryLimit) {
  const cut = (text: string, room: number) => {
    let out = ''
    for (const ch of text) {
      if (out.length + ch.length > room - 1) return out.trimEnd() + '…'
      out += ch
    }
    return out
  }
  let out = ''
  for (let i = 0; i < lines.length; i++) {
    const rest = lines.length - i - 1
    const tail = rest ? `\n…${rest} more in data.` : ''
    const next = out ? out + '\n' + lines[i] : lines[i]
    if (next.length + tail.length <= max) { out = next; continue }
    const more = `\n…${lines.length - i} more in data.`
    if (out && out.length + more.length <= max) return out + more
    return cut(next, max)
  }
  return out
}

const api = 'https://hn.algolia.com/api/v1'
const discussionUrl = (id: string | number) => `https://news.ycombinator.com/item?id=${id}`

type Hit = {
  objectID: string
  title?: string | null
  url?: string | null
  points?: number | null
  num_comments?: number | null
  author?: string | null
  created_at_i?: number | null
  comment_text?: string | null
  story_title?: string | null
  story_id?: number | null
}

type Item = {
  id: number
  type?: string | null
  title?: string | null
  url?: string | null
  text?: string | null
  author?: string | null
  points?: number | null
  created_at_i?: number | null
  children?: Item[] | null
}

const story = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  discussion: z.string(),
  domain: z.string(),
  points: z.number(),
  comments: z.number(),
  author: z.string(),
  postedAt: z.string(),
  age: z.string(),
  whyItMatters: z.string(),
})

const comment = z.object({
  id: z.string(),
  author: z.string(),
  text: z.string(),
  age: z.string(),
  link: z.string(),
  storyTitle: z.string(),
  storyLink: z.string(),
})

const threadComment = z.object({
  id: z.string(),
  author: z.string(),
  text: z.string(),
  replies: z.number(),
  age: z.string(),
  link: z.string(),
})

export function topicsFrom(given: unknown, setting: unknown) {
  const raw = Array.isArray(given) && given.length ? given.map(String) : String(setting ?? '').split(',')
  const topics = [...new Set(raw.map(t => t.trim()).filter(Boolean))].slice(0, 8)
  if (!topics.length) throw new KitError('setup_required', 'Name one or more topics, or set default topics in the hn-radar settings.')
  return topics
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function plainText(html: string | null | undefined) {
  return String(html ?? '')
    .replace(/<p>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
      if (code[0] === '#') {
        const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole
      }
      return entities[code.toLowerCase()] ?? whole
    })
    .replace(/\s+/g, ' ')
    .trim()
}

export function clip(text: string, max: number) {
  return text.length <= max ? text : text.slice(0, max - 1).trimEnd() + '…'
}

export function age(seconds: number, now: number) {
  const s = Math.max(0, now - seconds)
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`
  if (s < 86400) return `${Math.round(s / 3600)}h`
  if (s < 86400 * 60) return `${Math.round(s / 86400)}d`
  return `${Math.round(s / (86400 * 30))}mo`
}

const kinds: [RegExp, string][] = [
  [/^show hn\b/i, 'Launch'],
  [/^ask hn\b/i, 'Community question'],
  [/^tell hn\b/i, 'Community note'],
  [/\b(cve-\d|vulnerab\w*|exploit\w*|breach\w*|security|malware|backdoor\w*|leak(?:ed|s)?|zero-day)\b/i, 'Security'],
  [/\b(outage|down|incident|postmortem|post-mortem)\b/i, 'Incident'],
  [/\b(acquir\w*|raises|funding|ipo|layoffs?|lawsuit|sues|antitrust|fined)\b/i, 'Business'],
  [/\b(arxiv|researchers?|study|studies|benchmark\w*)\b|\[pdf\]|^paper:/i, 'Research'],
  [/\b(releas\w*|launch\w*|announc\w*|introducing|now available|open[- ]sourc\w*|v?\d+\.\d+(?:\.\d+)?)\b/i, 'Release'],
]

export function kindOf(title: string) {
  return kinds.find(([pattern]) => pattern.test(title))?.[1] ?? 'Discussion'
}

export function whyItMatters(title: string, points: number, comments: number, postedAt: number, now: number) {
  const hours = Math.max(1, (now - postedAt) / 3600)
  const heat = comments >= 100 && comments > points ? 'contested, more comments than points'
    : points >= 500 ? 'a front-page hit'
    : points / hours >= 20 ? 'climbing fast'
    : comments >= 50 ? 'an active debate'
    : 'modest traction'
  return `${kindOf(title)}, ${heat}: ${points} points and ${comments} comments in ${age(postedAt, now)}.`
}

function domainOf(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return 'news.ycombinator.com' }
}

export function toStory(hit: Hit, now: number): z.infer<typeof story> {
  const title = plainText(hit.title) || '(untitled)'
  const points = hit.points ?? 0
  const comments = hit.num_comments ?? 0
  const postedAt = hit.created_at_i ?? now
  const url = hit.url || discussionUrl(hit.objectID)
  return {
    id: hit.objectID,
    title,
    url,
    discussion: discussionUrl(hit.objectID),
    domain: domainOf(url),
    points,
    comments,
    author: hit.author ?? '',
    postedAt: new Date(postedAt * 1000).toISOString(),
    age: age(postedAt, now),
    whyItMatters: whyItMatters(title, points, comments, postedAt, now),
  }
}

export function toComment(hit: Hit, now: number): z.infer<typeof comment> {
  return {
    id: hit.objectID,
    author: hit.author ?? '',
    text: clip(plainText(hit.comment_text), 280),
    age: age(hit.created_at_i ?? now, now),
    link: discussionUrl(hit.objectID),
    storyTitle: plainText(hit.story_title),
    storyLink: hit.story_id ? discussionUrl(hit.story_id) : '',
  }
}

export function countReplies(item: Item): number {
  return (item.children ?? []).reduce((n, child) => n + (child.text ? 1 : 0) + countReplies(child), 0)
}

async function getJson(ctx: ToolContext, url: string) {
  let res: Response
  try {
    res = await ctx.fetch(url, { signal: ctx.signal, headers: { accept: 'application/json' } })
  } catch (error) {
    if (ctx.signal?.aborted) throw new KitError('failed', 'Hacker News search timed out.')
    throw new KitError('failed', `Could not reach hn.algolia.com: ${(error as Error).message}`)
  }
  if (res.status === 404) return undefined
  if (res.status === 429) throw new KitError('failed', 'hn.algolia.com is rate limiting requests. Try again in a minute.')
  if (!res.ok) throw new KitError('failed', `hn.algolia.com answered HTTP ${res.status}.`)
  try { return await res.json() } catch { throw new KitError('failed', 'hn.algolia.com returned a response that is not JSON.') }
}

function searchUrl(endpoint: string, params: Record<string, string>) {
  return `${api}/${endpoint}?${new URLSearchParams(params)}`
}

export function itemId(input: string) {
  const match = /(?:^|[?&]id=)(\d{1,12})$/.exec(input.trim())
  if (!match) throw new KitError('failed', `"${input}" is not a Hacker News item id or news.ycombinator.com/item?id= link.`)
  return match[1]
}

export default defineExtension({
  tools: {
    'hn-radar.search': {
      group: 'Research', label: 'Hacker News radar', verb: 'read',
      description: 'What is Hacker News saying about a topic? Searches recent stories and comments for one or more topics (or the default topics in settings) and returns the top stories with links, points, comment counts, ages and a one-line why-it-matters, plus recent comments that mention the topic.',
      search: ['hacker news', 'hn', 'what is the internet saying', 'tech news', 'community sentiment', 'trending'],
      input: {
        topics: z.array(z.string().trim().min(1).max(100)).max(8).optional(),
        days: z.number().int().min(1).max(365).default(7),
        minPoints: z.number().int().min(0).max(5000).default(20),
        limit: z.number().int().min(1).max(20).default(5),
        comments: z.number().int().min(0).max(20).default(3),
        sort: z.enum(['top', 'recent']).default('top'),
      },
      output: z.object({
        since: z.string(),
        days: z.number(),
        minPoints: z.number(),
        topics: z.array(z.object({ topic: z.string(), stories: z.array(story), comments: z.array(comment) })),
      }),
      run: async (args, ctx) => {
        const topics = topicsFrom(args.topics, ctx.settings.topics)
        const days = Number(args.days ?? 7)
        const minPoints = Number(args.minPoints ?? 20)
        const limit = Number(args.limit ?? 5)
        const commentLimit = Number(args.comments ?? 3)
        const recent = args.sort === 'recent'
        const now = Math.floor(Date.now() / 1000)
        const since = now - days * 86400
        const results = await Promise.all(topics.map(async topic => {
          const [storyPage, commentPage] = await Promise.all([
            getJson(ctx, searchUrl(recent ? 'search_by_date' : 'search', {
              query: topic, tags: 'story', numericFilters: `created_at_i>${since},points>=${minPoints}`, hitsPerPage: String(recent ? limit : Math.min(50, limit * 3)),
            })),
            commentLimit ? getJson(ctx, searchUrl('search', {
              query: topic, tags: 'comment', numericFilters: `created_at_i>${since}`, hitsPerPage: String(commentLimit),
            })) : undefined,
          ])
          const stories = ((storyPage?.hits ?? []) as Hit[]).map(h => toStory(h, now))
          if (!recent) stories.sort((a, b) => b.points - a.points)
          const comments = ((commentPage?.hits ?? []) as Hit[]).map(h => toComment(h, now)).filter(c => c.text)
          return { topic, stories: stories.slice(0, limit), comments }
        }))
        ctx.access()
        const lines = results.map(r => {
          const top = r.stories[0]
          return top
            ? `"${r.topic}": ${r.stories.length} ${r.stories.length === 1 ? 'story' : 'stories'}, top "${top.title}" (${top.points} points, ${top.comments} comments, ${top.age} ago) ${top.discussion}`
            : `"${r.topic}": no stories with at least ${minPoints} points in the last ${days} days.`
        })
        return {
          summary: fitSummary([`Hacker News, last ${days} days:`, ...lines]),
          data: { since: new Date(since * 1000).toISOString(), days, minPoints, topics: results },
          provenance: results.flatMap(r => r.stories.slice(0, 1).map(s => s.discussion)),
        }
      },
    },
    'hn-radar.thread': {
      group: 'Research', label: 'Hacker News thread', verb: 'read',
      description: 'Read the discussion under one Hacker News story: title, link, points and the most-replied top-level comments. Pass the story id or its news.ycombinator.com link, for example from hn-radar.search.',
      search: ['hacker news comments', 'hn thread', 'hn discussion'],
      input: {
        id: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(30).default(8),
      },
      output: z.object({
        id: z.string(),
        title: z.string(),
        url: z.string(),
        discussion: z.string(),
        points: z.number(),
        comments: z.number(),
        age: z.string(),
        topComments: z.array(threadComment),
      }),
      run: async (args, ctx) => {
        const id = itemId(String(args.id))
        const item = await getJson(ctx, `${api}/items/${id}`) as Item | undefined
        if (!item) throw new KitError('failed', `Hacker News has no item ${id}.`)
        const now = Math.floor(Date.now() / 1000)
        const title = plainText(item.title) || clip(plainText(item.text), 80) || '(untitled)'
        const top = (item.children ?? [])
          .filter(child => child.text)
          .map(child => ({
            id: String(child.id),
            author: child.author ?? '',
            text: clip(plainText(child.text), 400),
            replies: countReplies(child),
            age: age(child.created_at_i ?? now, now),
            link: discussionUrl(child.id),
          }))
          .sort((a, b) => b.replies - a.replies)
          .slice(0, Number(args.limit ?? 8))
        ctx.access()
        const data = {
          id,
          title,
          url: item.url || discussionUrl(id),
          discussion: discussionUrl(id),
          points: item.points ?? 0,
          comments: countReplies(item),
          age: age(item.created_at_i ?? now, now),
          topComments: top,
        }
        const lead = top[0] ? ` Most-replied: ${top[0].author} (${top[0].replies} replies): "${clip(top[0].text, 160)}"` : ' No comments yet.'
        return {
          summary: fitSummary([`"${title}": ${data.points} points, ${data.comments} comments, ${data.age} old. ${data.discussion}${lead}`]),
          data,
          provenance: [data.discussion],
        }
      },
    },
  },
})
