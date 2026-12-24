import type { List, PhrasingContent, RootContent } from 'mdast'
import { connectorMarkdown } from '../runtime/connector-markdown.ts'
import { publicBase } from '../runtime/pages.ts'

type Style = Partial<Record<'bold' | 'italic' | 'code' | 'strike', true>>
type Inline = { type: 'text'; text: string; style?: Style } | { type: 'link'; text: string; url: string; style?: Style }
type Section = { type: 'rich_text_section'; elements: Inline[] }
type ListElement = { type: 'rich_text_list'; style: 'ordered' | 'bullet'; offset: number; indent: number; elements: Section[] }
type RichElement = Section | ListElement | { type: 'rich_text_quote'; elements: Inline[] }
  | { type: 'rich_text_preformatted'; language?: string; elements: Inline[] }
type RichText = { type: 'rich_text'; elements: RichElement[] }
type Table = { type: 'table'; rows: (RichText | { type: 'raw_text'; text: string })[][]; column_settings: { align: 'left' | 'center' | 'right'; is_wrapped: true }[] }
type Element = RichElement | Table | { type: 'divider' }
type Piece = { element: Element; text: string }
type Block = RichText | Exclude<Element, RichElement>

// Stay below Slack's recommended top-level text length, with room for list markers.
const messageLimit = 3500
const inlineLimit = 3000
const literal = (text: string): Inline => ({ type: 'text', text })
const section = (elements: Inline[]): Section => ({ type: 'rich_text_section', elements })
const richText = (...elements: RichElement[]): RichText => ({ type: 'rich_text', elements })
const plain = (elements: Inline[]) => elements.map(element => element.text).join('')
const escapeSlackText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

// An agent repeats a channel the way Slack wrote it. Naming a channel notifies nobody,
// unlike <@member> and <!channel>, which stay plain text.
function nameChannels(blocks: Block[]): Block[] {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.flatMap((item) => {
      const node = item as Partial<Inline> | null
      if (node?.type !== 'text' || node.style?.code || !node.text?.includes('<#')) return [visit(item)]
      return node.text.split(/(<#[CG][A-Z0-9]{8,}(?:\|[^<>]*)?>)/).filter(Boolean).map((text) => {
        const id = /^<#([CG][A-Z0-9]{8,})(?:\|[^<>]*)?>$/.exec(text)?.[1]
        return id ? { type: 'channel', channel_id: id, ...(node.style && { style: node.style }) } : { ...node, text }
      })
    })
    if (!value || typeof value !== 'object' || (value as Element).type === 'rich_text_preformatted') return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]))
  }
  return visit(blocks) as Block[]
}

function linkUrls(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(linkUrls)
  if (!value || typeof value !== 'object') return []
  const node = value as Record<string, unknown>
  return node.type === 'link' ? [String(node.url)] : Object.values(node).flatMap(linkUrls)
}

// Slack fetches every link it previews, so a preview could send private text to
// an outside site. Only preview a message whose links are all Wolfpack Pages.
// The Page itself decides what a signed-out reader's preview may show.
export function slackPreviews(message: { text: string; blocks?: Block[] }) {
  const base = publicBase()
  const isPage = (url: string) => url.startsWith(base + '/p/') && /^[a-f0-9]{48}$/.test(url.slice(base.length + 3))
  let preview = false
  if (base.startsWith('https://')) {
    if (message.blocks) {
      const urls = linkUrls(message.blocks)
      preview = urls.length > 0 && urls.every(isPage)
    } else {
      // Slack also links bare domains in plain text, so any other dotted name keeps previews off.
      const words = message.text.split(/[\s()[\]]+/).map((word) => word.replace(/[.,;:!?]+$/, ''))
      preview = words.some(isPage) && words.every((word) => isPage(word) || !/:\/\/|[^\s.]\.[^\s.]/.test(word))
    }
  }
  return { unfurl_links: preview, unfurl_media: preview }
}

function* splitInline(elements: Inline[]) {
  let chunk: Inline[] = [], length = 0
  for (const element of elements) {
    let remaining = element.text
    while (remaining) {
      let end = Math.min(remaining.length, inlineLimit - length)
      if (end < remaining.length && /[\uD800-\uDBFF]/.test(remaining[end - 1])) end--
      if (end) chunk.push({ ...element, text: remaining.slice(0, end) })
      remaining = remaining.slice(end)
      length += end
      if (remaining || length === inlineLimit) {
        yield chunk
        chunk = []
        length = 0
      }
    }
  }
  if (chunk.length) yield chunk
}

function appendElement(blocks: Block[], element: Element) {
  if (element.type === 'table' || element.type === 'divider') {
    blocks.push(element)
    return
  }
  const block = blocks.at(-1)
  if (block?.type !== 'rich_text') {
    blocks.push(richText(element))
    return
  }
  const last = block.elements.at(-1)
  if (element.type === 'rich_text_list' && last?.type === 'rich_text_list' &&
      last.indent === element.indent && last.style === element.style &&
      (last.style === 'bullet' || last.offset + last.elements.length === element.offset)) {
    last.elements.push(...element.elements)
  } else {
    block.elements.push(element)
  }
}

export function slackReplyParts(markdown: string) {
  const { children, urlFor } = connectorMarkdown(markdown)

  function inline(nodes: PhrasingContent[], style?: Style): Inline[] {
    return nodes.flatMap((node): Inline[] => {
      switch (node.type) {
        case 'text': case 'html': return [{ type: 'text', text: node.value, style }]
        case 'inlineCode': return [{ type: 'text', text: node.value, style: { ...style, code: true } }]
        case 'break': return [literal('\n')]
        case 'strong': return inline(node.children, { ...style, bold: true })
        case 'emphasis': return inline(node.children, { ...style, italic: true })
        case 'delete': return inline(node.children, { ...style, strike: true })
        case 'footnoteReference': return [literal(`[${node.label ?? node.identifier}]`)]
        case 'link': case 'linkReference': case 'image': case 'imageReference': {
          const url = urlFor(node)
          const label = 'children' in node ? plain(inline(node.children)) : node.alt
          return url ? [{ type: 'link', url, text: label || url, ...(style && { style }) }] : [literal(label ?? '')]
        }
      }
    })
  }

  function* render(nodes: RootContent[]): Generator<Piece> {
    for (const node of nodes) {
      switch (node.type) {
        case 'paragraph': case 'heading': case 'code': case 'html': {
          const elements = 'children' in node ? inline(node.children, node.type === 'heading' ? { bold: true } : undefined) : [literal(node.value)]
          for (const chunk of splitInline(elements)) yield {
            element: node.type === 'code' ? { type: 'rich_text_preformatted', language: node.lang ?? undefined, elements: chunk } : section(chunk),
            text: plain(chunk),
          }
          break
        }
        case 'thematicBreak': yield { element: { type: 'divider' }, text: '———' }; break
        case 'list': yield* list(node, 0); break
        case 'blockquote':
          for (const piece of render(node.children)) {
            yield piece.element.type === 'rich_text_section'
              ? { element: { ...piece.element, type: 'rich_text_quote' }, text: piece.text } : piece
          }
          break
        case 'footnoteDefinition':
          yield { element: section([literal(`[${node.label ?? node.identifier}]`)]), text: `[${node.label ?? node.identifier}]` }
          yield* render(node.children)
          break
        case 'table': {
          const rows = node.children.map((row, i) => row.children.map(cell => inline(cell.children, i === 0 ? { bold: true } : undefined)))
          const width = rows[0].length
          const text = rows.map(row => row.map(plain).join(' | ')).join('\n')
          if (width <= 20 && rows.length <= 100 && text.length <= messageLimit) {
            yield { element: { type: 'table',
              rows: rows.map(row => Array.from({ length: width }, (_, index) => {
                const cell = row[index]
                return cell?.some(element => element.text) ? richText(section(cell)) : { type: 'raw_text', text: ' ' }
              })),
              column_settings: Array.from({ length: width }, (_, i) => ({ align: node.align?.[i] ?? 'left', is_wrapped: true })),
            }, text }
          } else {
            for (const row of rows) {
              for (const chunk of splitInline(row.flatMap((cell, i) => i ? [literal(' | '), ...cell] : cell))) {
                yield { element: section(chunk), text: plain(chunk) }
              }
            }
          }
          break
        }
      }
    }
  }

  function* list(node: List, indent: number): Generator<Piece> {
    for (const [index, item] of node.children.entries()) {
      const offset = (node.start ?? 1) + index - 1
      const elements = item.children[0]?.type === 'paragraph' ? inline(item.children[0].children) : []
      const mark = item.checked == null ? '' : item.checked ? '☑ ' : '☐ '
      if (mark) elements.unshift(literal(mark))
      let first = true
      for (const chunk of splitInline(elements)) {
        yield first ? { element: { type: 'rich_text_list', style: node.ordered ? 'ordered' : 'bullet',
          offset, indent, elements: [section(chunk)] }, text: (node.ordered ? `${offset + 1}. ` : '• ') + plain(chunk) }
          : { element: section(chunk), text: plain(chunk) }
        first = false
      }
      for (const child of item.children.slice(item.children[0]?.type === 'paragraph' ? 1 : 0)) {
        if (child.type === 'list') yield* list(child, indent + 1)
        else yield* render([child])
      }
    }
  }

  const parts: { text: string; blocks: Block[] }[] = []
  let text = '', blocks: Block[] = []
  for (const piece of render(children)) {
    if (text && (text.length + 1 + piece.text.length > messageLimit || blocks.length >= 49 ||
        (piece.element.type === 'table' && blocks.some(block => block.type === 'table')))) {
      parts.push({ text: escapeSlackText(text), blocks })
      text = ''
      blocks = []
    }
    text += (text ? '\n' : '') + piece.text
    appendElement(blocks, piece.element)
  }
  if (text) parts.push({ text: escapeSlackText(text), blocks })
  return parts.map((part) => ({
    text: part.text.replace(/&lt;(#[CG][A-Z0-9]{8,})(?:\|[^&]*)?&gt;/g, '<$1>'),
    blocks: nameChannels(part.blocks),
  }))
}
