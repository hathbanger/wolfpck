import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { importExtension } from '../runtime/extensions/registry.ts'
import { Pack } from '../runtime/store.ts'
import {
  nextRecoveryBinding,
  noteSubscriptionQuota,
  realignRecoveryPolicyOnBind,
  setRecoveryPolicy,
} from '../runtime/subscription-recovery.ts'

test('P0 Fix #3: importExtension reloads modified same-version extension module in-process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-ext-reload-'))
  try {
    writeFileSync(
      join(dir, 'wolfpack-extension.json'),
      JSON.stringify({
        id: 'reload-probe',
        name: 'Reload Probe',
        version: '0.1.0',
        description: 'Probe ESM reload',
        main: 'index.ts',
        permissions: { network: [], secrets: [], commands: [], files: [] },
      }),
    )
    const entry = join(dir, 'index.ts')
    writeFileSync(
      entry,
      `import { defineExtension, z } from "wolfpack/extension"\nexport default defineExtension({ tools: { "reload-probe.ping": { group: "Test", label: "Ping", verb: "read", direct: true, context: true, shared: true, description: "v1", search: ["ping"], input: {}, output: z.object({ v: z.string() }), run: async () => ({ outcome: "ok", summary: "v1", data: { v: "v1" } }) } } })\n`,
    )
    const first = await importExtension(dir)
    assert.equal(first.definition.tools?.['reload-probe.ping']?.description, 'v1')

    // Overwrite same-version file with new contents & bump mtime by +2s
    writeFileSync(
      entry,
      `import { defineExtension, z } from "wolfpack/extension"\nexport default defineExtension({ tools: { "reload-probe.ping": { group: "Test", label: "Ping", verb: "read", direct: true, context: true, shared: true, description: "v2-reloaded", search: ["ping"], input: {}, output: z.object({ v: z.string() }), run: async () => ({ outcome: "ok", summary: "v2", data: { v: "v2" } }) } } })\n`,
    )
    const future = new Date(Date.now() + 2000)
    utimesSync(entry, future, future)

    const second = await importExtension(dir)
    assert.equal(second.definition.tools?.['reload-probe.ping']?.description, 'v2-reloaded')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P0 Fix #4: realignRecoveryPolicyOnBind prevents silent failover drop after primary switch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-policy-realign-'))
  const p = new Pack(dir, randomUUID(), 'test-pack')
  try {
    const thread = p.agent('Builder', 'Delivery builder', 'B', { provider: 'claude-code', model: 'opus' })
    const member = p.one('select owner from threads where id=?', thread).owner
    setRecoveryPolicy(p, member, {
      primary: { provider: 'claude-code', model: 'opus' },
      chat: [{ provider: 'codex-account', model: 'gpt-6.2-sol' }],
      work: [
        { provider: 'codex-account', model: 'gpt-6.2-sol' },
        { provider: 'antigravity', model: 'gemini-4-neon-high' },
      ],
    })

    // Simulate bind switching Builder from Opus -> Neon High
    const next = { provider: 'antigravity' as const, model: 'gemini-4-neon-high' }
    const aligned = realignRecoveryPolicyOnBind(p, member, next)
    assert.ok(aligned)
    assert.deepEqual(aligned.primary, next)
    assert.ok(!aligned.work.some((x) => x.provider === 'antigravity'))
    assert.ok(!aligned.chat.some((x) => x.provider === 'antigravity'))
    assert.equal(aligned.work[0]?.provider, 'codex-account')

    // Verify synthetic Neon quota triggers automatic failover to Cody!
    p.run(
      'insert or replace into subscription_quota_cooldowns values(?,?,?)',
      member,
      'antigravity',
      Date.now() + 600_000,
    )
    const fallback = nextRecoveryBinding(p, member, next, 'work')
    assert.equal(fallback?.provider, 'codex-account')
    assert.equal(fallback?.model, 'gpt-6.2-sol')
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
