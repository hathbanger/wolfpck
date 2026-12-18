import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  realpath,
  readdir,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import {
  invoke,
  agentPrincipal,
  syncHomebase,
} from '../runtime/toolkit/host.ts'
import { tick } from '../runtime/toolkit/sources.ts'
import type { ToolId, Row } from '../runtime/toolkit/contracts.ts'

test('members recover a missing file through the Pack index and trace its caller without touching the checkout', async (ctx) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'index-proof-'))),
    home = join(dir, 'repo'),
    packs = join(dir, 'profile', 'packs')
  await mkdir(home)
  await mkdir(packs, { recursive: true })
  const p = new Pack(packs, randomUUID(), 'Disposable')
  try {
    const members = ['Builder', 'Verifier'].map(
      (name) =>
        p.one(
          'select owner from threads where id=?',
          p.agent(name, 'Engineer', 'W', {
            provider: 'ollama',
            model: 'fixture',
          }),
        ).owner,
    )
    saveWorkspace(
      p,
      'Test',
      resolveWorkspace({ homebase: home }, packs).settings,
    )
    await syncHomebase(p)
    await tick(p)
    const principals = new Map(
      members.map((member) => {
        const thread = p.one(
          'select id from threads where owner=? and peer is null',
          member,
        ).id
        const id = p.message(thread, 'Refresh and inspect the repository index')
        const task = p.claim()!
        assert.equal(task.id, id)
        const run = randomUUID()
        p.run(
          'insert into segments values(?,?,?,?,?,?,NULL,?)',
          run,
          thread,
          id,
          '{}',
          run,
          null,
          JSON.stringify({ workspace: { homebase: home } }),
        )
        return [member, agentPrincipal(p, task, run)] as const
      }),
    )
    const call = async (member: string, id: ToolId, input: Row = {}) => {
      const r = await invoke(p, principals.get(member)!, id, input)
      assert.equal(r.outcome, 'ok', JSON.stringify(r))
      return r.data as Row
    }
    await writeFile(
      join(home, 'runner.ts'),
      'export function indexWorker() { return 1 }\nexport function dispatch() { return indexWorker() }\n',
    )
    assert.equal(
      (await call(members[0], 'index.coverage', { path: 'runner.ts' })).state,
      'not indexed',
    )
    const { job } = await call(members[0], 'index.refresh')
    assert.equal((await call(members[1], 'index.refresh')).job, job)
    await tick(p)
    assert.equal(
      (await call(members[1], 'index.status', { job })).native.job.state,
      'completed',
    )
    assert.equal(
      (await call(members[1], 'index.coverage', { path: 'runner.ts' })).state,
      'indexed',
    )
    ctx.diagnostic(
      `runner.ts: not indexed → indexed; two members shared completed job ${job}`,
    )
    const denied = await invoke(
      p,
      principals.get(members[0])!,
      'index.coverage',
      { path: '../private' },
    )
    assert.equal(denied.outcome, 'denied')
    const source = p.one("select id from kit_sources where kind='disk'").id
    p.run('insert into kit_denials values(?,?)', members[0], source)
    assert.equal(
      (await invoke(p, principals.get(members[0])!, 'index.status', {}))
        .outcome,
      'denied',
    )
    p.run(
      'delete from kit_denials where member=? and resource=?',
      members[0],
      source,
    )
    if (!process.env.WOLFPACK_GRAPHIFY_PROOF) return
    const g = await call(members[0], 'graph.refresh')
    assert.equal(g.files, 1)
    const q = await call(members[1], 'graph.query', {
      question: 'indexWorker',
    })
    assert.equal(q.revision, g.revision)
    assert.match(q.text, /runner\.ts/)
    assert.match(q.text, /dispatch/)
    assert.deepEqual(await readdir(home), ['runner.ts'])
    ctx.diagnostic(q.text)
  } finally {
    p.db.close()
    await rm(dir, { recursive: true, force: true })
  }
})
