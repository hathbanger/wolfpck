import type { PhrasingContent, RootContent } from 'mdast'
import { connectorMarkdown } from './connector-markdown.ts'

type Style = 'bold' | 'italic' | 'strikethrough'
type Format =
  | { type: Style | 'code' | 'blockquote' }
  | { type: 'pre'; language?: string }
  | { type: 'text_link'; url: string }
type Entity = Format & { offset: number; length: number }
const messageLimit = 4096

function render(markdown: string): { text: string; entities: Entity[] } {
  const { children, urlFor } = connectorMarkdown(markdown)
  const entities: Entity[] = []
  let text = ''

  function format(offset: number, style: Format) {
    const length = text.slice(offset).trimEnd().length
    if (length) entities.push({ ...style, offset, length })
  }

  function inline(nodes: PhrasingContent[], styles: Style[] = [], quoted = false) {
    for (const node of nodes) {
      const offset = text.length
      switch (node.type) {
        case 'text': case 'html':
          text += node.value
          for (const type of styles) format(offset, { type })
          break
        case 'strong': case 'emphasis': case 'delete': {
          const type = node.type === 'strong' ? 'bold' : node.type === 'emphasis' ? 'italic' : 'strikethrough'
          inline(node.children, styles.includes(type) ? styles : [...styles, type], quoted)
          break
        }
        case 'inlineCode':
          text += node.value
          // Telegram forbids code inside other formatting, including bold and quotes.
          if (!quoted) format(offset, { type: 'code' })
          break
        case 'link': case 'linkReference': case 'image': case 'imageReference': {
          const url = urlFor(node)
          if ('children' in node) inline(node.children, styles, true)
          else text += node.alt ?? ''
          if (text.length === offset && url) text += url
          if (url && !quoted) format(offset, { type: 'text_link', url })
          else if (url && text.slice(offset) !== url) text += ' (' + url + ')'
          break
        }
        case 'break': text += '\n'; break
        case 'footnoteReference': text += '[' + (node.label ?? node.identifier) + ']'; break
      }
    }
  }

  function blocks(nodes: RootContent[], separator = '\n\n', indent = '', quoted = false, continued = false) {
    for (const node of nodes) {
      if (node.type === 'definition') continue
      if (text && !continued) text += separator
      continued = false
      const offset = text.length
      switch (node.type) {
        case 'paragraph': case 'heading':
          inline(node.children, node.type === 'heading' ? ['bold'] : [], quoted)
          break
        case 'code':
          text += node.value
          if (!quoted) format(offset, { type: 'pre', ...(node.lang && /^[a-z\d_+.#-]{1,32}$/i.test(node.lang) ? { language: node.lang } : {}) })
          break
        case 'html': text += node.value; break
        case 'thematicBreak': text += '———'; break
        case 'blockquote':
          blocks(node.children, '\n\n', indent, true, true)
          if (!quoted) format(offset, { type: 'blockquote' })
          break
        case 'footnoteDefinition':
          text += '[' + (node.label ?? node.identifier) + '] '
          blocks(node.children, '\n\n', indent, quoted, true)
          break
        case 'list':
          for (const [index, item] of node.children.entries()) {
            if (index) text += '\n'
            const marker = node.ordered ? (node.start ?? 1) + index + '. ' : '• '
            const checked = item.checked == null ? '' : item.checked ? '☑ ' : '☐ '
            text += indent + marker + checked
            const [first, ...rest] = item.children
            if (first?.type === 'paragraph') {
              inline(first.children, [], quoted)
              blocks(rest, '\n', indent + '  ', quoted)
            } else {
              blocks(item.children, '\n', indent + '  ', quoted)
            }
          }
          break
        case 'table':
          for (const [index, row] of node.children.entries()) {
            if (index) text += '\n'
            for (const [col, cell] of row.children.entries()) {
              if (col) text += ' | '
              inline(cell.children, index ? [] : ['bold'], quoted)
            }
          }
          break
      }
    }
  }

  blocks(children)
  if (!text.trim()) text = markdown.trim() || '—'
  return {text,entities}
}

function part(text: string, entities: Entity[], start: number, end: number, suffix = '') {
  const visible = entities.flatMap(entity => {
    const left = Math.max(start,entity.offset)
    const right = Math.min(end,entity.offset+entity.length)
    const length = right > left ? text.slice(left,right).trimEnd().length : 0
    return length ? [{...entity,offset:left-start,length}] : []
  }).sort((a,b)=>a.offset-b.offset || b.length-a.length)
  const content = text.slice(start,end)+suffix
  return visible.length ? {text:content,entities:visible} : {text:content}
}

function safeEnd(text: string, end: number) {
  return end<text.length && /[\uD800-\uDBFF]/.test(text[end-1]) ? end-1 : end
}

export function telegramReply(markdown: string) {
  const {text,entities} = render(markdown)
  return text.length<=messageLimit ? part(text,entities,0,text.length) :
    part(text,entities,0,safeEnd(text,messageLimit-1),'…')
}

// Delivery checks every recent reply each second. A sent reply never changes, so render each text once.
const rendered = new Map<string, readonly ReturnType<typeof telegramReply>[]>()
export function telegramReplies(markdown: string) {
  const known = rendered.get(markdown)
  if (known) return known
  const parts = splitReply(markdown)
  if (rendered.size >= 512) rendered.delete(rendered.keys().next().value!)
  rendered.set(markdown,parts)
  return parts
}

function splitReply(markdown: string) {
  const {text,entities} = render(markdown)
  const parts: ReturnType<typeof telegramReply>[] = []
  for (let start=0;start<text.length;) {
    let end = safeEnd(text,Math.min(start+messageLimit,text.length))
    if (end<text.length) {
      const breakAt = text.lastIndexOf('\n',end-1)+1
      if (breakAt-start>messageLimit/2) end=breakAt
    }
    const reply = part(text,entities,start,end)
    if (reply.text.trim()) parts.push(reply)
    start=end
  }
  return parts
}
