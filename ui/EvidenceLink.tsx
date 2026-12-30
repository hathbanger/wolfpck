import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  CircleDot,
  CircleCheck,
  GitPullRequest,
  GitMerge,
  GitPullRequestClosed,
} from 'lucide-react'
import { api } from './cards'
import { githubItemLink, sentryItemLink } from '../runtime/toolkit/evidence-url'
import { displayTime } from './display-time'
export const OpenItemContext = createContext<((url: string) => void) | null>(null)

type Status = { state: string; checked: number; kind?: string }
const queues = new Map<string, Map<string, Array<(s: Status) => void>>>()
async function flush(pack: string) {
  const queue = queues.get(pack)
  if (!queue) return
  const batch = [...queue.entries()].slice(0, 32)
  for (const [key] of batch) queue.delete(key)
  if (queue.size) setTimeout(() => void flush(pack), 1500)
  else queues.delete(pack)
  const states = await api
    .command('githubLinkStates', { pack, urls: batch.map(([url]) => url) })
    .catch(() => ({}))
  for (const [url, list] of batch)
    for (const resolve of list)
      resolve(states[url] ?? { state: 'Unavailable', checked: Date.now() })
}
function read(pack: string, url: string) {
  return new Promise<Status>((resolve) => {
    if (!queues.has(pack)) {
      queues.set(pack, new Map())
      setTimeout(() => void flush(pack), 180)
    }
    const queue = queues.get(pack)!
    queue.set(url, [...(queue.get(url) ?? []), resolve])
  })
}
export function EvidenceLink({
  pack,
  url,
  children,
  open,
  className,
}: {
  className?: string
  pack: string
  url: string
  children: ReactNode
  open: () => void
}) {
  const openItem = useContext(OpenItemContext)
  const inline = openItem && (githubItemLink(url) || sentryItemLink(url))
  const ref = useRef<HTMLAnchorElement>(null)
  const item = githubItemLink(url),
    canonical = item?.url
  const [state, set] = useState<Status>()
  useEffect(() => {
    if (!canonical || !ref.current) return
    let live = true,
      visible = false,
      loading = false,
      timer: ReturnType<typeof setTimeout>,
      last: Status | undefined,
      asked = 0
    const update = async () => {
      if (!live || !visible || loading) return
      const next = last
        ? asked + (last.state === 'Unavailable' ? 120000 : ['Open', 'Draft'].includes(last.state) ? 60000 : 600000) - Date.now()
        : 0
      if (next > 0) {
        clearTimeout(timer)
        timer = setTimeout(update, next + 20)
        return
      }
      loading = true
      asked = Date.now()
      last = await read(pack, canonical)
      loading = false
      if (live) {
        set(last)
        update()
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      if (visible) void update()
      else clearTimeout(timer)
    })
    observer.observe(ref.current)
    return () => {
      live = false
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [pack, canonical])
  const kind = state?.kind ?? item?.kind
  const Icon =
    kind === 'PR'
      ? state?.state === 'Merged'
        ? GitMerge
        : state?.state === 'Closed'
          ? GitPullRequestClosed
          : GitPullRequest
      : state?.state === 'Closed'
        ? CircleCheck
        : CircleDot
  const known = state && state.state !== 'Unavailable'
  const title = item
    ? kind +
      ' · ' +
      (known
        ? 'Currently ' + state.state.toLowerCase() + ' on GitHub · Checked ' + displayTime(state.checked)
        : state
          ? 'Live status unavailable'
          : 'Checking status') +
      ' · ' +
      url
    : url
  return (
    <a
      className={className}
      ref={ref}
      href={url}
      title={inline ? 'Open inline · '+title : title}
      onClick={(e) => {
        e.preventDefault()
        if (inline && !e.metaKey && !e.ctrlKey && !e.shiftKey) openItem(url)
        else open()
      }}
    >
      {item && (
        <Icon
          className="github-link-icon"
          aria-label={kind === 'PR' ? 'Pull request' : 'Issue'}
        />
      )}{' '}
      {children}
      {item && known && (
        <small className="github-state" data-state={state.state}>
          {state.state}
        </small>
      )}
    </a>
  )
}
