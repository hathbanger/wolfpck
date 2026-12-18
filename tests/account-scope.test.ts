import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { accountToolReply } from '../runtime/codex-account.ts'
import type { Principal } from '../runtime/toolkit/contracts.ts'

test('a signed-in Codex call to a tool that lost scope gets a safe denial the model can act on', async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-scope-')))
  mkdirSync(join(base, 'packs'))
  const p = new Pack(join(base, 'packs'), randomUUID(), 'North')
  t.after(() => { p.db.close(); rmSync(base, { recursive: true, force: true }) })
  const thread = p.agent('Alice', 'Designer', 'W', { provider: 'ollama', model: 'qwen3:8b' })
  p.tx(() => p.message(thread, 'Look around the Pack'))
  const task = p.claim()!
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, thread, task.id)
  const broad = agentPrincipal(p, task, run)
  const care = { ...broad, care: { watch: 'w', url: 'https://github.com/example/demo/pull/1', task: 't' } } as Principal
  const signal = new AbortController().signal
  const read = (reply: { success: boolean; contentItems: { type: string; text?: string }[] }) =>
    ({ success: reply.success, body: JSON.parse(reply.contentItems[0].text!) })

  for (const [name, c] of [['broad', broad], ['care', care]] as const) {
    const kit = accountToolkit(p, c, signal)
    const allowed = new Map(kit.tools.map(tool => [tool.id, tool]))
    assert.ok(!allowed.has('council.assess'), name)
    const before = p.one('select count(*) n from kit_activity').n
    for (const tool of ['pack_council_assess', 'pack_retired_tool']) {
      const reply = read(await accountToolReply(kit, allowed, tool, { to: 'x' }, randomUUID()) as any)
      assert.equal(reply.success, false)
      assert.equal(reply.body.outcome, 'denied')
      assert.match(reply.body.summary, /is not available on this turn\. Wolfpack did not run it\./)
      assert.match(reply.body.summary, allowed.has('tools.call') ? /tools\.find/ : /other tools listed for this turn/)
      assert.equal(reply.body.data.reason, 'scope')
    }
    assert.equal(p.one('select count(*) n from kit_activity').n, before, name + ' denial runs nothing')
    const ok = read(await accountToolReply(kit, allowed, 'pack_toolkit_list', {}, randomUUID()) as any)
    assert.equal(ok.body.outcome, 'ok', name)
  }
})
