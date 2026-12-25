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
import { addRegistry, catalogEntries, writeCatalog } from '../runtime/extensions/catalog.ts'
import { loadExtensions, resetExtensions } from '../runtime/extensions/registry.ts'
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
