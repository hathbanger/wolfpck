import type { Nodes } from 'mdast'
import { scrub } from '../runtime/credential-redaction.ts'
import { connectorMarkdown } from '../runtime/connector-markdown.ts'

// Navigation is opt-in. The runtime applies stricter public HTTPS checks for metadata requests.
export function chatWebUrl(value: string) {
  if (!/^https?:\/\//i.test(value) || /[\\\p{Cc}]/u.test(value)) return
  const url = URL.parse(value)
  if (!url || url.username || url.password) return
  return url.href
}

/** Use the same Markdown rules as chat, including tables, reference links and balanced parentheses. */
export function previewLinks(text: string, limit = 3) {
  if (!/https:\/\//i.test(text)) return []
  const { children, urlFor } = connectorMarkdown(text)
  const links = new Map<string, string>()
  function visit(nodes: Nodes[]) {
    for (const node of nodes) {
      if (links.size >= limit) return
      if (node.type === 'link' || node.type === 'linkReference') {
        const href = urlFor(node)
        if (!href || href.length > 2000) continue
        const url = new URL(href)
        if (url.protocol !== 'https:' || url.port || !url.hostname.includes('.') || /^[\d.]+$/.test(url.hostname))
          continue
        url.hash = ''
        // A sign-in link may consume a code just by fetching it. Leave those links clickable in the text.
        if (
          scrub(url.href) !== url.href ||
          /\/(?:unsubscribe|reset(?:-password)?|magic-link)(?:\/|$)/i.test(url.pathname) ||
          [...url.searchParams.keys()].some((key) =>
            /(?:token|signature)$|^(?:code|oobcode|otp|ticket|key|sig|unsubscribe)$/i.test(key),
          )
        )
          continue
        if (!links.has(url.href)) links.set(url.href, href)
      } else if ('children' in node) visit(node.children)
    }
  }
  visit(children)
  return [...links.values()]
}

export function firstLink(text: string) {
  return previewLinks(text, 1)[0]
}
