export function councilTitle(name: string, subtitle = '') {
  const legacy = /^(.+?) \(([^()]+)\)$/.exec(name)
  const title = legacy?.[1].trim() ?? name
  const heading = (subtitle.trim() || legacy?.[2].trim() || '').replace(/^\((.*)\)$/s,'$1').trim()
  return { title, subtitle:heading, fullName:heading ? `${title} (${heading})` : title }
}
