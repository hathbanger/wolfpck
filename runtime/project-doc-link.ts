export const isProjectDocument = (path: string) =>
  /(?:^|\/)readme$|\.(?:md|markdown|mdx|txt|rst|adoc)$/i.test(path)

export function projectDocLink(source: string, href: string) {
  if (!href || /^[a-z][a-z\d+.-]*:|^\/|[\\\u0000-\u001f]/i.test(href)) return
  const [link, ...fragments] = href.split('#')
  try {
    const anchor = decodeURIComponent(fragments.join('#'))
    if (!link) return { path: source, anchor }
    const parts = source.split('/').slice(0, -1)
    for (const part of decodeURIComponent(link.split('?')[0]).split('/')) {
      if (!part || part === '.') continue
      if (part === '..') {
        if (!parts.length) return
        parts.pop()
      } else if (part.startsWith('.') || /[\\\u0000-\u001f]/.test(part)) return
      else parts.push(part)
    }
    return { path: parts.join('/'), anchor }
  } catch {
    return
  }
}
