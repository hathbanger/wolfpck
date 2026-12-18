import type { Link, Nodes, Root, Text } from 'mdast'

export const noteFilename = /^[\w -]{1,80}\.md$/

export function linkedNote(raw: string, wiki = false) {
  let name = raw.split('#')[0].trim().replace(/^\.\//, '')
  try {
    name = decodeURIComponent(name)
  } catch {
    return
  }
  if (wiki && !name.endsWith('.md')) name += '.md'
  if (noteFilename.test(name)) return name
}

// Both the reader and the backlink index use this transformation. Code blocks,
// inline code, image labels and links already parsed by Markdown stay intact.
export function wikiNoteLinks() {
  return function transform(tree: Root) {
    function visit(parent: Nodes) {
      if (
        !('children' in parent) ||
        parent.type === 'link' ||
        parent.type === 'linkReference'
      )
        return
      for (let i = parent.children.length - 1; i >= 0; i--) {
        const node = parent.children[i]
        if (node.type !== 'text') {
          visit(node)
          continue
        }
        const parts: (Text | Link)[] = []
        let end = 0
        for (const m of node.value.matchAll(
          /\[\[([^\]\n|]+)(?:\|([^\]\n]*))?\]\]/g,
        )) {
          const name = linkedNote(m[1], true)
          if (!name) continue
          if (m.index > end)
            parts.push({ type: 'text', value: node.value.slice(end, m.index) })
          parts.push({
            type: 'link',
            url: encodeURIComponent(name),
            children: [{ type: 'text', value: m[2] || m[1] }],
          })
          end = m.index + m[0].length
        }
        if (parts.length) {
          if (end < node.value.length)
            parts.push({ type: 'text', value: node.value.slice(end) })
          // Text nodes only occur where inline content is valid.
          const children: Nodes[] = parent.children
          children.splice(i, 1, ...parts)
        }
      }
    }
    visit(tree)
  }
}
