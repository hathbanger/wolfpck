import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { managedHomebase, resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'

const repo = 'example/console'

function fixture(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'github-directory-')))
  const packs = join(dir, 'profile', 'packs')
  mkdirSync(packs, { recursive: true })
  const p = new Pack(packs, randomUUID(), 'Directory fixture')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const checkout = managedHomebase(packs, p.id)
  mkdirSync(join(checkout, 'packages'), { recursive: true })
  writeFileSync(join(checkout, 'README.md'), 'fixture')
  symlinkSync(join(checkout, 'packages'), join(checkout, 'linked'))
  saveWorkspace(
    p,
    'Directory fixture',
    resolveWorkspace({ homebase: checkout }, packs, { path: checkout, repository: repo }).settings,
  )
  const thread = p.agent('Reader', 'Read', 'R', { provider: 'ollama', model: 'fixture' })
  const task = p.tx(() => p.message(thread, 'Read the repository'))
  const run = randomUUID()
  p.run("update tasks set state='running' where id=?", task)
  p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, thread, task)
  const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), run)
  const github = { connections: 0 }
  const provider = {
    async resolveRemotes() {
      return [{ name: 'origin', github: repo, url: `https://github.com/${repo}` }]
    },
    async connect() {
      github.connections++
      return async () => ({ workflows: [], total_count: 0 })
    },
    async readJobLog() {
      return ''
    },
  }
  const read = async (directory?: string) => {
    const input = directory === undefined ? {} : { directory }
    const result = await invoke(p, c, 'github.repository', input, undefined, undefined, false, undefined, provider)
    const kind = p.rows('select kind from toolkit_failures where invocation=?', result.id)[0]?.kind
    return { outcome: result.outcome, summary: result.summary, kind }
  }
  return { checkout, github, read }
}

test('a directory missing from the homebase is an input error the agent can correct', async (t) => {
  const { github, read } = fixture(t)
  for (const directory of ['packages/missing', 'README.md/child']) {
    const result = await read(directory)
    assert.deepEqual([result.outcome, result.kind], ['failed', 'input'], directory)
    assert.match(result.summary, /directory does not exist in the Pack homebase/)
  }
  assert.equal(github.connections, 0)
  assert.equal((await read('packages')).outcome, 'ok')
  assert.equal((await read()).outcome, 'ok')
  assert.equal(github.connections, 2)
})

test('a missing homebase needs setup and a linked directory stays denied', async (t) => {
  const { checkout, github, read } = fixture(t)
  assert.equal((await read('linked')).outcome, 'denied')
  renameSync(checkout, checkout + '-moved')
  for (const directory of [undefined, 'packages']) {
    const result = await read(directory)
    assert.deepEqual([result.outcome, result.kind], ['setup_required', 'dependency'])
  }
  assert.equal(github.connections, 0)
})
