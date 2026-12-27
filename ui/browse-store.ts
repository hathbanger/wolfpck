export type BrowseTab = 'Plugins' | 'Skills'
export type BrowseRequest = { tab: BrowseTab; query: string }

const event = 'wolfpack-browse'
export function openBrowse(tab: BrowseTab, query = '') {
  window.dispatchEvent(new CustomEvent<BrowseRequest>(event, { detail: { tab, query } }))
}
export function onBrowse(listener: (request: BrowseRequest) => void) {
  const handle = (e: Event) => listener((e as CustomEvent<BrowseRequest>).detail)
  window.addEventListener(event, handle)
  return () => window.removeEventListener(event, handle)
}

export const browseCommands = [
  { id: 'plugins', tab: 'Plugins', description: 'Browse and install plugins' },
  { id: 'skills', tab: 'Skills', description: 'Browse, install and turn off skills' },
] as const

/** A message that is only one of these commands, with an optional search or GitHub link. */
export function browseCommand(text: string): BrowseRequest | undefined {
  const typed = /^\/(plugins|skills)(?:\s+(\S.*))?$/i.exec(text.trim())
  const command = typed && browseCommands.find((item) => item.id === typed[1].toLowerCase())
  return command ? { tab: command.tab, query: typed[2]?.trim() ?? '' } : undefined
}

export const isGitHubLink = (text: string) =>
  /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+/.test(text.trim()) || /^[\w.-]+\/[\w.-]+$/.test(text.trim())
