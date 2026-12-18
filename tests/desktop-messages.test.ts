import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { Pack } from '../runtime/store.ts'

test('only new committed owner-visible agent messages and release news enter desktop notifications', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-messages-'))
  const p = new Pack(dir, randomUUID(), 'Workshop')
  try {
    const binding = { provider: 'ollama' as const, model: 'fixture' }
    const chat = p.agent('Dexter', 'Improve the Pack', 'D', binding)
    const second = p.agent('Rivet', 'Engineering', 'R', binding)
    const owner = (id: string) => p.one('select owner from threads where id=?', id).owner
    const dexter = owner(chat), rivet = owner(second)
    const pair = randomUUID(), group = randomUUID()
    p.run('insert into threads(id,owner,peer) values(?,?,?)', pair, dexter, rivet)
    p.run('insert into threads(id,owner) values(?,?)', group, dexter)
    p.run('insert into groups values(?,?)', group, JSON.stringify([dexter, rivet]))
    p.event(chat, null, dexter, 'text', { text: 'Old reply.' })
    const feed = desktopMessages()
    feed.watch(p)
    assert.throws(() => p.tx(() => {
      p.event(chat, null, dexter, 'text', { text: 'Uncommitted.' })
      throw Error('Rollback')
    }))
    const hidden = p.event(chat, null, dexter, 'text', { text: 'Hidden.' })
    p.run('insert into hidden_messages values(?)', hidden)
    p.event(chat, null, 'owner', 'text', { text: 'Request.' })
    p.event(pair, null, rivet, 'text', { text: 'Internal conversation.' })
    p.event(chat, null, rivet, 'text', { text: 'Internal assignment.' })
    p.event(chat, null, dexter, 'text', { text: 'Receipt.', heldReceipt: true })
    p.event(chat, null, dexter, 'github_activity', {
      category: 'issue_queue', group: 'queue', text: 'Issue queue: #42 Running',
      changes: [{ url: 'https://github.com/org/repo/issues/42', state: 'Running', detail: 'Builder running' }],
    })
    const news = p.event(chat, null, dexter, 'text', { text: '**Fixed** [the build](https://example.com/build).', skillRelease: 'Build' })
    const acknowledgment = p.event(chat, null, dexter, 'text', { text: 'I’ll check.', acknowledgment: true })
    const reply = p.event(group, null, rivet, 'text', { text: 'Verified.' })
    feed.watch(p)
    assert.deepEqual(feed.collect(p), [
      { pack: p.id, thread: chat, event: news, title: 'Dexter · Workshop', sender: { name: 'Dexter', portrait_index: 0, color: null, pattern: 'solid', glasses: 'none', avatar: 'D' }, body: 'Fixed the build.' },
      { pack: p.id, thread: chat, event: acknowledgment, title: 'Dexter · Workshop', push: false, sender: { name: 'Dexter', portrait_index: 0, color: null, pattern: 'solid', glasses: 'none', avatar: 'D' }, body: 'I’ll check.' },
      { pack: p.id, thread: group, event: reply, title: 'Rivet · Workshop', sender: { name: 'Rivet', portrait_index: 1, color: null, pattern: 'solid', glasses: 'none', avatar: 'R' }, body: 'Verified.' },
    ])
    assert.deepEqual(feed.collect(p), [])
    const restarted = desktopMessages()
    restarted.watch(p)
    assert.deepEqual(restarted.collect(p), [])
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
