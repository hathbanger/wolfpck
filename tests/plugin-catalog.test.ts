import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { pluginFolders } from '../runtime/extensions/catalog.ts'

const run = promisify(execFile)
const repo = join(import.meta.dirname, '..')

function plugin(parent: string, id: string, version: string, greeting: string) {
  const dir = join(parent, id)
  mkdirSync(join(dir, 'test'), { recursive: true })
  writeFileSync(join(dir, 'wolfpack-extension.json'), JSON.stringify({
    id, name: 'Greeter', version, description: 'Greets people.', main: 'index.ts',
    permissions: { network: ['api.example.com'] }, settings: { greeting: { type: 'string', label: 'Greeting', default: greeting } },
  }))
  writeFileSync(join(dir, 'index.ts'), `import { defineExtension } from 'wolfpack/extension'\nexport default defineExtension({})\n`)
  writeFileSync(join(dir, 'README.md'), `# Greeter\n\n${greeting}\n`)
  writeFileSync(join(dir, 'catalog.json'), JSON.stringify({ tagline: 'Say hello to anyone.', tags: ['demo'] }))
  return dir
}

test('a published catalog installs plugins by id with their hash pinned, and refuses tampered archives', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'wolfpack-plugin-catalog-'))
  const sources = join(scratch, 'src'), site = join(scratch, 'site'), root = join(scratch, 'root')
  plugin(sources, 'greeter', '1.0.0', 'Hello')
  const server = createServer((req, res) => {
    try { res.end(readFileSync(join(site, decodeURIComponent(new URL(req.url!, 'http://x').pathname)))) }
    catch { res.statusCode = 404; res.end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close(); rmSync(scratch, { recursive: true, force: true }) })
  const registry = `http://127.0.0.1:${(server.address() as { port: number }).port}/index.json`
  const env = { ...process.env, WOLFPACK_PLUGIN_REGISTRY: registry }
  const ctl = (...args: string[]) => run(process.execPath, ['server/ctl.ts', '--root', root, 'ext', ...args], { cwd: repo, env })
  await run(process.execPath, ['scripts/plugins-catalog.ts', '--from', sources, '--out', site], { cwd: repo })

  const published = JSON.parse(readFileSync(join(site, 'index.json'), 'utf8'))
  assert.equal(published.plugins[0].source, 'files/greeter-1.0.0.tgz')
  assert.equal(published.plugins[0].tagline, 'Say hello to anyone.')
  assert.deepEqual(published.plugins[0].settings, [{ key: 'greeting', label: 'Greeting' }])

  const listed = JSON.parse((await ctl('catalog', '--json')).stdout)
  assert.deepEqual(listed.failures, [])
  assert.equal(listed.plugins[0].source, registry.replace('index.json', 'files/greeter-1.0.0.tgz'))
  assert.equal(listed.plugins[0].installed, undefined)

  const installed = await ctl('install', 'greeter', '--yes')
  assert.match(installed.stdout, /Installed greeter 1\.0\.0 \(([a-f0-9]{64})\)/)
  assert.equal(installed.stdout.match(/\(([a-f0-9]{64})\)/)![1], published.plugins[0].sha256)
  assert.match((await ctl('catalog')).stdout, /greeter\t1\.0\.0\tinstalled\t/)

  plugin(sources, 'greeter', '1.1.0', 'Howdy')
  await run(process.execPath, ['scripts/plugins-catalog.ts', '--from', sources, '--out', site], { cwd: repo })
  assert.match((await ctl('catalog')).stdout, /greeter\t1\.1\.0\tinstalled 1\.0\.0, update available\t/)

  const tampered = JSON.parse(readFileSync(join(site, 'index.json'), 'utf8'))
  tampered.plugins[0].sha256 = '0'.repeat(64)
  writeFileSync(join(site, 'index.json'), JSON.stringify(tampered))
  await assert.rejects(ctl('install', 'greeter', '--yes'), /Hash mismatch for greeter/)
  assert.match((await ctl('list')).stdout, /greeter\t1\.0\.0\t/)

  await assert.rejects(ctl('install', 'nothing-here', '--yes'), /No plugin "nothing-here" in your catalogs/)

  await run(process.execPath, ['scripts/plugins-catalog.ts', '--from', sources, '--out', site], { cwd: repo })
  rmSync(join(site, 'files', 'greeter-1.0.0.tgz'), { force: true })
  const updated = await ctl('update', 'greeter', '--yes')
  assert.match(updated.stdout, /Updated greeter to 1\.1\.0\./)
  assert.match((await ctl('catalog')).stdout, /greeter\t1\.1\.0\tinstalled\t/)
  assert.match((await ctl('update', 'greeter', '--yes')).stdout, /greeter 1\.1\.0 is current\./)
})

test('a private catalog file is read alongside the public one and lists folder sources', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'wolfpack-plugin-private-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const root = join(scratch, 'root'), file = join(scratch, 'private.json')
  plugin(join(scratch, 'src'), 'secret-tool', '0.1.0', 'Hi')
  await run(process.execPath, ['scripts/plugins-catalog.ts', '--private', '--from', join(scratch, 'src'), '--out', file], { cwd: repo })
  const env = { ...process.env, WOLFPACK_PLUGIN_REGISTRY: 'http://127.0.0.1:9/index.json' }
  const ctl = (...args: string[]) => run(process.execPath, ['server/ctl.ts', '--root', root, 'ext', ...args], { cwd: repo, env })
  await ctl('registry', 'add', file)
  assert.deepEqual(JSON.parse((await ctl('registry', '--json')).stdout), [file, 'http://127.0.0.1:9/index.json'])
  const listed = JSON.parse((await ctl('catalog', '--json')).stdout)
  assert.equal(listed.plugins[0].id, 'secret-tool')
  assert.equal(listed.plugins[0].source, join(scratch, 'src', 'secret-tool'))
  assert.equal(listed.failures.length, 1)
  assert.match((await ctl('install', 'secret-tool', '--yes')).stdout, /Installed secret-tool 0\.1\.0/)
  await ctl('registry', 'remove', file)
  assert.deepEqual(JSON.parse((await ctl('registry', '--json')).stdout), ['http://127.0.0.1:9/index.json'])
})

test('published plugins keep manifests that every released Wolfpack can install', () => {
  const released = new Set(['id', 'name', 'version', 'description', 'wolfpack', 'main', 'permissions', 'settings', 'links'])
  for (const folder of pluginFolders(join(repo, 'plugins'))) {
    const manifest = JSON.parse(readFileSync(join(folder, 'wolfpack-extension.json'), 'utf8'))
    assert.deepEqual(Object.keys(manifest).filter(k => !released.has(k)), [], `${folder}: put catalog-only fields in catalog.json`)
  }
})
