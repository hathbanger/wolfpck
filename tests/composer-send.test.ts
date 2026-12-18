import assert from 'node:assert/strict'
import test from 'node:test'
import { reserveComposerSend } from '../ui/composer-send.ts'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const { openProfilePreferences } = createRequire(import.meta.url)('../desktop/profile-preferences.cjs')

function journal(t: import('node:test').TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-composer-send-'))
  let prefs = openProfilePreferences(root)
  t.after(() => { prefs.close(); rmSync(root, { force: true, recursive: true }) })
  return Object.assign(async (action: string, args: Record<string, string>) => {
    if (action === 'reserveComposerSend') return prefs.reserveComposerSend(args)
    assert.equal(action, 'finishComposerSend')
    prefs.finishComposerSend(args)
  }, { reopen() { prefs.close(); prefs = openProfilePreferences(root) } })
}

test('an unacknowledged message keeps its key across reopening and retires only on acceptance', async t => {
  const storage = journal(t), scope = 'pack/thread', text = 'fixture', payload = { text, fresh: true }
  const first = await reserveComposerSend(storage, scope, text, payload)
  storage.reopen()
  const recovered = await reserveComposerSend(storage, scope, text, payload)
  assert.equal(first.key, recovered.key)
  await recovered.finish()
  assert.notEqual((await reserveComposerSend(storage, scope, text, payload)).key, first.key)
})

test('changed reply or task settings do not silently resend an uncertain message', async t => {
  const storage = journal(t), text = 'fixture', scope = 'pack/thread'
  const first = await reserveComposerSend(storage, scope, text, { text, replyTo: 'original', fresh: true })
  await assert.rejects(reserveComposerSend(storage, scope, text, { text, fresh: false }), /may already have been sent/)
  assert.notEqual((await reserveComposerSend(storage, 'pack/other', text, { text })).key, first.key)
  assert.notEqual((await reserveComposerSend(storage, scope, 'new text', { text: 'new text' })).key, first.key)
})

test('a definitive first-attempt rejection releases the key without changing the draft', async t => {
  const storage = journal(t), text = 'fixture', scope = 'pack/thread'
  const first = await reserveComposerSend(storage, scope, text, { text, replyTo: 'expired', fresh: true })
  assert.equal(await first.rejectBeforeAcceptance(), true)
  const corrected = await reserveComposerSend(storage, scope, text, { text, fresh: false })
  assert.notEqual(corrected.key, first.key)
  await corrected.finish()
  assert.notEqual((await reserveComposerSend(storage, scope, text, { text, fresh: false })).key, corrected.key)
})

test('a definitive rejection of a retry does not resolve an earlier uncertain attempt', async t => {
  const storage = journal(t), text = 'fixture', scope = 'pack/thread', payload = { text, fresh: true }
  const first = await reserveComposerSend(storage, scope, text, payload)
  const retry = await reserveComposerSend(storage, scope, text, payload)
  assert.equal(await retry.rejectBeforeAcceptance(), false)
  assert.equal((await reserveComposerSend(storage, scope, text, payload)).key, first.key)
  await assert.rejects(reserveComposerSend(storage, scope, text, { text, fresh: false }), /may already have been sent/)
})
