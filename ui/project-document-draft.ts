export function projectDocumentDraft(path: string, text?: string) {
  const citation = `Project document: ${path}`
  if (text === undefined) return citation
  const quote = text.slice(0, 2000).split('\n').map(line => `> ${line}`).join('\n')
  const note = text.length > 2000 ? ' (excerpt; consult the cited file for the rest)' : ''
  return `Help me use this document.\n\n${citation}\n\nSelected document${note}:\n${quote}\n\n`
}
