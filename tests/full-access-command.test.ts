import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registerFullAccess, setFullAccess } from '../runtime/full-access.ts'
import { Pack } from '../runtime/store.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { runCommand } from '../runtime/toolkit/computer.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import { mount } from '../runtime/toolkit/sources.ts'

const skip = process.platform !== 'darwin'

// prettier-ignore
test('a full access command runs with the owner home and without the server environment', { skip }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'full-access-home-')))
  process.env.WOLFPACK_TEST_SECRET = 'server-only'
  t.after(() => { delete process.env.WOLFPACK_TEST_SECRET; rmSync(root, { recursive: true, force: true }) })
  const result = await runCommand('sh', ['-c', 'echo "$HOME|${WOLFPACK_TEST_SECRET:-none}"'], '', new AbortController().signal, [], { root, excluded: [], full: true })
  assert.equal(result.stdout.trim(), `${homedir()}|none`, result.stderr)
})

// prettier-ignore
test('computer.run leaves the sandbox only for an owner app message while the switch is on', { skip }, async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'full-access-run-')))
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  const p = new Pack(join(dir, 'profile', 'packs'), randomUUID(), 'Access')
  t.after(() => { registerFullAccess(undefined); p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  registerFullAccess(join(dir, 'full-access.json'))
  await mount(p, repo)
  p.run('update pack_workspace set homebase=? where id=1', repo)

  async function home(peopleOwner: boolean) {
    const thread = p.agent('Runner ' + randomUUID().slice(0, 4), 'Engineering', 'R', { provider: 'ollama', model: 'fixture' })
    const task = p.message(thread, 'Show my home folder.', false, undefined, false, undefined, undefined, undefined, { peopleOwner })
    p.run("update tasks set state='running',epoch=epoch+1 where id=?", task)
    const segment = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', segment, thread, task, JSON.stringify({ workspace: { homebase: repo } }))
    const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), segment)
    const result = await accountToolkit(p, c, new AbortController().signal).call('computer.run', { command: 'sh', args: ['-c', 'echo "$HOME"'] })
    // A sandboxed run may fail to start under an outer sandbox; either way it must not reach the owner's home.
    assert(result.data, JSON.stringify(result))
    return (result.data as { stdout: string }).stdout.trim()
  }

  assert.notEqual(await home(true), homedir())
  setFullAccess(true)
  assert.equal(await home(true), homedir())
  assert.notEqual(await home(false), homedir())
})
