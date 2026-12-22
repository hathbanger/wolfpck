import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runtimeCommands, shellCommands } from '../runtime/command-surface.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import { toolkitCommand } from '../runtime/toolkit/host.ts'
import { mountedRoot, tick } from '../runtime/toolkit/sources.ts'

test('explicit homebase approval repairs a device number change it cannot verify, without replacing the source', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wolf-homebase-reapproval-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const packs = join(dir, 'profile', 'packs')
  const root = join(dir, 'homebase')
  await mkdir(packs, { recursive: true })
  await mkdir(root)
  await writeFile(join(root, 'README.md'), 'Original evidence')
  const pack = new Pack(packs, randomUUID(), 'Homebase fixture')
  try {
    saveWorkspace(pack, 'Homebase fixture', resolveWorkspace({ homebase: root }, packs).settings)
    const approve = (reapprove = false) => toolkitCommand(pack, 'toolkitHomebase', { expected: root, reapprove })
    const id = await approve()
    const source = () => pack.one('select * from kit_sources where id=?', id)
    await tick(pack)
    const indexed = pack.one("select hash from kit_files where source=? and path='README.md'", id).hash
    const binding = { provider: 'ollama', model: 'fixture' } as const
    const ownerThread = pack.agent('Reader', 'Reads evidence', 'R', binding)
    const privateThread = pack.agent('Restricted', 'Other work', 'O', binding)
    const member = (thread: string) => pack.one('select owner from threads where id=?', thread).owner
    await toolkitCommand(pack, 'toolkitAccess', { member: member(privateThread), resource: id, enabled: false })
    const read = (thread: string) => toolkitCommand(pack, 'toolkitTest', {
      member: member(thread), tool: 'source.read', input: { source: id, path: 'README.md', hash: indexed },
    })
    const device = source().device
    pack.run('update kit_sources set device=?,birth=null where id=?', device + 1, id)
    await assert.rejects(mountedRoot(pack, source()), /mount was replaced/)
    assert.equal((await read(ownerThread)).outcome, 'stale')
    assert.equal(await approve(), id)
    assert.equal(source().device, device + 1)

    assert.equal(await approve(true), id)
    assert.equal(await mountedRoot(pack, source()), root)
    assert.equal(source().device, device)
    assert.equal((await read(ownerThread)).outcome, 'ok')
    assert.equal((await read(privateThread)).outcome, 'denied')
    assert.equal(await approve(true), id)
    assert.equal(pack.one("select count(*) n from kit_receipts where kind='toolkit.homebase.reapprove'").n, 1)
    await tick(pack)
    assert.equal(pack.one("select hash from kit_files where source=? and path='README.md'", id).hash, indexed)

    await rename(root, join(dir, 'previous'))
    await mkdir(root)
    await assert.rejects(approve(true), /different directory/)
    await assert.rejects(mountedRoot(pack, source()), /mount was replaced/)
  } finally {
    pack.db.close()
  }
})

test('Toolkit rebinds only an owner-confirmed rename of the existing Pack mount', async (t) => {
  for (const action of ['toolkitPreviewSourceRename', 'toolkitConfirmSourceRename']) {
    assert.equal(runtimeCommands.has(action), false)
    assert.equal(shellCommands.has(action), true)
  }
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wolf-source-move-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const packs = join(dir, 'profile', 'packs')
  const from = join(dir, 'source')
  const to = join(dir, 'moved')
  const unrelated = join(dir, 'unrelated')
  await mkdir(packs, { recursive: true })
  await mkdir(from)
  await mkdir(unrelated)
  await writeFile(join(from, 'before.md'), 'Original fixture')
  const pack = new Pack(packs, randomUUID(), 'Move fixture')
  const other = new Pack(packs, randomUUID(), 'Other Pack')
  try {
    const id = await toolkitCommand(pack, 'toolkitMount', { path: from })
    const source = () => pack.one('select * from kit_sources where id=?', id)
    const preview = (path: string) => toolkitCommand(pack, 'toolkitPreviewSourceRename', { id, path })
    const confirm = (token: string) => toolkitCommand(pack, 'toolkitConfirmSourceRename', { token })
    const memberThread = pack.agent('Fixture reader', 'Reads sources', 'R', { provider: 'ollama', model: 'fixture' })
    const member = pack.one('select owner from threads where id=?', memberThread).owner
    pack.run('insert into kit_denials(member,resource) values(?,?)', member, id)
    while (pack.rows("select id from kit_jobs where state='queued'").length) await tick(pack)
    await rename(from, to)
    await symlink(to, from)
    await assert.rejects(preview(to), /still resolves/)
    await rm(from)
    await mkdir(from)
    await writeFile(join(from, 'replacement.md'), 'Unrelated replacement')
    await assert.rejects(mountedRoot(pack, source()), /mount was replaced/)
    await assert.rejects(preview(unrelated), /not the original mount/)
    const displayed = await preview(to)
    assert.equal(displayed.from, from)
    assert.equal(displayed.to, to)
    assert.equal(source().location, from)
    assert.equal(pack.rows("select 1 from kit_receipts where kind='toolkit.source.rename'").length, 0)
    await assert.rejects(toolkitCommand(other, 'toolkitConfirmSourceRename', { token: displayed.token }), /no longer current/)
    const swapped = join(dir, 'swapped')
    await rename(to, swapped)
    await mkdir(to)
    await assert.rejects(confirm(displayed.token), /not the original mount/)
    assert.equal(source().location, from)
    await rm(to, { recursive: true })
    await rename(swapped, to)
    await writeFile(join(to, 'after.md'), 'Changed after the move')
    const next = await preview(to)
    const receipt = await confirm(next.token)
    assert.equal(receipt.source, id)
    assert.equal(receipt.to, to)
    assert.deepEqual(JSON.parse(pack.one('select result from kit_receipts where token=?', next.token).result), receipt)
    assert.equal(source().location, to)
    assert.equal(await mountedRoot(pack, source()), to)
    assert.equal(pack.one('select resource from kit_denials where member=? and resource=?', member, id).resource, id)
    assert.equal(pack.one('select state from kit_jobs where id=?', receipt.job).state, 'queued')
    await assert.rejects(confirm(next.token), /no longer current/)
    while (pack.rows("select id from kit_jobs where state='queued'").length) await tick(pack)
    assert.equal(pack.one('select state from kit_jobs where id=?', receipt.job).state, 'completed')
    assert.deepEqual(pack.rows('select path from kit_files where source=? order by path', id).map((r) => r.path), ['after.md', 'before.md'])
  } finally {
    pack.db.close()
    other.db.close()
  }
})
