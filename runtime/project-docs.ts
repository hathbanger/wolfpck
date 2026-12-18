import { readdir, realpath, stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'

async function documentText(target: string) {
  if (await realpath(target) !== target) throw Error('Linked documents are not supported.')
  const info = await stat(target)
  if (!info.isFile() || info.size > 1024 * 1024) throw Error('Not a readable document (1 MiB limit).')
  const bytes = await readFile(target)
  if (bytes.includes(0)) throw Error('Not a text document.')
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

/** Resolve only visible, non-symlinked entries beneath the current homebase/docs. */
export async function projectDocs(homebase: string | null, path: string) {
  if (!homebase) throw Error('Choose a Pack homebase first.')
  const parts = path ? path.split('/') : []
  if (parts.some(p => !p || p.startsWith('.') || p.includes('\\'))) throw Error('Invalid document path.')
  const root = await realpath(homebase)
  const target = join(root, 'docs', ...parts)
  const overview = path ? undefined : await documentText(join(root, 'README.md')).catch(() => undefined)
  let resolved: string
  try {
    resolved = await realpath(target)
  } catch (error) {
    if (!path && (error as NodeJS.ErrnoException).code === 'ENOENT') return { entries: [], overview, missingDocs: true }
    throw error
  }
  if (resolved !== target) throw Error('Linked documents are not supported.')
  const info = await stat(target)
  if (info.isDirectory()) {
    const entries = (await readdir(target, { withFileTypes: true }))
      .filter(e => !e.name.startsWith('.') && (e.isDirectory() || e.isFile()))
      .map(e => ({ name: e.name, folder: e.isDirectory() }))
      .sort((a,b) => Number(b.folder)-Number(a.folder) || a.name.localeCompare(b.name))
    return { entries, overview }
  }
  return { text: await documentText(target) }
}
