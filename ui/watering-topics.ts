const plain = (text: string) =>
  text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/\*\*|__|[`*]/g, '')
    .trim()

/** The opening line of a message: enough whole sentences to recognise it by, without the greeting. */
export function headline(text: string, greeted = '') {
  const lines = plain(text)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
  let first = lines[0] ?? ''
  if (greeted && first.toLowerCase().startsWith(greeted.toLowerCase())) {
    const rest = first.slice(greeted.length).match(/^(?:,|:|\s+[—–-])\s*(\S.*)$/)?.[1]
    if (rest) first = rest.charAt(0).toUpperCase() + rest.slice(1)
  }
  let title = ''
  for (const sentence of first.split(/(?<=[.?!])\s+/)) {
    if (title.length >= 32) break
    title = title ? title + ' ' + sentence : sentence
  }
  return title.length > 140 ? title.slice(0, 139).trimEnd() + '…' : title
}

export type TopicState = 'you' | 'active' | 'done' | 'stopped' | 'talk'
type Topic = { request: string; state?: string; work?: { status?: unknown } }

/** What a topic is waiting for. Only `you` asks something of the owner. */
export function topicState(post: Topic, decisions: readonly string[] = []): TopicState {
  const status = post.work?.status
  if (post.state === 'failed' || status === 'waiting on the owner' || decisions.includes(post.request)) return 'you'
  if (post.state === 'waiting' || status === 'waiting to start' || status === 'in progress') return 'active'
  return status === 'done' || status === 'stopped' ? status : 'talk'
}

/** Newest first, with anything waiting on the owner above work in progress and the rest. */
export function topicGroups<T extends Topic>(posts: readonly T[], decisions: readonly string[] = []) {
  const newest = [...posts].reverse().map((post) => ({ post, state: topicState(post, decisions) }))
  return [
    { label: 'Needs you', topics: newest.filter(({ state }) => state === 'you') },
    { label: 'In progress', topics: newest.filter(({ state }) => state === 'active') },
    { label: 'Earlier', topics: newest.filter(({ state }) => state !== 'you' && state !== 'active') },
  ].filter(({ topics }) => topics.length)
}
