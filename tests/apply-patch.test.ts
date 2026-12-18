import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { applyPatchToUnifiedDiff } from '../runtime/toolkit/apply-patch.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { mount } from '../runtime/toolkit/sources.ts'

const readFrom = (dir: string) => async (path: string) => existsSync(join(dir, path)) ? readFile(join(dir, path), 'utf8') : null

async function repo() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wp-apply-patch-')))
  await mkdir(join(dir, 'src'))
  await writeFile(join(dir, 'src/retry.ts'), 'export function retries(env: string) {\n  if (env === "production") return 0\n  return 0\n}\n\nexport const name = "retry"\n')
  await writeFile(join(dir, 'src/old.ts'), 'export const old = 1\n')
  execFileSync('git', ['init', '-q'], { cwd: dir })
  return dir
}

const codexPatch = `*** Begin Patch
*** Update File: src/retry.ts
@@ export function retries(env: string) {
-  if (env === "production") return 0
+  if (env === "production") return 3
   return 0
@@
-export const name = "retry"
+export const name = "webhook retry"
*** Add File: tests/retry.test.ts
+import { retries } from '../src/retry.ts'
+console.log(retries('production'))
*** Delete File: src/old.ts
*** End Patch`

test('the apply_patch format converts to a diff git applies exactly', async () => {
  const dir = await repo()
  try {
    const diff = await applyPatchToUnifiedDiff(codexPatch, readFrom(dir))
    execFileSync('git', ['apply', '--recount', '-'], { cwd: dir, input: diff })
    assert.equal(await readFile(join(dir, 'src/retry.ts'), 'utf8'), 'export function retries(env: string) {\n  if (env === "production") return 3\n  return 0\n}\n\nexport const name = "webhook retry"\n')
    assert.equal(await readFile(join(dir, 'tests/retry.test.ts'), 'utf8'), "import { retries } from '../src/retry.ts'\nconsole.log(retries('production'))\n")
    assert.equal(existsSync(join(dir, 'src/old.ts')), false)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('apply_patch errors name the file and what to fix', async () => {
  const dir = await repo()
  try {
    const read = readFrom(dir)
    await assert.rejects(applyPatchToUnifiedDiff('*** Begin Patch\n*** Update File: src/retry.ts\n@@\n-  return 7\n+  return 8\n*** End Patch', read), /Hunk 1 in src\/retry.ts does not match the current file/)
    await assert.rejects(applyPatchToUnifiedDiff('*** Begin Patch\n*** Add File: src/old.ts\n+x\n*** End Patch', read), /src\/old.ts already exists/)
    await assert.rejects(applyPatchToUnifiedDiff('*** Begin Patch\n*** Update File: ../outside.ts\n@@\n-a\n+b\n*** End Patch', read), /must be relative to the homebase/)
    await assert.rejects(applyPatchToUnifiedDiff('*** Begin Patch\n*** Update File: missing.ts\n@@\n-a\n+b\n*** End Patch', read), /missing.ts does not exist/)
    await assert.rejects(applyPatchToUnifiedDiff('*** Begin Patch\n*** Update File: src/retry.ts\n', read), /End Patch/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('workspace.edit applies an apply_patch edit to the live homebase', async () => {
  const dir = await repo()
  const p = new Pack(join(dir, '..', randomUUID()), randomUUID(), 'Edits')
  try {
    await mount(p, dir)
    p.run('update pack_workspace set homebase=? where id=1', dir)
    const thread = p.agent('Patch', 'Engineering', 'P', { provider: 'ollama', model: 'fixture' })
    const task = p.message(thread, 'Make production retry three times.')
    p.run("update tasks set state='running',epoch=epoch+1 where id=?", task)
    const segment = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', segment, thread, task, JSON.stringify({ workspace: { homebase: dir } }))
    const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), segment)
    const call = accountToolkit(p, c, new AbortController().signal).call
    const edit = await call('workspace.edit', { patch: codexPatch })
    assert.equal(edit.outcome, 'ok', JSON.stringify(edit))
    assert.match(await readFile(join(dir, 'src/retry.ts'), 'utf8'), /return 3/)
    const stale = await call('workspace.edit', { patch: codexPatch })
    assert.equal(stale.outcome, 'failed')
    assert.match(stale.summary, /does not match the current file|already exists/)
  } finally {
    p.db.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('workspace commands can create temporary files with mktemp', { skip: process.platform !== 'darwin' }, async () => {
  const dir = await repo()
  try {
    const { runCommand } = await import('../runtime/toolkit/computer.ts')
    const result = await runCommand('sh', ['-c', 'f=$(mktemp) && echo ok > "$f" && cat "$f" && d=$(mktemp -d) && test -d "$d" && echo dir'], '', new AbortController().signal, [], { root: dir, excluded: [], readOnly: false })
    assert.equal(result.exitCode, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'ok\ndir')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a tool call after the owner changes instructions says the turn is over instead of a provider failure', async () => {
  const dir = await repo()
  const p = new Pack(join(dir, '..', randomUUID()), randomUUID(), 'Steer')
  try {
    await mount(p, dir)
    p.run('update pack_workspace set homebase=? where id=1', dir)
    const thread = p.agent('Patch', 'Engineering', 'P', { provider: 'ollama', model: 'fixture' })
    const task = p.message(thread, 'Make production retry three times.')
    p.run("update tasks set state='running',epoch=epoch+1 where id=?", task)
    const segment = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', segment, thread, task, JSON.stringify({ workspace: { homebase: dir } }))
    const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), segment)
    const call = accountToolkit(p, c, new AbortController().signal).call
    assert.equal((await call('computer.run', { command: 'ls' })).outcome, 'ok')
    const guard = p.guard.bind(p)
    p.guard = () => { throw Error('Work instructions changed or cancellation was requested') }
    const after = await call('computer.run', { command: 'ls' })
    assert.equal(after.outcome, 'stale')
    assert.match(after.summary, /owner sent new instructions/)
    p.guard = guard
    p.run("update tasks set epoch=epoch+1 where id=?", task)
    const stopped = await call('computer.run', { command: 'ls' })
    assert.equal(stopped.outcome, 'failed')
    assert.match(stopped.summary, /stopped, paused or cancelled/)
  } finally {
    p.db.close()
    await rm(dir, { recursive: true, force: true })
  }
})
