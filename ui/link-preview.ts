import type { Nodes } from 'mdast'
import { connectorMarkdown } from '../runtime/connector-markdown.ts'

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
