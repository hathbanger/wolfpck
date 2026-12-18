import type { Definition, Image, ImageReference, Link, LinkReference } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'

export function connectorMarkdown(markdown: string) {
  const { children } = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })
  const definitions = new Map<string, Definition>()
  for (const node of children) {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node)
  }
  return {
    children,
    urlFor(node: Link | LinkReference | Image | ImageReference) {
      const url = 'url' in node ? node.url : definitions.get(node.identifier)?.url
      if (!url || url.length > 3000 || !/^https?:\/\//i.test(url)) return
      const parsed = URL.parse(url)
      if (parsed && !parsed.username && !parsed.password && parsed.href.length <= 3000) return parsed.href
    },
  }
}
