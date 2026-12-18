import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Root, RootContent, PhrasingContent, Parent } from 'mdast'

// Keep the visible words and labels without interactive Markdown.
export function quoteSnippet(text: string): string {
  function read(node: import('mdast').Nodes): string {
    if ('alt' in node) return node.alt ?? ''
    if (node.type === 'html') return ''
    if ('value' in node) return node.value
    if ('children' in node) {
      const inline = node.type === 'paragraph' || node.type === 'heading' ||
        node.type === 'strong' || node.type === 'emphasis' ||
        node.type === 'link' || node.type === 'linkReference'
      return node.children.map(read).join(inline ? '' : ' ')
    }
    return node.type === 'break' ? ' ' : ''
  }
  return read(fromMarkdown(text)).replace(/\s+/gu, ' ').trim() || 'Message'
}

const wordCount = (text: string) => text.trim().split(/\s+/u).length
const memoryPattern =
  /\bmemory\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})@([1-9]\d{0,8})\b/gi

// Select complete, author-written Markdown units. Retain conclusions and the
// original wording. Code, tables and quotations are never split to fit a preview.
export function replyPreview(text: string) {
  if (text.length < 900 || wordCount(text) < 145) return
  const blocks = fromMarkdown(text).children
  if (blocks.length < 2 || !['paragraph', 'heading'].includes(blocks[0].type))
    return
  if (
    blocks.length === 2 &&
    blocks.every((block) => block.type === 'paragraph')
  )
    return
  const source = (block: RootContent | PhrasingContent) =>
    text.slice(block.position?.start.offset, block.position?.end.offset)
  const preview: string[] = []
  let words = 0
  for (const block of blocks) {
    if (block.type === 'definition') continue
    let part = source(block)
    let condensed = false
    if (block.type === 'list' && words + wordCount(part) > 100) {
      const labels = block.children.map((item) => {
        const p = item.children[0]
        const lead = p?.type === 'paragraph' ? p.children[0] : undefined
        return lead?.type === 'strong' ? source(lead) : ''
      })
      if (labels.length > 1 && labels.every(Boolean)) {
        condensed = true
        part = labels
          .slice(0, 4)
          .map(
            (v, i) =>
              (block.ordered ? String((block.start ?? 1) + i) + '. ' : '- ') +
              v,
          )
          .join('\n')
      } else break
    }
    if (words + wordCount(part) > 100 && preview.length) break
    if (!preview.length && wordCount(part) > 105) return
    preview.push(part)
    words += wordCount(part)
    if (condensed) break
  }
  if (!preview.length || wordCount(text) - words < 65) return
  // Keep the author's closing action or qualification when the supporting
  // discussion is folded. Only excerpt a sentence with a complete boundary.
  const last = blocks.filter((block) => block.type !== 'definition').at(-1)
  if (last?.type === 'paragraph' && !preview.includes(source(last))) {
    const body = source(last)
    if (wordCount(body) <= 42) {
      preview.push(body)
    } else {
      const tail = last.children.at(-1)
      if (tail?.type === 'text') {
        const sentences = [
          ...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(
            source(tail),
          ),
        ]
        const final = sentences.at(-1)
        if (
          final &&
          (final.index > 0 || last.children.length === 1) &&
          wordCount(final.segment) <= 32
        )
          preview.push(final.segment.trim())
      }
    }
  }
  const definitions = blocks
    .filter((block) => block.type === 'definition')
    .map(source)
  return [...preview, ...definitions].join('\n\n')
}

export function linkMemoryReferences() {
  return (tree: Root) => {
    const walk = (parent: Parent) => {
      parent.children = parent.children.flatMap((child): RootContent[] => {
        if (child.type === 'text' || child.type === 'inlineCode') {
          const raw = child.value
          const parts: PhrasingContent[] = []
          let offset = 0
          for (const match of raw.matchAll(memoryPattern)) {
            if (child.type === 'inlineCode' && match[0] !== raw) continue
            if (match.index > offset)
              parts.push({
                type: 'text',
                value: raw.slice(offset, match.index),
              })
            parts.push({
              type: 'link',
              url: '#pack-memory/' + match[1] + '/' + match[2],
              children: [{ type: 'text', value: 'Saved memory' }],
            })
            offset = match.index + match[0].length
          }
          if (!parts.length) return [child]
          if (offset < raw.length)
            parts.push({ type: 'text', value: raw.slice(offset) })
          return parts
        }
        if (
          'children' in child &&
          !['link', 'linkReference'].includes(child.type)
        )
          walk(child)
        return [child]
      })
    }
    walk(tree)
  }
}
