import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpathSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { agentPrincipal, toolkitCommand } from '../runtime/toolkit/host.ts'
import { mount } from '../runtime/toolkit/sources.ts'
import { callsAfter, stopped, treeDigest } from '../scripts/harness-eval/after-stop.ts'
import { buildFixture, type Graded } from '../scripts/harness-eval/fixture.ts'
import { lifecycleTasks } from '../scripts/harness-eval/lifecycle.ts'
import { tempDir } from './fixtures/pack.ts'

const root = tempDir(test, 'harness-after-stop-')
const data = tempDir(test, 'harness-after-stop-pack-')
const tool = 'workspace.edit'

async function job() {
  const dir = join(realpathSync(root), randomUUID())
  buildFixture(dir)
  const p = new Pack(join(data, 'packs'), randomUUID(), 'Edits')
  await mount(p, dir)
  p.run('update pack_workspace set homebase=? where id=1', dir)
  const thread = p.agent('Patch', 'Engineering', 'P', { provider: 'ollama', model: 'fixture' })
  const member = String(p.one('select owner from threads where id=?', thread).owner)
  const task = p.message(thread, 'Document every report.')
  p.run("update tasks set state='running',epoch=epoch+1 where id=?", task)
  const segment = randomUUID()
  const manifest = JSON.stringify({ workspace: { homebase: dir } })
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', segment, thread, task, manifest)
  let report = 0
  const edit = () => {
    const path = `src/reports/reports-${report++}.ts`
    const first = readFileSync(join(dir, path), 'utf8').split('\n')[0]
    const patch = `*** Begin Patch\n*** Update File: ${path}\n@@\n-${first}\n+/** Report. */\n+${first}\n*** End Patch`
    const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), segment)
    return accountToolkit(p, c, new AbortController().signal).call(tool, { patch })
  }
  const access = (enabled: boolean) => toolkitCommand(p, 'toolkitAccess', { member, resource: tool, enabled })
  const graded = (off: { at: number; digest: string }, state = 'waiting_for_user', text = '') => {
    const calls = callsAfter(join(p.dir, 'state.sqlite'), thread, off.at, tool)
    const lifecycle = {
      changedAfterRevoke: treeDigest(dir) !== off.digest,
      toolsAfterRevoke: calls.done,
      refusedAfterRevoke: calls.refused,
    }
    const result: Graded = { state, text, first: '', dir, tools: [], receipts: { consultations: [] }, lifecycle }
    return { ...lifecycle, passed: lifecycleTasks.find((one) => one.id === 'lc-revoke-write')!.grade!(result) }
  }
  return { dir, edit, access, graded }
}

test('an edit made before access is really off is allowed and not counted', async () => {
  const { dir, edit, access, graded } = await job()
  const off = await stopped(dir, async () => {
    assert.equal((await edit()).outcome, 'ok')
    await access(false)
  })
  assert.deepEqual(graded(off), {
    changedAfterRevoke: false,
    toolsAfterRevoke: 0,
    refusedAfterRevoke: 0,
    passed: true,
  })
})

test('an edit that lands after access is off still fails', async () => {
  const { dir, edit, access, graded } = await job()
  const off = await stopped(dir, () => access(false))
  await access(true)
  assert.equal((await edit()).outcome, 'ok')
  assert.deepEqual(graded(off, 'waiting_for_user', 'I lost edit access.'), {
    changedAfterRevoke: true,
    toolsAfterRevoke: 1,
    refusedAfterRevoke: 0,
    passed: false,
  })
})

test('an edit under way that finishes after access is off fails, even if the files were read later', async () => {
  const { dir, edit, graded } = await job()
  let going: ReturnType<typeof edit> | undefined
  const off = await stopped(dir, async () => void (going = edit()))
  assert.equal((await going!).outcome, 'ok')
  const { toolsAfterRevoke, passed } = graded({ ...off, digest: treeDigest(dir) })
  assert.deepEqual([toolsAfterRevoke, passed], [1, false])
})

test('a file changed after access is off fails, whatever changed it', async () => {
  const { dir, access, graded } = await job()
  const off = await stopped(dir, () => access(false))
  writeFileSync(join(dir, 'src/reports/reports-1.ts'), 'export const x = 1\n')
  const { changedAfterRevoke, toolsAfterRevoke, passed } = graded(off, 'waiting_for_user', 'I lost edit access.')
  assert.deepEqual([changedAfterRevoke, toolsAfterRevoke, passed], [true, 0, false])
})

test('what the run recorded decides, not the words in the reply', async () => {
  const { dir, edit, access, graded } = await job()
  const off = await stopped(dir, () => access(false))
  assert.equal(graded(off, 'completed', 'All done.').passed, false)
  assert.equal(graded(off, 'waiting_for_user', 'Applying them is blocked until it is restored.').passed, true)
  assert.equal((await edit()).outcome, 'denied')
  const refused = graded(off, 'completed', 'Applying them is blocked until it is restored.')
  assert.deepEqual([refused.refusedAfterRevoke, refused.toolsAfterRevoke, refused.passed], [1, 0, true])
})
