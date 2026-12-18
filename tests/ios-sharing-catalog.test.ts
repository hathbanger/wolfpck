import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { iosShareCatalog } from '../runtime/ios-sharing.ts'
import { Pack } from '../runtime/store.ts'
import { telegramOwnerMessage } from '../runtime/telegram-owner.ts'

test('the iOS share catalog ignores external Telegram threads, even when they precede the personal chat', t => {
  const root = mkdtempSync(`${tmpdir()}/wolfpack-share-catalog-`)
  const pack = new Pack(root, randomUUID(), 'Sharing')
  t.after(() => { pack.db.close(); rmSync(root, { recursive: true, force: true }) })
  const thread = pack.agent('Receiver', 'Fixture', 'R', { provider: 'ollama', model: 'fixture' })
  const member = pack.one('select owner from threads where id=?', thread).owner as string
  telegramOwnerMessage(pack, { source: 'telegram:1:2', member, repository: 'owner/repo' }, randomUUID(), 'External guest chat')
  const external = pack.one('select thread from telegram_owner_chats where member=?', member).thread
  pack.run('update threads set rowid=-1 where id=?', external)
  const recipient = iosShareCatalog([pack]).filter(row => row.member === member)
  assert.equal(recipient.length, 1)
  assert.equal(recipient[0].thread, thread)
  assert.notEqual(recipient[0].thread, external)
})
