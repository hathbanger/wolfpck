import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'

test('code requests that mention repository docs become work instead of a shared-note error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wp-owner-paths-'))
  const p = new Pack(dir, randomUUID(), 'Paths')
  try {
    const thread = p.agent('Atlas', 'Engineering', 'A', { provider: 'ollama', model: 'fixture' })
    for (const text of [
      'Add feeCents(amountCents, international) to src/billing/fees.ts, capped at $25. Document the cap in docs/Fees.md and add tests.',
      'Update the README to mention the new fee cap.',
      'Add a section to docs/Webhooks.md about retries.',
      'Please update the design document for refunds.',
    ]) assert.ok(p.message(thread, text), text)
    assert.throws(() => p.message(thread, 'Update the shared note Roadmap with the fee cap.'), /Name an existing shared note/)
    assert.throws(() => p.message(thread, 'Add the fee cap to [[Pricing]].'), /Name an existing shared note/)
    p.knowledge.save({ key: randomUUID(), name: 'Pricing.md', base: null, text: 'Fees.' })
    const task = p.message(thread, 'Add the fee cap to [[Pricing]].')
    assert.ok(p.rows('select 1 from document_requests where task=?', task).length)
  } finally {
    p.db.close()
    await rm(dir, { recursive: true, force: true })
  }
})
