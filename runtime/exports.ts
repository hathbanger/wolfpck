import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, extname, join, sep } from 'node:path'

// Write an export the owner chose a path for: atomically, with the expected extension, never inside the data folder.
export async function writeExport(
  target: string,
  o: { extension: string; dataFolder: string; refusal: string; content: () => Promise<string | Uint8Array> },
) {
  const [folder, data] = await Promise.all([fs.realpath(dirname(target)), fs.realpath(o.dataFolder)])
  if (extname(target).toLowerCase() !== o.extension || folder === data || folder.startsWith(data + sep)) throw Error(o.refusal)
  const body = await o.content()
  const tmp = join(folder, '.wolfpack-export-' + randomUUID())
  try {
    await fs.writeFile(tmp, body, { mode: 0o600, flag: 'wx' })
    await fs.rename(tmp, target)
  } finally {
    await fs.rm(tmp, { force: true })
  }
  return true
}
