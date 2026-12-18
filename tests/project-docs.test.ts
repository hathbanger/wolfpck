import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, unlink, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { projectDocs } from '../runtime/project-docs.ts'

test('browse current documents without importing or collapsing duplicate names', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pack-docs-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const dir of ['ops','design']) {
    await mkdir(join(root,'docs',dir),{recursive:true})
    await writeFile(join(root,'docs',dir,'deploy.md'),dir)
  }
  assert.deepEqual((await projectDocs(root,'')).entries?.map(e=>e.name),['design','ops'])
  for (const dir of ['ops','design']) assert.equal((await projectDocs(root,dir+'/deploy.md')).text,dir)
  const file = join(root,'docs/ops/deploy.md')
  await writeFile(file,'changed')
  assert.equal((await projectDocs(root,'ops/deploy.md')).text,'changed')
  await unlink(file)
  assert.deepEqual((await projectDocs(root,'ops')).entries,[])
  await assert.rejects(projectDocs(root,'ops/deploy.md'))
  await symlink(root,join(root,'docs','outside'))
  await assert.rejects(projectDocs(root,'outside'))
  await assert.rejects(projectDocs(root,'../outside'))
})

test('the overview reads the Pack README anew and allows a homebase without docs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pack-docs-overview-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const readme = join(root, 'README.md')
  assert.deepEqual((await projectDocs(root, '')).entries, [])
  await writeFile(readme, '# First overview')
  assert.equal((await projectDocs(root, '')).overview, '# First overview')
  await mkdir(join(root, 'docs'))
  await writeFile(readme, '# Updated overview')
  assert.equal((await projectDocs(root, '')).overview, '# Updated overview')
  await unlink(readme)
  await symlink(join(root, 'docs'), readme)
  assert.equal((await projectDocs(root, '')).overview, undefined)
})
