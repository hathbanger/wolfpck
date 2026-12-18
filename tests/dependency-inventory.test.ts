import test from 'node:test'
import assert from 'node:assert/strict'
import { parseDependencyLock } from '../runtime/workshop/dependency-inventory.ts'

test('npm inventories direct, transitive, optional and bundled exact versions, preserving provenance', () => {
  const publicSource = 'https://registry.npmjs.org/tool/-/tool-1.0.0.tgz'
  const inventory = parseDependencyLock('package-lock.json', JSON.stringify({ packages: {
    '': { dependencies: { tool: '^1', optional: '^2' } },
    'node_modules/tool': { version: '1.0.0', resolved: publicSource, dependencies: { transitive: '3.0.0' } },
    'node_modules/optional': { version: '2.0.0', resolved: 'https://registry.npmjs.org/optional/-/optional-2.0.0.tgz' },
    'node_modules/transitive': { version: '3.0.0', resolved: 'https://registry.npmjs.org/transitive/-/transitive-3.0.0.tgz' },
    'node_modules/tool/node_modules/transitive': { version: '3.0.0', resolved: 'https://registry.npmjs.org/transitive/-/transitive-3.0.0.tgz' },
    'node_modules/tool/node_modules/bundled': { version: '4.0.0', inBundle: true },
    'node_modules/local': { link: true, resolved: 'packages/local' },
  } }))!
  assert.equal(inventory.kind, 'npm')
  assert.equal(inventory.unresolved, 1)
  assert.equal(inventory.dependencies.length, 4)
  assert.deepEqual(inventory.dependencies.find(d => d.name === 'tool')?.requires, ['transitive'])
  assert.equal(inventory.dependencies.find(d => d.name === 'tool')?.source, publicSource)
  assert.equal(inventory.dependencies.find(d => d.name === 'optional')?.direct, true)
  assert.equal(inventory.dependencies.find(d => d.name === 'transitive')?.locations.length, 2)
  assert.equal(inventory.dependencies.find(d => d.name === 'bundled')?.source, 'bundled:' + publicSource)
})

test('pnpm keeps source-ambiguous scoped entries private and uses all importer versions and snapshots', () => {
  const inventory = parseDependencyLock('pnpm-lock.yaml', `
lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      tool:
        specifier: ^1
        version: 1.0.0
  apps/service:
    devDependencies:
      '@example/private':
        specifier: ^3
        version: 3.0.0(peer@1.2.0)
packages:
  tool@1.0.0:
    resolution: {tarball: 'https://registry.npmjs.org/tool/-/tool-1.0.0.tgz'}
  '@example/private@3.0.0':
    resolution: {integrity: sha512-example}
  peer@1.2.0:
    resolution: {integrity: sha512-example}
snapshots:
  tool@1.0.0:
    dependencies: {peer: 1.2.0}
  '@example/private@3.0.0(peer@1.2.0)':
    dependencies: {peer: 1.2.0}
`)!
  assert.equal(inventory.dependencies.length, 3)
  assert.equal(inventory.dependencies.find(d => d.name === '@example/private')?.direct, true)
  assert.equal(inventory.dependencies.find(d => d.name === '@example/private')?.source, '')
  assert.deepEqual(inventory.dependencies.find(d => d.name === 'tool')?.requires, ['peer'])
  assert.equal(inventory.dependencies.find(d => d.name === 'peer')?.direct, false)
})

test('Cargo inventory distinguishes crates.io, pinned git dependencies and local artifacts', () => {
  const inventory = parseDependencyLock('peer/Cargo.lock', `
version = 4

[[package]]
name = "network"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
dependencies = [
 "crypto 2.0.0",
]

[[package]]
name = "crypto"
version = "2.0.0"
source = "git+https://github.com/example/crypto?rev=abcd#abcd"

[[package]]
name = "local"
version = "0.1.0"
`)!
  assert.equal(inventory.dependencies.length, 3)
  assert.deepEqual(inventory.dependencies.find(d => d.name === 'network')?.requires, ['crypto 2.0.0'])
  assert.match(inventory.dependencies.find(d => d.name === 'crypto')?.source ?? '', /^git\+/)
  assert.equal(inventory.dependencies.find(d => d.name === 'local')?.source, '')
  assert.ok(inventory.dependencies.every(d => d.direct === null))
})
