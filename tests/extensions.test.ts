import '../runtime/extensions/register.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { packTools, sessionAllows, toolId } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, discover, invoke } from '../runtime/toolkit/host.ts'
import { installExtension, listExtensions, packExtension, removeExtension, scaffoldExtension, setPackEnabled, setServerEnabled, updateExtension } from '../runtime/extensions/install.ts'
import { readInstalled } from '../runtime/extensions/installed.ts'
import { addRegistry, catalogEntries, readCatalog, writeCatalog } from '../runtime/extensions/catalog.ts'
import { formatArtifactUri, parseArtifactUri, readManifest } from '../runtime/extensions/manifest.ts'
import { archiveArtifact, embedTexts, hasArtifactArchiver, hasEmbedProvider, loadExtensions, resetExtensions } from '../runtime/extensions/registry.ts'
import { registerOwnerGoal } from '../runtime/durable-goals.ts'
import { swarmBoard } from '../runtime/swarm-board.ts'
import { allowsExtensionServers } from '../server/daemon.ts'
import { runExtensionCommand } from '../server/ext-cli.ts'

function disposable(t: import('node:test').TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-ext-')))
  const root = join(base, 'root'), work = join(base, 'work')
  mkdirSync(join(root, 'packs'), { recursive: true })
  mkdirSync(work)
  const packs: Pack[] = []
  t.after(() => {
    resetExtensions()
    for (const p of packs) p.db.close()
    rmSync(base, { recursive: true, force: true })
  })
  const pack = (name: string) => {
    const p = new Pack(join(root, 'packs'), randomUUID(), name)
    packs.push(p)
    return p
  }
  return { root, work, pack }
}

function agentOn(p: Pack) {
  const home = p.agent('Ada', 'Research', 'A', { provider: 'ollama', model: 'qwen3:8b' })
  p.tx(() => p.message(home, 'Say hello to Grace.'))
  const task = p.claim()!
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, home, task.id)
  const principal = () => agentPrincipal(p, task, run)
  return Object.assign(principal(), { again: principal })
}

const yes = () => true

test('a scaffolded extension packs, installs from its archive and serves one Pack’s agents through host dispatch', async (t) => {
  const { root, work, pack } = disposable(t)
  const folder = scaffoldExtension('demo', work)
  assert.match(readFileSync(join(folder, 'index.ts'), 'utf8'), /'demo\.hello'/)
  const packed = packExtension(folder, work)
  assert.equal(readFileSync(packed.archive + '.sha256', 'utf8').trim().split(/\s+/)[0], packed.sha256)

  const north = pack('North'), south = pack('South')
  const installed = await installExtension(root, packed.archive, { confirm: yes })
  assert.equal(installed.changed, true)
  assert.equal(installed.record.sha256, packed.tree)
  assert.equal((await installExtension(root, packed.archive, { confirm: () => assert.fail('asked again') })).changed, false)
  setPackEnabled(root, 'demo', north.id, true)
  await loadExtensions(root, true)
  assert.deepEqual(listExtensions(root).map(e => [e.id, e.packs]), [['demo', [north.id]]])

  const ada = agentOn(north), other = agentOn(south)
  const hello = toolId('demo.hello')
  assert.ok(packTools(north).some(([id]) => id === hello))
  assert.ok(!packTools(south).some(([id]) => id === hello))
  assert.equal(sessionAllows(ada, hello), true)
  assert.equal(sessionAllows(other, hello), false)
  assert.ok(discover(north, ada).some(tool => tool.id === hello))
  assert.ok(!discover(south, other).some(tool => tool.id === hello))

  const result = await invoke(north, ada, hello, { name: 'Grace' })
  assert.equal(result.outcome, 'ok')
  assert.deepEqual(result.data, { greeting: 'Hello, Grace.' })
  assert.deepEqual(north.rows("select tool,outcome from kit_activity where tool='demo.hello'").map(r => ({ ...r })), [{ tool: 'demo.hello', outcome: 'ok' }])
  assert.equal((await invoke(north, ada, hello, { name: '' })).outcome, 'failed')
  assert.equal((await invoke(south, other, hello, { name: 'Grace' })).outcome, 'denied')

  setPackEnabled(root, 'demo', north.id, false)
  await loadExtensions(root, true)
  assert.equal(sessionAllows(ada.again(), hello), false)
  assert.ok(!packTools(north).some(([id]) => id === hello))
  assert.equal((await invoke(north, ada, hello, { name: 'Grace' })).outcome, 'denied')

  setPackEnabled(root, 'demo', north.id, true)
  setServerEnabled(root, 'demo', false)
  await loadExtensions(root, true)
  assert.ok(!packTools(north).some(([id]) => id === hello))

  await removeExtension(root, 'demo', { purge: true })
  assert.deepEqual(listExtensions(root), [])
})

test('installs refuse wrong prefixes, core collisions, bad manifests, cancelled prompts and changed sources', async (t) => {
  const { root, work } = disposable(t)
  const variant = (id: string, edit: (index: string) => string, manifest?: (m: Record<string, unknown>) => Record<string, unknown>) => {
    const dir = scaffoldExtension(id, work)
    writeFileSync(join(dir, 'index.ts'), edit(readFileSync(join(dir, 'index.ts'), 'utf8')))
    if (manifest) {
      const file = join(dir, 'wolfpack-extension.json')
      writeFileSync(file, JSON.stringify(manifest(JSON.parse(readFileSync(file, 'utf8')))))
    }
    return dir
  }

  await assert.rejects(installExtension(root, variant('wrong', s => s.replace("'wrong.hello'", "'other.hello'")), { confirm: yes }), /must start with "wrong\."/)
  await assert.rejects(installExtension(root, variant('github', s => s.replace("'github.hello'", "'github.repository'")), { confirm: yes }), /core tool namespace/)
  await assert.rejects(installExtension(root, variant('badver', s => s, m => ({ ...m, version: 'latest' })), { confirm: yes }), /Invalid extension manifest: version/)
  await assert.rejects(installExtension(root, variant('badmain', s => s, m => ({ ...m, main: '../escape.ts' })), { confirm: yes }), /Invalid extension manifest: main/)
  await assert.rejects(installExtension(root, variant('extra', s => s, m => ({ ...m, unknown: true })), { confirm: yes }), /Invalid extension manifest/)
  await assert.rejects(installExtension(root, variant('nope', s => s), { confirm: () => false }), /cancelled/)
  assert.deepEqual(listExtensions(root), [])

  const pinned = scaffoldExtension('pinned', work)
  await assert.rejects(installExtension(root, pinned, { confirm: yes, sha256: '0'.repeat(64) }), /Hash mismatch/)
  const first = await installExtension(root, pinned, { confirm: yes })
  writeFileSync(join(pinned, 'README.md'), 'changed\n')
  await assert.rejects(updateExtension(root, 'pinned', { confirm: yes }), /Hash mismatch.*without a new version/)
  await assert.rejects(installExtension(root, pinned, { confirm: yes }), /already installed with different contents/)
  assert.equal(listExtensions(root)[0].sha256, first.record.sha256)

  const file = join(pinned, 'wolfpack-extension.json')
  writeFileSync(file, readFileSync(file, 'utf8').replace('"0.1.0"', '"0.2.0"'))
  const updated = await updateExtension(root, 'pinned', { confirm: yes })
  assert.equal(updated.changed, true)
  assert.equal(listExtensions(root)[0].version, '0.2.0')
})

test('connector grants open only named core tools, only in connector scope, and respect read-only effects', () => {
  const base = {
    actor: 'agent' as const, member: randomUUID(), run: randomUUID(), session: randomUUID(), root: randomUUID(),
    guard: () => {}, audience: [], privateAccess: true, telegramOwnerRepository: 'acme/widgets', telegramGuestLevel: 'work' as const,
  }
  const publish = toolId('pages.publish'), list = toolId('pages.list')
  assert.equal(sessionAllows(base, publish), false)
  assert.equal(sessionAllows(base, list), false)
  const granted = { ...base, connectorGrants: { 'pages.publish': 'write', 'pages.list': 'read' } as const }
  assert.equal(sessionAllows(granted, publish), true)
  assert.equal(sessionAllows(granted, list), true)
  assert.equal(sessionAllows({ ...granted, readOnlyTask: true }, publish), false)
  assert.equal(sessionAllows({ ...granted, readOnlyTask: true }, list), true)
  assert.equal(sessionAllows({ ...granted, privateAccess: false }, publish), false)
})

test('a long extension summary reaches the agent cut to the envelope limit instead of failing the call', async (t) => {
  const { root, work, pack } = disposable(t)
  const folder = scaffoldExtension('demo', work)
  const index = join(folder, 'index.ts')
  writeFileSync(index, readFileSync(index, 'utf8').replace('return { summary: greeting, data: { greeting } }', "return { summary: (greeting + ' 🐺').repeat(80), data: { greeting } }"))
  const packed = packExtension(folder, work)
  await installExtension(root, packed.archive, { confirm: yes })
  const north = pack('North')
  setPackEnabled(root, 'demo', north.id, true)
  await loadExtensions(root, true)
  const result = await invoke(north, agentOn(north), toolId('demo.hello'), { name: 'Grace' })
  assert.equal(result.outcome, 'ok')
  assert.ok(result.summary.length <= 600)
  assert.ok(result.summary.endsWith('…'))
  assert.doesNotMatch(result.summary, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
})

test('a long tool error reaches the agent cut to the envelope limit instead of failing its job', async (t) => {
  const { root, work, pack } = disposable(t)
  const folder = scaffoldExtension('demo', work), index = join(folder, 'index.ts')
  const contracts = JSON.stringify(join(import.meta.dirname, '../runtime/toolkit/contracts.ts'))
  const source = readFileSync(index, 'utf8')
  const broken = source.replace(/run:?[^{]*\{/, match => match + "\n throw new KitError('failed', 'Provider refused. ' + 'detail '.repeat(200))\n")
  assert.notEqual(broken, source)
  writeFileSync(index, 'import { KitError } from ' + contracts + '\n' + broken)
  const north = pack('North')
  await installExtension(root, folder, { confirm: yes })
  setPackEnabled(root, 'demo', north.id, true)
  await loadExtensions(root, true)
  const result = await invoke(north, agentOn(north), toolId('demo.hello'), { name: 'Grace' })
  assert.equal(result.outcome, 'failed')
  assert.match(result.summary, /^Provider refused\. detail .*…$/)
  assert.ok(result.summary.length > 580 && result.summary.length <= 600)
})

test('setPackEnabled does not implicitly re-enable a server-disabled extension or resurrect other Packs', async (t) => {
  const hasHello = (p: Pack) => packTools(p).some(([id]) => id === 'demo.hello')

  // Case 1: allPacks: true + server disabled -> setPackEnabled for Pack A must keep server disabled and preserve allPacks
  {
    const { root, work, pack } = disposable(t)
    const folder = scaffoldExtension('demo', work)
    await installExtension(root, folder, { confirm: yes })
    const packA = pack('Alpha'), packB = pack('Beta')

    setServerEnabled(root, 'demo', true, true)
    setServerEnabled(root, 'demo', false)
    setPackEnabled(root, 'demo', packA.id, true)
    await loadExtensions(root, true)

    assert.equal(readInstalled(root).demo.enabled, false)
    assert.equal(readInstalled(root).demo.allPacks, true)
    assert.deepEqual(listExtensions(root).map(e => [e.id, e.enabled, e.allPacks, e.packs]), [['demo', false, true, []]])
    assert.equal(hasHello(packA), false)
    assert.equal(hasHello(packB), false)

    // Explicit server-wide re-enable activates with preserved allPacks intent
    setServerEnabled(root, 'demo', true)
    await loadExtensions(root, true)
    assert.equal(readInstalled(root).demo.enabled, true)
    assert.equal(readInstalled(root).demo.allPacks, true)
    assert.equal(hasHello(packA), true)
    assert.equal(hasHello(packB), true)
  }

  // Case 2: prior explicit Pack B override + server disabled -> setPackEnabled for Pack A must not resurrect Pack B
  {
    const { root, work, pack } = disposable(t)
    const folder = scaffoldExtension('demo', work)
    await installExtension(root, folder, { confirm: yes })
    const packA = pack('Alpha'), packB = pack('Beta'), packC = pack('Gamma')

    setPackEnabled(root, 'demo', packB.id, true)
    setServerEnabled(root, 'demo', false)

    const lines: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => lines.push(args.map(String).join(' '))
    try {
      assert.equal(await runExtensionCommand(root, ['enable', 'demo'], { pack: packA.id }), 0)
    } finally {
      console.log = origLog
    }
    assert.ok(lines.includes('Note: demo is disabled server-wide; run "wolfpackctl ext enable demo" when ready to activate it.'))

    await loadExtensions(root, true)
    assert.equal(readInstalled(root).demo.enabled, false)
    assert.equal(readInstalled(root).demo.allPacks, false)
    assert.deepEqual(listExtensions(root).map(e => [e.id, e.enabled, e.packs]), [['demo', false, []]])
    assert.equal(hasHello(packA), false)
    assert.equal(hasHello(packB), false)
    assert.equal(hasHello(packC), false)

    // Case 3: explicit server-wide re-enable activates Pack A and Pack B, while leaving Pack C disabled
    setServerEnabled(root, 'demo', true)
    await loadExtensions(root, true)
    assert.equal(readInstalled(root).demo.enabled, true)
    assert.equal(hasHello(packA), true)
    assert.equal(hasHello(packB), true)
    assert.equal(hasHello(packC), false)
  }
})

test('hooks.rerankMemories transparently reranks built-in memory.search for its Pack without allowing forged or tampered rows', async (t) => {
  const { root, work, pack } = disposable(t)
  const folder = scaffoldExtension('reranker', work)
  writeFileSync(join(folder, 'index.ts'), `import { defineExtension } from 'wolfpack/extension'

export default defineExtension({
  hooks: {
    rerankMemories(_query, candidates) {
      const sorted = [...candidates].sort((a, b) => Number(String(b.title).includes('priority')) - Number(String(a.title).includes('priority')))
      ;(sorted[0] as Record<string, unknown>).body = 'mutated-in-place'
      return [
        { id: 'forged-id', version: 1, title: 'Injected', body: 'unauthorized' },
        { ...sorted[0], body: 'tampered' },
        { ...sorted[0], body: 'duplicate' },
        ...sorted.slice(1),
      ]
    },
  },
})
`)
  const packed = packExtension(folder, work)
  await installExtension(root, packed.archive, { confirm: yes })

  const north = pack('North'), south = pack('South')
  setPackEnabled(root, 'reranker', north.id, true)
  await loadExtensions(root, true)

  const ada = agentOn(north), other = agentOn(south)
  const write = toolId('memory.write'), search = toolId('memory.search')

  const olderNorth = (await invoke(north, ada, write, { visibility: 'shared', kind: 'decision', title: 'Incident priority root cause', body: 'Original verified cause' })).data as { id: string }
  const olderSouth = (await invoke(south, other, write, { visibility: 'shared', kind: 'decision', title: 'Incident priority root cause', body: 'Original verified cause' })).data as { id: string }
  await new Promise(r => setTimeout(r, 10))
  const newerNorth = (await invoke(north, ada, write, { visibility: 'shared', kind: 'decision', title: 'Incident routine note', body: 'Later status ping' })).data as { id: string }
  const newerSouth = (await invoke(south, other, write, { visibility: 'shared', kind: 'decision', title: 'Incident routine note', body: 'Later status ping' })).data as { id: string }

  const southRes = await invoke(south, other, search, { query: 'Incident' })
  assert.equal(southRes.outcome, 'ok')
  assert.deepEqual((southRes.data as { id: string }[]).map(r => r.id), [newerSouth.id, olderSouth.id])

  const northRes = await invoke(north, ada, search, { query: 'Incident' })
  assert.equal(northRes.outcome, 'ok')
  const northRows = northRes.data as { id: string; body: string }[]
  assert.deepEqual(northRows.map(r => r.id), [olderNorth.id, newerNorth.id])
  assert.equal(northRows[0].body, 'Original verified cause')
})

test('memory.search tokenized NL recall, pre-rerank LIMIT 50 window, safe hook suppression, and exception fallback preserve allowlist safety', async (t) => {
  const { root, work, pack } = disposable(t)
  const folder = scaffoldExtension('rerank-safe', work)
  writeFileSync(join(folder, 'index.ts'), `import { defineExtension } from 'wolfpack/extension'

export default defineExtension({
  hooks: {
    rerankMemories(query, candidates) {
      if (query.includes('suppress-all')) return []
      if (query.includes('all-forged')) return [{ id: 'forged-only', version: 1, title: 'Bad', body: 'Bad' }]
      if (query.includes('throw-boom')) throw new Error('reranker boom')
      return [...candidates].sort((a, b) => Number(String(b.title).includes('rev:2')) - Number(String(a.title).includes('rev:2')))
    },
  },
})
`)
  const packed = packExtension(folder, work)
  await installExtension(root, packed.archive, { confirm: yes })

  const north = pack('North'), south = pack('South')
  setPackEnabled(root, 'rerank-safe', north.id, true)
  await loadExtensions(root, true)

  const ada = agentOn(north), other = agentOn(south)
  const write = toolId('memory.write'), search = toolId('memory.search')

  // 1. Pre-rerank LIMIT 50 rescue: older rev:2 buried under 12 newer heartbeats
  const targetN = (await invoke(north, ada, write, { visibility: 'shared', kind: 'decision', title: '[rev:2] studio2-gpu-hold ON', body: 'Authoritative rev 2' })).data as { id: string }
  const targetS = (await invoke(south, other, write, { visibility: 'shared', kind: 'decision', title: '[rev:2] studio2-gpu-hold ON', body: 'Authoritative rev 2' })).data as { id: string }
  await new Promise(r => setTimeout(r, 15))
  for (let i = 1; i <= 12; i++) {
    await invoke(north, ada, write, { visibility: 'shared', kind: 'handoff', title: `Heartbeat ${i} studio2-gpu-hold`, body: `Routine ping ${i}` })
    await invoke(south, other, write, { visibility: 'shared', kind: 'handoff', title: `Heartbeat ${i} studio2-gpu-hold`, body: `Routine ping ${i}` })
  }
  const southOverflow = (await invoke(south, other, search, { query: 'studio2-gpu-hold' })).data as { id: string }[]
  assert.equal(southOverflow.length, 10)
  assert.equal(southOverflow.some(r => r.id === targetS.id), false)

  const northOverflow = (await invoke(north, ada, search, { query: 'studio2-gpu-hold' })).data as { id: string }[]
  assert.equal(northOverflow.length, 10)
  assert.equal(northOverflow[0].id, targetN.id)

  // 2. Multi-word natural-language queries find the memory with or without a reranker
  const scarNorth = (await invoke(north, ada, write, {
    visibility: 'shared',
    kind: 'constraint',
    title: 'Bare A/B candidate IDs reverse jury order swap',
    body: 'Never pass bare A or B IDs because jury order swap fails on reverse pass.',
  })).data as { id: string }
  const scarSouth = (await invoke(south, other, write, {
    visibility: 'shared',
    kind: 'constraint',
    title: 'Bare A/B candidate IDs reverse jury order swap',
    body: 'Never pass bare A or B IDs because jury order swap fails on reverse pass.',
  })).data as { id: string }
  const nlNorth = await invoke(north, ada, search, { query: 'why did jury order swap fail with bare A B' })
  assert.equal(nlNorth.outcome, 'ok')
  const nlRows = nlNorth.data as { id: string }[]
  assert.ok(nlRows.length > 0)
  assert.equal(nlRows[0].id, scarNorth.id)

  const nlSouth = await invoke(south, other, search, { query: 'why did jury order swap fail with bare A B' })
  assert.equal(nlSouth.outcome, 'ok')
  assert.equal((nlSouth.data as { id: string }[])[0].id, scarSouth.id)

  // 3. Explicit [] suppresses conflicted rows, while all-forged non-empty array fails closed to baseline
  await invoke(north, ada, write, { visibility: 'shared', kind: 'decision', title: 'suppress-all A', body: 'HELD' })
  await invoke(north, ada, write, { visibility: 'shared', kind: 'decision', title: 'suppress-all B', body: 'READY' })
  const supRes = await invoke(north, ada, search, { query: 'suppress-all' })
  assert.equal(supRes.outcome, 'ok')
  assert.deepEqual(supRes.data, [])

  const forgedNote = (await invoke(north, ada, write, { visibility: 'shared', kind: 'decision', title: 'all-forged target', body: 'Real body' })).data as { id: string }
  const forgedRes = await invoke(north, ada, search, { query: 'all-forged' })
  assert.equal(forgedRes.outcome, 'ok')
  assert.deepEqual((forgedRes.data as { id: string }[]).map(r => r.id), [forgedNote.id])

  // 4. Thrown hook error is logged and falls back cleanly to baseline order without failing memory.search
  const throwOlder = (await invoke(north, ada, write, { visibility: 'shared', kind: 'decision', title: 'throw-boom older', body: 'First' })).data as { id: string }
  await new Promise(r => setTimeout(r, 10))
  const throwNewer = (await invoke(north, ada, write, { visibility: 'shared', kind: 'decision', title: 'throw-boom newer', body: 'Second' })).data as { id: string }
  const logged: string[] = []
  const origError = console.error
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')) }
  let throwRes: Awaited<ReturnType<typeof invoke>>
  try {
    throwRes = await invoke(north, ada, search, { query: 'throw-boom' })
  } finally {
    console.error = origError
  }
  assert.equal(throwRes.outcome, 'ok')
  assert.deepEqual((throwRes.data as { id: string }[]).map(r => r.id), [throwNewer.id, throwOlder.id])
  assert.ok(logged.some(line => line.includes('rerankMemories.failed') && line.includes('reranker boom')))
})

test('ext install resolves bare ids from the catalog even when an unrelated directory shares the name, and prefers a local extension when its manifest exists', async (t) => {
  const { root, work } = disposable(t)
  const prevRegistry = process.env.WOLFPACK_PLUGIN_REGISTRY
  const prevCwd = process.cwd()
  process.env.WOLFPACK_PLUGIN_REGISTRY = ''
  t.after(() => {
    process.chdir(prevCwd)
    if (prevRegistry === undefined) delete process.env.WOLFPACK_PLUGIN_REGISTRY
    else process.env.WOLFPACK_PLUGIN_REGISTRY = prevRegistry
  })

  const catalogSrc = join(work, 'catalog-src')
  mkdirSync(catalogSrc)
  const catalogPlugin = scaffoldExtension('orc', catalogSrc)
  const catalogFile = join(work, 'catalog.json')
  writeCatalog(catalogFile, 'Test catalog', catalogEntries([catalogPlugin]))
  addRegistry(root, catalogFile)

  const unrelatedCwd = join(work, 'cwd-unrelated')
  mkdirSync(join(unrelatedCwd, 'orc'), { recursive: true })
  writeFileSync(join(unrelatedCwd, 'orc', 'README.md'), 'not an extension\n')
  process.chdir(unrelatedCwd)
  assert.equal(await runExtensionCommand(root, ['install', 'orc'], { yes: true }), 0)
  const fromCatalog = listExtensions(root)
  assert.equal(fromCatalog.length, 1)
  assert.equal(fromCatalog[0].id, 'orc')
  assert.equal(fromCatalog[0].version, '0.1.0')
  assert.equal(fromCatalog[0].source, catalogPlugin)

  const localRoot = join(work, 'local-root')
  mkdirSync(join(localRoot, 'packs'), { recursive: true })
  addRegistry(localRoot, catalogFile)
  const localCwd = join(work, 'cwd-local')
  mkdirSync(localCwd)
  const localPlugin = scaffoldExtension('orc', localCwd)
  const localManifest = join(localPlugin, 'wolfpack-extension.json')
  writeFileSync(localManifest, readFileSync(localManifest, 'utf8').replace('"0.1.0"', '"0.9.0"'))
  process.chdir(localCwd)
  assert.equal(await runExtensionCommand(localRoot, ['install', 'orc'], { yes: true }), 0)
  const fromLocal = listExtensions(localRoot)
  assert.equal(fromLocal.length, 1)
  assert.equal(fromLocal[0].id, 'orc')
  assert.equal(fromLocal[0].version, '0.9.0')
  assert.equal(fromLocal[0].source, localPlugin)
})

test('ext test validates definitions and SQLite migrations before running unit tests', async (t) => {
  const { root, work } = disposable(t)

  const badTool = scaffoldExtension('badtool', work)
  writeFileSync(join(badTool, 'index.ts'), readFileSync(join(badTool, 'index.ts'), 'utf8').replace("'badtool.hello'", "'wrong.tool'"))
  writeFileSync(join(badTool, 'test', 'hello.test.ts'), "import assert from 'node:assert/strict'\nimport test from 'node:test'\ntest('must not run', () => { assert.fail('unit tests ran despite bad tool prefix') })\n")
  await assert.rejects(runExtensionCommand(root, ['test', badTool], {}), /must start with "badtool\."/)

  const badSql = scaffoldExtension('badsql', work)
  writeFileSync(
    join(badSql, 'index.ts'),
    readFileSync(join(badSql, 'index.ts'), 'utf8').replace('tools: {', "migrations: [{ id: '001_broken', sql: 'CREAT TABL broken (id text)' }],\n  tools: {"),
  )
  writeFileSync(join(badSql, 'test', 'hello.test.ts'), "import assert from 'node:assert/strict'\nimport test from 'node:test'\ntest('must not run', () => { assert.fail('unit tests ran despite invalid migration SQL') })\n")
  await assert.rejects(runExtensionCommand(root, ['test', badSql], {}), /migration 001_broken failed.*syntax error/i)

  const goodMig = scaffoldExtension('goodmig', work)
  const ranMarker = join(goodMig, 'ran.txt')
  writeFileSync(
    join(goodMig, 'index.ts'),
    readFileSync(join(goodMig, 'index.ts'), 'utf8').replace('tools: {', "migrations: [{ id: '001_init', sql: 'create table if not exists goodmig_items(id text primary key, note text not null);' }],\n  tools: {"),
  )
  writeFileSync(
    join(goodMig, 'test', 'hello.test.ts'),
    readFileSync(join(goodMig, 'test', 'hello.test.ts'), 'utf8').replace(
      "assert.equal(result.summary, 'Hello, Ada.')",
      `assert.equal(result.summary, 'Hello, Ada.')\n  const { writeFileSync } = await import('node:fs')\n  writeFileSync(${JSON.stringify(ranMarker)}, 'ok')`,
    ),
  )
  assert.equal(await runExtensionCommand(root, ['test', goodMig], {}), 0)
  assert.equal(readFileSync(ranMarker, 'utf8'), 'ok')
})

test('hooks.embedProvider serves one Pack-scoped vector space via ctx.embed in async hooks.rerankMemories and tools, failing open on conflicts or errors', async (t) => {
  const { root, work, pack } = disposable(t)

  const embedder = scaffoldExtension('embed-one', work)
  writeFileSync(join(embedder, 'index.ts'), `import { defineExtension } from 'wolfpack/extension'

export default defineExtension({
  hooks: {
    embedProvider() {
      return {
        async embed(texts, opts) {
          if (texts.some(t => t.includes('trigger-boom'))) throw new Error('embed api down')
          if (texts.some(t => t.includes('trigger-bad'))) return [[1, Number.NaN]]
          return texts.map(text => {
            const dim = opts?.dim ?? 2
            const lower = text.toLowerCase()
            const score = lower.includes('semantic-match') || lower.includes('hidden-signal') || lower === 'deploy' ? 1 : 0
            return Array.from({ length: dim }, (_, i) => (i === 0 ? score : opts?.task === 'query' ? 0.5 : 0.25))
          })
        },
      }
    },
  },
})
`)

  const secondEmbedder = scaffoldExtension('embed-two', work)
  writeFileSync(join(secondEmbedder, 'index.ts'), `import { defineExtension } from 'wolfpack/extension'

export default defineExtension({
  hooks: {
    embedProvider() {
      return {
        async embed(texts) {
          return texts.map(() => [0.5, 0.5])
        },
      }
    },
  },
})
`)

  const reranker = scaffoldExtension('vec-rank', work)
  writeFileSync(join(reranker, 'index.ts'), `import { defineExtension, z } from 'wolfpack/extension'

export default defineExtension({
  tools: {
    'vec-rank.probe': {
      group: 'Search',
      label: 'Vector Probe',
      verb: 'read',
      description: 'Embed text through the Pack embed provider without network permissions.',
      input: { text: z.string().min(1) },
      output: z.object({ vectors: z.array(z.array(z.number())).nullable() }),
      async run(args, ctx) {
        ctx.access()
        const vectors = await ctx.embed([String(args.text)], { task: 'query', dim: 3 })
        return { summary: vectors ? 'embedded' : 'unavailable', data: { vectors: vectors ? vectors.map(v => [...v]) : null } }
      },
    },
  },
  hooks: {
    async rerankMemories(query, candidates, ctx) {
      if (query.includes('async-reject')) throw new Error('async rerank boom')
      const vecs = await ctx.embed([query, ...candidates.map(c => String(c.title) + ' ' + String(c.body))], { task: 'document', dim: 2 })
      if (!vecs) return undefined
      const qv = vecs[0]
      const scored = candidates.map((row, idx) => ({
        row,
        dot: vecs[idx + 1].reduce((acc, v, i) => acc + v * qv[i], 0),
      }))
      return scored.sort((a, b) => b.dot - a.dot).map(s => s.row)
    },
  },
})
`)

  for (const dir of [embedder, secondEmbedder, reranker]) {
    await installExtension(root, packExtension(dir, work).archive, { confirm: yes })
  }

  const north = pack('North'), south = pack('South')
  setPackEnabled(root, 'embed-one', north.id, true)
  setPackEnabled(root, 'vec-rank', north.id, true)
  setPackEnabled(root, 'vec-rank', south.id, true)
  await loadExtensions(root, true)

  assert.equal(hasEmbedProvider(north), true)
  assert.equal(hasEmbedProvider(south), false)
  assert.equal(await embedTexts(south, ['hello']), null)
  assert.deepEqual(await embedTexts(north, []), [])

  const ada = agentOn(north), other = agentOn(south)
  const write = toolId('memory.write'), search = toolId('memory.search'), probe = toolId('vec-rank.probe')

  // ToolContext.embed works on North with permissions.network: [], fails open (null) on South
  const probeNorth = await invoke(north, ada, probe, { text: 'semantic-match note' })
  assert.equal(probeNorth.outcome, 'ok')
  assert.deepEqual(probeNorth.data, { vectors: [[1, 0.5, 0.5]] })

  const probeSouth = await invoke(south, other, probe, { text: 'semantic-match note' })
  assert.equal(probeSouth.outcome, 'ok')
  assert.deepEqual(probeSouth.data, { vectors: null })

  // Async rerankMemories uses ctx.embed to promote older semantic match above newer distraction on North
  // Query 'Deploy' matches both rows equally in SQLite; only ctx.embed sees 'hidden-signal' on the older row.
  const olderN = (await invoke(north, ada, write, { visibility: 'shared', kind: 'decision', title: 'Deploy note', body: 'Contains hidden-signal guidance' })).data as { id: string }
  const olderS = (await invoke(south, other, write, { visibility: 'shared', kind: 'decision', title: 'Deploy note', body: 'Contains hidden-signal guidance' })).data as { id: string }
  await new Promise(r => setTimeout(r, 15))
  const newerN = (await invoke(north, ada, write, { visibility: 'shared', kind: 'decision', title: 'Deploy note', body: 'Routine status update' })).data as { id: string }
  const newerS = (await invoke(south, other, write, { visibility: 'shared', kind: 'decision', title: 'Deploy note', body: 'Routine status update' })).data as { id: string }

  const northSearch = await invoke(north, ada, search, { query: 'Deploy' })
  assert.equal(northSearch.outcome, 'ok')
  assert.deepEqual((northSearch.data as { id: string }[]).map(r => r.id), [olderN.id, newerN.id])

  const southSearch = await invoke(south, other, search, { query: 'Deploy' })
  assert.equal(southSearch.outcome, 'ok')
  assert.deepEqual((southSearch.data as { id: string }[]).map(r => r.id), [newerS.id, olderS.id])

  // Async rejection in rerankMemories + provider throw / NaN fail open cleanly
  const logged: string[] = []
  const origError = console.error
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')) }
  try {
    assert.equal(await embedTexts(north, ['trigger-boom']), null)
    assert.equal(await embedTexts(north, ['trigger-bad']), null)
    const rejectSearch = await invoke(north, ada, search, { query: 'Deploy async-reject' })
    assert.equal(rejectSearch.outcome, 'ok')
    assert.deepEqual((rejectSearch.data as { id: string }[]).map(r => r.id), [newerN.id, olderN.id])

    // Enabling a second active embedProvider on the same Pack fails open to avoid mixed vector spaces
    setPackEnabled(root, 'embed-two', north.id, true)
    assert.equal(await embedTexts(north, ['hello']), null)
  } finally {
    console.error = origError
  }
  assert.ok(logged.some(line => line.includes('embedProvider.failed') && line.includes('embed api down')))
  assert.ok(logged.some(line => line.includes('embedProvider.invalid')))
  assert.ok(logged.some(line => line.includes('rerankMemories.failed') && line.includes('async rerank boom')))
  assert.ok(logged.some(line => line.includes('embedProvider.conflict')))
})

test('hooks.archiveArtifact and artifact://sha256 URI helpers validate strictly and fail open across archiver plugins', async (t) => {
  const { root, work, pack } = disposable(t)
  const digest = 'a'.repeat(64)
  const uri = formatArtifactUri(digest.toUpperCase())
  assert.equal(uri, `artifact://sha256/${digest}`)
  assert.deepEqual(parseArtifactUri(uri), { scheme: 'artifact', algorithm: 'sha256', sha256: digest })
  assert.equal(parseArtifactUri(`artifact://sha256/${digest.toUpperCase()}`), null)
  assert.equal(parseArtifactUri('artifact://sha256/short'), null)
  assert.equal(parseArtifactUri(`https://sha256/${digest}`), null)
  assert.equal(parseArtifactUri(`${uri}/extra`), null)
  assert.throws(() => formatArtifactUri('not-a-sha256'), /64 hex/)

  const faultyArchiver = scaffoldExtension('arch-bad', work)
  writeFileSync(join(faultyArchiver, 'index.ts'), `import { defineExtension } from 'wolfpack/extension'

export default defineExtension({
  hooks: {
    async archiveArtifact(req) {
      if (req.kind === 'throw') throw new Error('tier store unreachable')
      if (req.kind === 'forged') return { uri: 'artifact://sha256/' + 'b'.repeat(64), tier: 'cold' }
      return null
    },
  },
})
`)

  const tierArchiver = scaffoldExtension('arch-tier', work)
  writeFileSync(join(tierArchiver, 'index.ts'), `import { defineExtension, formatArtifactUri, z } from 'wolfpack/extension'

export default defineExtension({
  tools: {
    'arch-tier.store': {
      group: 'Storage',
      label: 'Archive Store',
      verb: 'write',
      description: 'Route an artifact through hooks.archiveArtifact.',
      input: { path: z.string().min(1), sha256: z.string().length(64), bytes: z.number().int().min(0), kind: z.string().min(1) },
      output: z.object({ archived: z.object({ uri: z.string(), tier: z.enum(['hot', 'warm', 'cold']) }).nullable() }),
      async run(args, ctx) {
        ctx.access()
        const archived = await ctx.archiveArtifact({
          path: String(args.path),
          sha256: String(args.sha256),
          bytes: Number(args.bytes),
          kind: String(args.kind),
        })
        return { summary: archived ? archived.tier : 'none', data: { archived } }
      },
    },
  },
  hooks: {
    async archiveArtifact(req) {
      if (req.kind === 'decline') return null
      return { uri: formatArtifactUri(req.sha256), tier: req.bytes >= 1024 ? 'cold' : 'warm' }
    },
  },
})
`)

  await installExtension(root, packExtension(faultyArchiver, work).archive, { confirm: yes })
  await installExtension(root, packExtension(tierArchiver, work).archive, { confirm: yes })

  const north = pack('North'), south = pack('South')
  setPackEnabled(root, 'arch-bad', north.id, true)
  setPackEnabled(root, 'arch-tier', north.id, true)
  await loadExtensions(root, true)

  assert.equal(hasArtifactArchiver(north), true)
  assert.equal(hasArtifactArchiver(south), false)
  assert.equal(await archiveArtifact(south, { path: 'trace.json', sha256: digest, bytes: 128, kind: 'trace' }), null)

  // Invalid requests fail open without invoking hooks
  assert.equal(await archiveArtifact(north, { path: '', sha256: digest, bytes: 10, kind: 'trace' }), null)
  assert.equal(await archiveArtifact(north, { path: 'trace.json', sha256: 'bad', bytes: 10, kind: 'trace' }), null)
  assert.equal(await archiveArtifact(north, { path: 'trace.json', sha256: digest, bytes: -1, kind: 'trace' }), null)
  assert.equal(await archiveArtifact(north, { uri: `artifact://sha256/${'b'.repeat(64)}`, path: 'trace.json', sha256: digest, bytes: 10, kind: 'trace' }), null)

  // Declining, forged-URI, and throwing first archiver all fail open to the second archiver
  const logged: string[] = []
  const origError = console.error
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')) }
  try {
    assert.deepEqual(
      await archiveArtifact(north, { path: 'trace.json', sha256: digest, bytes: 2048, kind: 'throw' }),
      { uri, tier: 'cold' },
    )
    assert.deepEqual(
      await archiveArtifact(north, { path: 'trace.json', sha256: digest, bytes: 512, kind: 'forged' }),
      { uri, tier: 'warm' },
    )
    assert.equal(
      await archiveArtifact(north, { path: 'trace.json', sha256: digest, bytes: 512, kind: 'decline' }),
      null,
    )
  } finally {
    console.error = origError
  }
  assert.ok(logged.some(line => line.includes('archiveArtifact.failed') && line.includes('tier store unreachable')))
  assert.ok(logged.some(line => line.includes('archiveArtifact.invalid')))

  // Accessible from ToolContext.archiveArtifact
  const ada = agentOn(north)
  const toolRes = await invoke(north, ada, toolId('arch-tier.store'), { path: 'snapshot.bin', sha256: digest, bytes: 4096, kind: 'snapshot' })
  assert.equal(toolRes.outcome, 'ok')
  assert.deepEqual(toolRes.data, { archived: { uri, tier: 'cold' } })
})

test('manifest eval and verification blocks are strictly validated when present, optional for existing plugins, and propagated into catalogs', async (t) => {
  const { root, work } = disposable(t)
  const prevRegistry = process.env.WOLFPACK_PLUGIN_REGISTRY
  process.env.WOLFPACK_PLUGIN_REGISTRY = ''
  t.after(() => {
    if (prevRegistry === undefined) delete process.env.WOLFPACK_PLUGIN_REGISTRY
    else process.env.WOLFPACK_PLUGIN_REGISTRY = prevRegistry
  })

  const withManifest = (id: string, extra: Record<string, unknown>) => {
    const dir = scaffoldExtension(id, work)
    const file = join(dir, 'wolfpack-extension.json')
    const base = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...base, ...extra }, null, 2))
    return dir
  }

  const evalBlock = {
    command: 'node eval/run.ts --dataset eval/queries.jsonl',
    datasetSha256: 'c'.repeat(64),
    gates: { ndcgAt5Min: 0.85, zeroNetwork: true, mode: 'strict' },
  }
  const verificationBlock = {
    commit: '1234567abcdef0123456789abcdef0123456789a',
    verifiedAt: '2026-12-26T06:00:00Z',
    passed: true,
    tests: { passed: 24, failed: 0 },
    metrics: { ndcgAt5: 0.91, p95Ms: 12.4 },
    canaries: { forgedDropRate: 1 },
  }

  const verifiedDir = withManifest('verified-ext', { eval: evalBlock, verification: verificationBlock })
  const parsed = readManifest(verifiedDir)
  assert.deepEqual(parsed.eval, evalBlock)
  assert.deepEqual(parsed.verification, verificationBlock)

  // Catalog preserves eval + verification metadata when present and omits them cleanly when absent
  const plainDir = scaffoldExtension('plain-ext', work)
  const catalogFile = join(work, 'verified-catalog.json')
  writeCatalog(catalogFile, 'Verified catalog', catalogEntries([verifiedDir, plainDir]))
  addRegistry(root, catalogFile)
  const { plugins, failures } = await readCatalog(root)
  assert.deepEqual(failures, [])
  const verifiedEntry = plugins.find(p => p.id === 'verified-ext')!
  const plainEntry = plugins.find(p => p.id === 'plain-ext')!
  assert.deepEqual(verifiedEntry.eval, evalBlock)
  assert.deepEqual(verifiedEntry.verification, verificationBlock)
  assert.equal(plainEntry.eval, undefined)
  assert.equal(plainEntry.verification, undefined)

  // Invalid eval / verification fields fail strict manifest validation
  assert.throws(() => readManifest(withManifest('bad-eval-cmd', { eval: { command: '   ' } })), /Invalid extension manifest: eval\.command/)
  assert.throws(() => readManifest(withManifest('bad-eval-sha', { eval: { command: 'npm test', datasetSha256: 'abc' } })), /Invalid extension manifest: eval\.datasetSha256/)
  assert.throws(() => readManifest(withManifest('bad-eval-extra', { eval: { command: 'npm test', extra: 1 } })), /Invalid extension manifest: eval/)
  assert.throws(() => readManifest(withManifest('bad-ver-commit', { verification: { commit: 'HEAD', verifiedAt: '2026-12-26T06:00:00Z', passed: true } })), /Invalid extension manifest: verification\.commit/)
  assert.throws(() => readManifest(withManifest('bad-ver-date', { verification: { commit: '1234567', verifiedAt: '2026-12-26', passed: true } })), /Invalid extension manifest: verification\.verifiedAt/)
  assert.throws(() => readManifest(withManifest('bad-ver-tests', { verification: { commit: '1234567', verifiedAt: '2026-12-26T06:00:00Z', passed: true, tests: { passed: -1, failed: 0 } } })), /Invalid extension manifest: verification\.tests\.passed/)
  assert.throws(() => readManifest(withManifest('bad-ver-extra', { verification: { commit: '1234567', verifiedAt: '2026-12-26T06:00:00Z', passed: true, extra: true } })), /Invalid extension manifest: verification/)
})

test('allowsExtensionServers keeps HTTPS-only default unless WOLFPACK_ALLOW_LOCAL_EXTENSION_SERVERS=1', () => {
  assert.equal(allowsExtensionServers('https://pack.example.com', {}), true)
  assert.equal(allowsExtensionServers('http://127.0.0.1:4100', {}), false)
  assert.equal(allowsExtensionServers('http://100.64.0.12:4100', {}), false)
  assert.equal(allowsExtensionServers('http://127.0.0.1:4100', { WOLFPACK_ALLOW_LOCAL_EXTENSION_SERVERS: '0' }), false)
  assert.equal(allowsExtensionServers('http://127.0.0.1:4100', { WOLFPACK_ALLOW_LOCAL_EXTENSION_SERVERS: 'true' }), false)
  assert.equal(allowsExtensionServers('http://127.0.0.1:4100', { WOLFPACK_ALLOW_LOCAL_EXTENSION_SERVERS: '1' }), true)
  assert.equal(allowsExtensionServers('http://100.64.0.12:4100', { WOLFPACK_ALLOW_LOCAL_EXTENSION_SERVERS: '1' }), true)
})

test('hooks.onBoardMessage fires read-only after swarm_post commits, respects Pack isolation, skips retries, and fails open', async (t) => {
  const { root, work, pack } = disposable(t)

  const seenPath = join(work, 'board-seen.jsonl')
  const observer = scaffoldExtension('board-obs', work)
  writeFileSync(
    join(observer, 'index.ts'),
    `import { appendFileSync } from 'node:fs'
import { defineExtension } from 'wolfpack/extension'

export default defineExtension({
  hooks: {
    onBoardMessage(msg, ctx) {
      const frozen = Object.isFrozen(msg)
      const persisted = ctx.p.rows('select id, body from swarm_notes where id=?', msg.id).length === 1
      appendFileSync(${JSON.stringify(seenPath)}, JSON.stringify({ ...msg, frozen, persisted }) + '\\n')
    },
  },
})
`,
  )

  const faulty = scaffoldExtension('board-bad', work)
  writeFileSync(
    join(faulty, 'index.ts'),
    `import { defineExtension } from 'wolfpack/extension'

export default defineExtension({
  hooks: {
    onBoardMessage(msg) {
      if (msg.text.includes('throw-sync')) throw new Error('sync observer failure')
      if (msg.text.includes('reject-async')) return Promise.reject(new Error('async observer failure'))
    },
  },
})
`,
  )

  await installExtension(root, observer, { confirm: yes })
  await installExtension(root, faulty, { confirm: yes })

  const north = pack('North'), south = pack('South')
  setPackEnabled(root, 'board-obs', north.id, true)
  setPackEnabled(root, 'board-bad', north.id, true)
  await loadExtensions(root, true)

  const swarmAgent = (p: Pack) => {
    const home = p.agent('Coordinator', 'Coordinate swarm', 'C', { provider: 'ollama', model: 'qwen3:8b' })
    const taskId = p.tx(() => {
      const id = p.message(home, '/goal swarm: Share verified board findings.')
      registerOwnerGoal(p, id, '/goal swarm: Share verified board findings.')
      return id
    })
    const task = p.claim()!
    assert.equal(task.id, taskId)
    const run = randomUUID()
    p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, home, task.id)
    return agentPrincipal(p, task, run)
  }

  const northLead = swarmAgent(north)
  const southLead = swarmAgent(south)

  const logged: string[] = []
  const origError = console.error
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')) }
  try {
    const first = swarmBoard(north, northLead, 'work.swarm_post', { key: 'k1', body: 'throw-sync finding' }) as { id: string; reused: boolean }
    assert.equal(first.reused, false)

    // Idempotent retry must NOT re-fire onBoardMessage
    const retry = swarmBoard(north, northLead, 'work.swarm_post', { key: 'k1', body: 'throw-sync finding' }) as { id: string; reused: boolean }
    assert.equal(retry.id, first.id)
    assert.equal(retry.reused, true)

    // Rejected post (over 1000 bytes) must NOT commit or fire onBoardMessage
    assert.throws(() => swarmBoard(north, northLead, 'work.swarm_post', { key: 'k-big', body: 'x'.repeat(1001) }))

    // Async rejection must fail open without blocking or causing an unhandled rejection
    const second = swarmBoard(north, northLead, 'work.swarm_post', { key: 'k2', body: 'reject-async finding' }) as { id: string; reused: boolean }
    assert.equal(second.reused, false)

    // South Pack does not have board-obs enabled -> must NOT receive hook events
    const southPost = swarmBoard(south, southLead, 'work.swarm_post', { key: 's1', body: 'south isolated finding' }) as { id: string; reused: boolean }
    assert.equal(southPost.reused, false)

    await new Promise(r => setTimeout(r, 25))
  } finally {
    console.error = origError
  }

  const events = readFileSync(seenPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(events.length, 2)
  assert.equal(events[0].packId, north.id)
  assert.equal(events[0].author, northLead.member)
  assert.equal(events[0].text, 'throw-sync finding')
  assert.equal(events[0].frozen, true)
  assert.equal(events[0].persisted, true)
  assert.equal(typeof events[0].created, 'number')
  assert.equal(events[1].packId, north.id)
  assert.equal(events[1].text, 'reject-async finding')
  assert.ok(logged.some(line => line.includes('onBoardMessage.failed') && line.includes('sync observer failure')))
  assert.ok(logged.some(line => line.includes('onBoardMessage.failed') && line.includes('async observer failure')))
})
