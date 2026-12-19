import { rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { catalogEntries, pluginFolders, writeCatalog } from '../runtime/extensions/catalog.ts'

const { values } = parseArgs({ options: { from: { type: 'string' }, out: { type: 'string' }, private: { type: 'boolean' }, name: { type: 'string' } } })
const repo = resolve(import.meta.dirname, '..')
const folders = pluginFolders(resolve(values.from ?? join(repo, 'plugins')))
if (values.private) {
  if (!values.out) throw Error('Usage: node scripts/plugins-catalog.ts --private --from <folder> --out <catalog.json>')
  writeCatalog(resolve(values.out), values.name ?? 'Private plugins', catalogEntries(folders))
  console.log(`Wrote ${folders.length} private plugins to ${resolve(values.out)}.`)
} else {
  const site = resolve(values.out ?? join(repo, 'site', 'public', 'plugins'))
  const files = join(site, 'files')
  rmSync(files, { recursive: true, force: true })
  const plugins = catalogEntries(folders, { out: files, baseUrl: 'files/' })
  writeCatalog(join(site, 'index.json'), values.name ?? 'Wolfpack plugins', plugins.map(p => ({ ...p, updated: new Date().toISOString().slice(0, 10) })))
  console.log(`Wrote ${plugins.length} plugins to ${site}.`)
}
