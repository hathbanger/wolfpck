import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { saveWorkspace, resolveWorkspace } from '../runtime/pack-config.ts'
import { syncHomebase, toolkitCommand } from '../runtime/toolkit/host.ts'
import { queue, tick } from '../runtime/toolkit/sources.ts'
import { localEmbeddings } from '../runtime/embeddings.ts'
import type { PackGraph } from '../runtime/toolkit/graph.ts'

test('homebases automatically enroll, retain source permissions and maintain inferred graph coverage across edits and restart', async (ctx) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), 'wolf-repositories-')),
  )
  const packs = join(dir, 'profile', 'packs'),
    root = join(dir, 'repo'),
    replacement = join(dir, 'replacement')
  await mkdir(root)
  await mkdir(replacement)
  await mkdir(packs, { recursive: true })
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q')
  await writeFile(join(root, 'main.ts'), "import './worker'\n")
  await writeFile(join(root, 'worker.ts'), 'export const run = 1\n')
  git('add', '.')
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'fixture',
  )
  const head = git('rev-parse', 'HEAD')
  await mkdir(join(root, 'graphify-out'))
  const fixture = (sha: string) =>
    writeFile(
      join(root, 'graphify-out', 'graph.json'),
      JSON.stringify({
        built_at_commit: sha,
        nodes: [
          { id: 'a', label: 'Main', source_file: 'main.ts' },
          { id: 'b', label: 'Worker', source_file: 'worker.ts' },
        ],
        links: [
          {
            source: 'a',
            target: 'b',
            relation: 'dispatches',
            confidence: 'INFERRED',
          },
        ],
      }),
    )
  await fixture('a'.repeat(40))
  const id = randomUUID()
  let p = new Pack(packs, id, 'First')
  const other = new Pack(packs, randomUUID(), 'Other')
  ctx.mock.method(
    localEmbeddings,
    'embed',
    async (_model: unknown, inputs: string[]) => inputs.map(() => [0.8, 0.6]),
  )
  try {
    const setup = (p: Pack, homebase: string) =>
      saveWorkspace(p, 'Test', resolveWorkspace({ homebase }, packs).settings)
    setup(p, root)
    setup(other, replacement)
    await Promise.all([syncHomebase(p), syncHomebase(p), syncHomebase(other)])
    const source = p.one("select id from kit_sources where kind='disk'").id
    assert.equal(
      p.one('select count(*) n from kit_jobs where source=?', source).n,
      1,
    )
    const generation = randomUUID()
    p.run(
      'insert into search_generations values(?,?,?,?,?,?,?)',
      generation,
      'ollama',
      'fixture',
      'model-digest',
      2,
      'fixture',
      'fixture',
    )
    p.run('update search_settings set target=?', generation)
    await tick(p)
    await tick(other)
    const graph = async (pack = p, member?: string) =>
      (await toolkitCommand(pack, 'toolkitGraph', { member })) as PackGraph
    let repo = (await graph()).repositories![0]
    assert.equal(repo.files, 2)
    assert.equal(repo.embedded, 2)
    assert.equal(repo.semantic, 1)
    assert.equal(repo.imports, 1)
    assert.equal(repo.projects[0].checkout, head)
    assert.equal(repo.projects[0].built, 'a'.repeat(40))
    assert.equal(repo.projects[0].inferred, 1)
    assert.equal((await graph(other)).repositories![0].files, 0)
    const chat = p.agent('Restricted', 'Reviewer', 'R', {
        provider: 'ollama',
        model: 'fixture',
      }),
      member = p.one('select owner from threads where id=?', chat).owner
    await toolkitCommand(p, 'toolkitAccess', {
      member,
      resource: source,
      enabled: false,
    })
    assert.deepEqual((await graph(p, member)).repositories, [])
    await toolkitCommand(p, 'toolkitAccess', {
      member,
      resource: source,
      enabled: true,
    })
    await fixture(head)
    queue(p, source)
    await tick(p)
    assert.equal(
      (await graph(p, member)).repositories![0].projects[0].built,
      head,
    )
    await rm(join(root, 'worker.ts'))
    queue(p, source)
    await tick(p)
    repo = (await graph(p, member)).repositories![0]
    assert.equal(repo.imports, 0)
    assert.equal(repo.semantic, 0)
    assert.equal(repo.projects[0].inferred, 0)
    await toolkitCommand(p, 'toolkitRemove', { id: source })
    p.db.close()
    p = new Pack(packs, id)
    await syncHomebase(p)
    assert.equal(
      p.one("select count(*) n from kit_sources where kind='disk'").n,
      0,
    )
    await toolkitCommand(p, 'toolkitHomebase', { expected: root })
    setup(p, replacement)
    await syncHomebase(p)
    assert.deepEqual(
      p
        .rows("select location from kit_sources where kind='disk'")
        .map((r) => r.location),
      [replacement],
    )
  } finally {
    p.db.close()
    other.db.close()
    await rm(dir, { recursive: true, force: true })
  }
})
