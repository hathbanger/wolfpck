import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { alignUnifiedDiff, applyPatchToUnifiedDiff, PatchFormatError } from '../runtime/toolkit/apply-patch.ts'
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

async function edited(file: string, patch: string) {
  const dir = await repo()
  try {
    await writeFile(join(dir, 'src/file.ts'), file)
    const convert = patch.startsWith('***') ? applyPatchToUnifiedDiff : alignUnifiedDiff
    const diff = await convert(patch, readFrom(dir))
    execFileSync('git', ['apply', '--recount', '--whitespace=nowarn', '-'], { cwd: dir, input: diff, stdio: ['pipe', 'pipe', 'pipe'] })
    return await readFile(join(dir, 'src/file.ts'), 'utf8')
  } finally { await rm(dir, { recursive: true, force: true }) }
}
const unified = (...lines: string[]) => ['--- a/src/file.ts', '+++ b/src/file.ts', ...lines].join('\n') + '\n'
const update = (...lines: string[]) => ['*** Begin Patch', '*** Update File: src/file.ts', ...lines, '*** End Patch'].join('\n')

test('a unified diff lands by its text when line numbers or counts are wrong', async () => {
  const file = 'one\ntwo\nthree\nfour\nfive\n'
  assert.equal(await edited(file, unified('@@ -90,9 +90,2 @@', ' three', '-four', '+FOUR', ' five')), 'one\ntwo\nthree\nFOUR\nfive\n')
  assert.equal(await edited(file, unified('@@', '-one', '+ONE', '@@', '-five', '+FIVE', '+six')), 'ONE\ntwo\nthree\nfour\nFIVE\nsix\n')
  assert.equal(await edited(file, unified('@@ -2 +2 @@', '-two', '+TWO').replaceAll('a/src', 'src').replaceAll('b/src', 'src')), 'one\nTWO\nthree\nfour\nfive\n')
})

test('trailing spaces and typographic punctuation do not block an edit, and untouched lines keep theirs', async () => {
  const file = 'keep  \nsay \u201chi\u201d\nend\n'
  for (const patch of [unified('@@ -1,3 +1,3 @@', ' keep', '-say "hi"', '+say "bye"', ' end'), update('@@', ' keep', '-say "hi"', '+say "bye"', ' end')])
    assert.equal(await edited(file, patch), 'keep  \nsay "bye"\nend\n')
})

test('an edit that matches several places is refused unless something picks one', async () => {
  const file = 'function a() {\n  return 0\n}\nfunction b() {\n  return 0\n}\n'
  const second = 'function a() {\n  return 0\n}\nfunction b() {\n  return 1\n}\n'
  await assert.rejects(edited(file, update('@@', '-  return 0', '+  return 1')), (error: PatchFormatError) =>
    /matches 2 places/.test(error.message) && /start at 2, 5/.test(error.hint!))
  await assert.rejects(edited(file, unified('@@ -40 +40 @@', '-  return 0', '+  return 1')), /matches 2 places/)
  assert.equal(await edited(file, update('@@ function b() {', '-  return 0', '+  return 1')), second)
  assert.equal(await edited(file, unified('@@ -5 +5 @@', '-  return 0', '+  return 1')), second)
})

test('random edits land exactly whatever the line numbers say', async () => {
  const dir = await repo()
  let seed = 7
  const pick = (n: number) => (seed = seed * 48271 % 2147483647) % n
  try {
    for (let round = 0; round < 40; round++) {
      const before = Array.from({ length: 5 + pick(30) }, (_, i) => `line ${i} ${pick(4) ? 'x' : ''}`)
      const after = before.flatMap(line => pick(6) ? [line] : pick(2) ? [] : [line + ' changed', ...(pick(2) ? ['added ' + pick(99)] : [])])
      const text = (lines: string[]) => lines.join('\n') + (lines.length && round % 3 ? '\n' : '')
      if (text(before) === text(after) || !after.length) continue
      await writeFile(join(dir, 'before'), text(before))
      await writeFile(join(dir, 'after'), text(after))
      let made = ''
      try { execFileSync('diff', ['-u', '-L', 'a/src/file.ts', '-L', 'b/src/file.ts', 'before', 'after'], { cwd: dir, encoding: 'utf8' }) }
      catch (error) { made = (error as { stdout: string }).stdout }
      const patch = made.replace(/^@@ .*$/gm, '@@ -1,1 +1,1 @@')
      const result = await edited(text(before), patch)
      assert.equal(result.replace(/\n$/, ''), text(after).replace(/\n$/, ''), patch)
    }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a miss shows the closest lines, or says the edit is already there', async () => {
  const file = 'const name = "retry"\nconst limit = 5\nexport { name, limit }\n'
  await assert.rejects(edited(file, update('@@', ' const name = "retry"', '-const limit = 3', '+const limit = 9', ' export { name, limit }')), (error: PatchFormatError) =>
    /does not match/.test(error.message) && !error.message.includes('limit = 5') && /2: const limit = 5/.test(error.hint!))
  await assert.rejects(edited(file, update('@@', ' const name = "retry"', '-const limit = 3', '+const limit = 5')), (error: PatchFormatError) => /already be applied/.test(error.hint!))
  await assert.rejects(edited(file, update('@@', '-nothing like it', '+x')), (error: PatchFormatError) => error.hint === undefined)
})

test('edits keep a missing final newline and Windows line endings', async () => {
  assert.equal(await edited('one\ntwo', update('@@', ' one', '-two', '+TWO')), 'one\nTWO\n')
  assert.equal(await edited('one\ntwo', update('@@', '-one', '+ONE', ' two')), 'ONE\ntwo')
  assert.equal(await edited('one\ntwo', update('@@', ' two', '+three')), 'one\ntwo\nthree\n')
  assert.equal(await edited('one\r\ntwo\r\n', update('@@', ' one', '-two', '+TWO')), 'one\r\nTWO\r\n')
})

test('new, deleted, renamed and mode-only files in a unified diff pass through', async () => {
  const dir = await repo()
  try {
    execFileSync('git', ['add', '.'], { cwd: dir })
    await writeFile(join(dir, 'src/new.ts'), 'a\n')
    await rm(join(dir, 'src/old.ts'))
    execFileSync('git', ['add', '-A'], { cwd: dir })
    const diff = execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'diff', '--cached'], { cwd: dir, encoding: 'utf8' })
    assert.equal(await alignUnifiedDiff(diff, readFrom(dir)), diff)
    const moved = 'diff --git a/src/retry.ts b/src/again.ts\nsimilarity index 90%\nrename from src/retry.ts\nrename to src/again.ts\n--- a/src/retry.ts\n+++ b/src/again.ts\n@@ -90 +90 @@\n-export const name = "retry"\n+export const name = "again"\n'
    execFileSync('git', ['apply', '--recount', '-'], { cwd: dir, input: await alignUnifiedDiff(moved, readFrom(dir)) })
    assert.match(await readFile(join(dir, 'src/again.ts'), 'utf8'), /name = "again"/)
    const mode = 'diff --git a/src/again.ts b/src/again.ts\nold mode 100644\nnew mode 100755\n'
    assert.equal(await alignUnifiedDiff(mode, readFrom(dir)), mode)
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
    const miss = await call('workspace.edit', { patch: '--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -2,2 +2,2 @@\n-  if (env === "production") return 7\n+  if (env === "production") return 8\n   return 0\n }\n' })
    assert.equal(miss.outcome, 'failed')
    assert.match((miss.data as { stderr: string }).stderr, /2: {3}if \(env === "production"\) return 3/)
    assert.doesNotMatch(p.one("select group_concat(detail) detail from toolkit_failures").detail, /return 3/)
    assert.equal((await call('workspace.edit', { patch: '--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -70,2 +70,2 @@\n-  if (env === "production") return 3\n+  if (env === "production") return 4\n   return 0\n' })).outcome, 'ok')
    assert.match(await readFile(join(dir, 'src/retry.ts'), 'utf8'), /return 4/)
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
