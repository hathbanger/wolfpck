import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { toolkitCommand } from '../runtime/toolkit/host.ts'
import { mount, tick } from '../runtime/toolkit/sources.ts'
import { Pack } from '../runtime/store.ts'

test('a large homebase indexes beyond both former caps, respects nested ignores, and removes deleted files', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'wolfpack-monorepo-'))),
    dir = join(base, 'source'),
    p = new Pack(join(base, 'profile', 'packs'), randomUUID(), 'Large')
  try {
    await mkdir(dir)
    await mkdir(join(dir, 'src'))
    await mkdir(join(dir, 'src', 'fixtures'))
    await writeFile(join(dir, 'src', '.gitignore'), 'fixtures/\n')
    await writeFile(join(dir, 'src', 'fixtures', 'sample.md'), 'excluded')
    const text = 'a line of sample content\n'.repeat(460)
    for (let i = 0; i < 2250; i += 50)
      await Promise.all(
        Array.from({ length: 50 }, (_, j) => writeFile(join(dir, 'src', 'page-' + (i + j) + '.md'), text)),
      )
    const source = await mount(p, dir)
    await tick(p)
    assert.equal(p.one('select state from kit_sources where id=?', source).state, 'ready')
    assert.equal(p.one('select count(*) n from kit_files where source=?', source).n, 2250)
    assert.equal(p.rows("select path from kit_files where path like '%fixtures/%'").length, 0)
    await rm(join(dir, 'src', 'page-0.md'))
    await toolkitCommand(p, 'toolkitReindex', { id: source })
    await tick(p)
    assert.equal(p.one('select count(*) n from kit_files where source=?', source).n, 2249)
  } finally {
    p.db.close()
    await rm(base, { recursive: true, force: true })
  }
})
