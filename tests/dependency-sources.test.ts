import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectDependencySources, inspectPublicModel, inspectPublicModelPublisher, inspectPublicGitSource, type RegistryDependency } from '../runtime/workshop/dependency-sources.ts'

const npm = (name: string, version: string, source = 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz'): RegistryDependency => ({ ecosystem: 'npm', name, version, source })
const crate = (name: string, version: string): RegistryDependency => ({ ecosystem: 'crates.io', name, version, source: 'registry+https://github.com/rust-lang/crates.io-index' })

test('registry lookup is shared by versions; OSV receives only verified public dependencies', async () => {
  const calls: string[] = []
  let advisoryQueries: unknown[] = []
  const mock: typeof fetch = async (input, init) => {
    const url = String(input)
    calls.push(url)
    if (url.includes('npmjs.org')) return Response.json({ name: '@example/tool', version: '2.0.0', repository: { url: 'git+https://github.com/example/tool.git' } })
    if (url.includes('index.crates.io')) return new Response([
      { name: 'abc', vers: '1.2.0', yanked: false },
      { name: 'abc', vers: '1.10.0', yanked: false },
      { name: 'abc', vers: '1.11.0', yanked: true },
      { name: 'abc', vers: '2.0.0-alpha.1', yanked: false },
    ].map(entry => JSON.stringify(entry)).join('\n'))
    advisoryQueries = JSON.parse(String(init?.body)).queries
    return Response.json({ results: [{}, { vulns: [{ id: 'TEST-1', modified: '2026-12-18' }] }, {}] })
  }
  const results = await inspectDependencySources([
    npm('@example/tool', '1.0.0'), npm('@example/tool', '1.2.0'), npm('@example/tool', '1.2.0'),
    crate('abc', '1.2.0'), npm('@internal/secret', '1.0.0', 'https://private.example/@internal/secret/-/secret-1.0.0.tgz'),
  ], { fetch: mock, now: 1 })
  assert.equal(calls.filter(url => url.includes('npmjs.org')).length, 1)
  assert.ok(calls.includes('https://index.crates.io/3/a/abc'))
  assert.equal(advisoryQueries.length, 3)
  assert.deepEqual(results.map(r => [r.release?.latest, r.advisories?.length]), [
    ['2.0.0', 0], ['2.0.0', 1], ['2.0.0', 1], ['1.10.0', 0], [undefined, undefined],
  ])
  assert.equal(results[1].advisories?.[0].source, 'https://osv.dev/vulnerability/TEST-1')
  assert.match(results[4].errors[0], /Public source not established/)
  assert.equal(results.every(r => r.checkedAt === 1), true)
})

test('incomplete coverage cannot masquerade as an empty advisory list', async () => {
  const mock: typeof fetch = async input => {
    const url = String(input)
    if (url.includes('missing')) return new Response('', { status: 404 })
    if (url.includes('npmjs.org')) return Response.json({ name: 'known', version: '1.0.0' })
    return Response.json({ results: [] })
  }
  const results = await inspectDependencySources([npm('known', '1.0.0'), npm('missing', '1.0.0')], { fetch: mock })
  assert.equal(results[0].release?.latest, '1.0.0')
  assert.equal(results[0].advisories, null)
  assert.match(results[0].errors[0], /Incomplete advisory response/)
  assert.equal(results[1].release, null)
  assert.equal(results[1].advisories, null)
  assert.match(results[1].errors[0], /HTTP 404/)
})

test('a fully yanked public crate retains advisory coverage without inventing a latest version', async () => {
  const mock: typeof fetch = async input => String(input).includes('index.crates.io')
    ? new Response(JSON.stringify({ name: 'old', vers: '1.0.0', yanked: true }))
    : Response.json({ results: [{ vulns: [{ id: 'RUSTSEC-test', modified: '2026-12-18' }] }] })
  const [result] = await inspectDependencySources([crate('old', '1.0.0')], { fetch: mock })
  assert.equal(result.release?.latest, null)
  assert.match(result.release?.detail ?? '', /No non-yanked stable/)
  assert.equal(result.advisories?.[0].id, 'RUSTSEC-test')
})

test('public model observation pins a version and source rather than downloading a model', async () => {
  const calls: string[] = []
  const mock: typeof fetch = async input => {
    calls.push(String(input))
    return Response.json({
      id: 'HuggingFaceSwarms/SmolSwarm-9B-GGUF', sha: 'a'.repeat(40),
      lastModified: '2026-12-17T16:01:30Z', siblings: [{ rfilename: 'SmolSwarm-9B-Q4_K_M.gguf' }],
    })
  }
  const result = await inspectPublicModel('HuggingFaceSwarms/SmolSwarm-9B-GGUF', { fetch: mock, now: 2 })
  assert.equal(result.revision, 'a'.repeat(40))
  assert.deepEqual(result.files, ['SmolSwarm-9B-Q4_K_M.gguf'])
  assert.deepEqual(calls, ['https://huggingface.co/api/models/HuggingFaceSwarms/SmolSwarm-9B-GGUF'])
  await assert.rejects(inspectPublicModel('../private', { fetch: mock }), /Choose a public/)
})

test('publisher discovery surfaces new public model repositories for later evaluation', async () => {
  const mock: typeof fetch = async input => {
    const url = new URL(String(input))
    assert.equal(url.searchParams.get('author'), 'HuggingFaceSwarms')
    assert.equal(url.searchParams.get('limit'), '50')
    assert.equal(url.searchParams.get('full'), 'true')
    return Response.json([
      { id: 'HuggingFaceSwarms/SmolSwarm-9B-GGUF', lastModified: '2026-12-17T16:01:30Z' },
      { id: 'HuggingFaceSwarms/Successor', lastModified: '2026-12-18T16:01:30Z' },
      { id: 'HuggingFaceSwarms/private-model', private: true },
      { id: 'OtherPublisher/model' },
    ])
  }
  const result = await inspectPublicModelPublisher('HuggingFaceSwarms', { fetch: mock })
  assert.deepEqual(result.models.map(model => model.repo), ['HuggingFaceSwarms/SmolSwarm-9B-GGUF', 'HuggingFaceSwarms/Successor'])
})

test('a pinned git revision is checked only after verifying public upstream provenance', async () => {
  const pin = 'a'.repeat(40)
  const calls: string[] = []
  let submitted: unknown
  const mock: typeof fetch = async (input, init) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/example/private')) return Response.json({ private: true, full_name: 'example/private', default_branch: 'main' })
    if (url.endsWith('/example/public')) return Response.json({ private: false, full_name: 'example/public', default_branch: 'main' })
    if (url.endsWith('/commits/main')) return Response.json({ sha: 'b'.repeat(40) })
    if (url.endsWith('/releases/latest')) return Response.json({ tag_name: 'v1.2.0', html_url: 'https://github.com/example/public/releases/tag/v1.2.0' })
    submitted = JSON.parse(String(init?.body))
    return Response.json({ vulns: [{ id: 'TEST-git', modified: '2026-12-18' }] })
  }
  await assert.rejects(inspectPublicGitSource('git+https://github.com/example/private.git#' + pin, { fetch: mock }), /Public repository not verified/)
  assert.equal(calls.length, 1)
  const result = await inspectPublicGitSource('git+https://github.com/example/public?rev=' + pin + '#' + pin, { fetch: mock })
  assert.equal(result.revision, pin)
  assert.equal(result.head, 'b'.repeat(40))
  assert.equal(result.release?.tag, 'v1.2.0')
  assert.deepEqual(submitted, { commit: pin })
  assert.equal(result.advisories?.[0].id, 'TEST-git')
})

test('bundled dependencies use the observed public parent tarball as provenance', async () => {
  const [result] = await inspectDependencySources([npm('bundled', '1.0.0', 'bundled:https://registry.npmjs.org/public-parent/-/parent-1.0.0.tgz')], {
    fetch: async input => String(input).includes('npmjs.org')
      ? Response.json({ name: 'bundled', version: '2.0.0' })
      : Response.json({ results: [{}] }),
  })
  assert.equal(result.release?.latest, '2.0.0')
  assert.deepEqual(result.advisories, [])
})
