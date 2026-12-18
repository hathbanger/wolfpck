// Markdown reference definitions travel with a note and stay out of its rendered prose.
export function guideCitation(key: string, version: string) {
  return (
    '[pack-guide-source]: <wolfpack-guide:' +
    encodeURIComponent(key) +
    '#' +
    version +
    '>'
  )
}
export function readGuideCitation(body: string) {
  const match =
    /^\[pack-guide-source\]: <wolfpack-guide:([^<>\s]{1,4000})#([a-f0-9]{64})>\s*$/m.exec(
      body,
    )
  if (!match) return
  try {
    return { key: decodeURIComponent(match[1]), version: match[2] }
  } catch {
    return
  }
}
