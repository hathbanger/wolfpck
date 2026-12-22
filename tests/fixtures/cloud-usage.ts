import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cloudBinding } from '../../runtime/cloud-usage.ts'
import { installExtension, setPackEnabled } from '../../runtime/extensions/install.ts'

export async function seedCloudUsage(root: string, pack: string, data: unknown) {
  const dir = join(root, 'fixture-meter')
  mkdirSync(dir)
  writeFileSync(
    join(dir, 'wolfpack-extension.json'),
    JSON.stringify({
      id: 'flymeter',
      name: 'Test meter',
      description: 'Read aggregate costs.',
      version: '1.0.0',
      wolfpack: '>=0.1.0',
      main: 'index.ts',
      permissions: { files: [], commands: [], secrets: [], network: [] },
    }),
  )
  writeFileSync(join(dir, 'index.ts'), 'export default {}\n')
  await installExtension(root, dir, { confirm: () => true })
  setPackEnabled(root, 'flymeter', pack, true)
  const server = join(root, 'server')
  mkdirSync(server, { recursive: true })
  for (const name of ['flymeter', 'flyworker'])
    writeFileSync(join(server, name + '.json'), JSON.stringify({ pack }), { mode: 0o600 })
  const binding = cloudBinding(root, pack)
  const save = (value: unknown) =>
    writeFileSync(join(server, 'cloud-usage.json'), JSON.stringify({ pack, binding, data: value }))
  save(data)
  return save
}
