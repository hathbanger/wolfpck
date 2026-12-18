import test from 'node:test'
import assert from 'node:assert/strict'
import { resolvePnpmSources, inspectAuthorizedGitSource } from '../runtime/workshop/dependency-provenance.ts'
import type { LockedDependency } from '../runtime/workshop/dependency-inventory.ts'

const dependency = (name: string, version = '1.0.0', source = ''): LockedDependency => ({
  ecosystem: 'npm', name, version, source, direct: false, requires: [], locations: [name],
})

test('pnpm follows only the actual configured public registry for each scope, excluding unknown and private sources', async () => {
  const keys: string[] = []
  const result = await resolvePnpmSources([
    dependency('ordinary'), dependency('@public/tool'), dependency('@internal/secret'),
    dependency('@unknown/tool'), dependency('local', 'file:vendor/demo'),
    dependency('explicit', '1.0.0', 'https://private.example/explicit/-/explicit-1.0.0.tgz'),
  ], '/unused', async key => {
    keys.push(key)
    if (key === 'registry') return 'https://registry.npmjs.org/'
    if (key === '@public:registry') return 'undefined'
    if (key === '@internal:registry') return 'https://private.example/'
    throw Error('configuration unavailable')
  })
  assert.equal(result[0].source, 'configured:https://registry.npmjs.org/ordinary/-/ordinary-1.0.0.tgz')
  assert.equal(result[1].source, 'configured:https://registry.npmjs.org/@public/tool/-/tool-1.0.0.tgz')
  assert.equal(result[2].source, '')
  assert.equal(result[3].source, '')
  assert.equal(result[4].source, '')
  assert.equal(result[5].source, 'https://private.example/explicit/-/explicit-1.0.0.tgz')
  assert.ok(keys.every(key => key.endsWith('registry')))
})

test('authorized private GitHub observation keeps upstream and release proof but advisory coverage unknown', async () => {
  const calls: string[] = []
  const pin = 'a'.repeat(40)
  const result = await inspectAuthorizedGitSource('git+https://github.com/owner/project.git#' + pin, async endpoint => {
    calls.push(endpoint)
    if (endpoint === 'repos/owner/project') return { full_name: 'owner/project', default_branch: 'main', private: true }
    if (endpoint.endsWith('/commits/main')) return { sha: 'b'.repeat(40) }
    return { tag_name: 'v1.1.0', html_url: 'https://github.com/owner/project/releases/tag/v1.1.0' }
  })
  assert.equal(result.revision, pin)
  assert.equal(result.head, 'b'.repeat(40))
  assert.equal(result.release?.tag, 'v1.1.0')
  assert.equal(result.advisories, null)
  assert.ok(calls.every(path => path.startsWith('repos/owner/project')))
})
