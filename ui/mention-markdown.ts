import type { PhrasingContent, Parent, Root, RootContent } from 'mdast'
import { mentionEnd, type AgentMention } from '../runtime/mention-text.ts'

// Mark confirmed tags by their saved position. Matching text without a tag stays ordinary text.
export function markMentions(mentions: readonly AgentMention[]) {
  return () => (tree: Root) => {
    const walk = (parent: Parent) => {
      parent.children = parent.children.flatMap((child): RootContent[] => {
        if (child.type !== 'text') {
          if ('children' in child && child.type !== 'link' && child.type !== 'linkReference') walk(child)
          return [child]
        }
        const from = child.position?.start.offset
        const to = child.position?.end.offset
        // Escapes and entities shift positions, so leave those runs as text.
        if (from === undefined || to === undefined || to - from !== child.value.length) return [child]
        const parts: PhrasingContent[] = []
        let offset = 0
        for (const mention of mentions) {
          const start = mention.start - from
          const end = mentionEnd(mention) - from
          if (start < offset || end > child.value.length) continue
          const label = child.value.slice(start, end)
          if (label !== '@' + mention.name) continue
          if (start > offset) parts.push({ type: 'text', value: child.value.slice(offset, start) })
          parts.push({
            type: 'emphasis',
            data: { hName: 'span', hProperties: { className: ['agent-tag'], title: 'Tagged agent' } },
            children: [{ type: 'text', value: label }],
          })
          offset = end
        }
        if (!parts.length) return [child]
        if (offset < child.value.length) parts.push({ type: 'text', value: child.value.slice(offset) })
        return parts
      })
    }
    walk(tree)
  }
}
