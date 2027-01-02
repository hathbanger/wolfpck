import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { Pack } from '../runtime/store.ts'

test('desktop announces new replies and verified recoveries while routine Workshop news stays quiet', () => {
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
    p.event(chat, null, dexter, 'text', { text:'A new lesson was published.',skillRelease:'New lesson' })
    const news = p.event(chat, null, dexter, 'text', { text: '**Fixed** [the build](https://example.com/build).', skillRelease: 'Build', workshopWin: 'The blocked test passed.' })
    const acknowledgment = p.event(chat, null, dexter, 'text', { text: 'I’ll check.', acknowledgment: true })
    const reply = p.event(group, null, rivet, 'text', { text: 'Verified.' })
    feed.watch(p)
    assert.deepEqual(feed.collect(p).map(({iosPushContext: _, ...desktop}) => desktop), [
      { pack: p.id, thread: chat, event: news, title: 'Dexter · Workshop', sender: { member: dexter, name: 'Dexter', portrait_index: 0, color: null, pattern: 'solid', glasses: 'none', avatar: 'D' }, body: 'Fixed the build.' },
      { pack: p.id, thread: chat, event: acknowledgment, title: 'Dexter · Workshop', push: false, sender: { member: dexter, name: 'Dexter', portrait_index: 0, color: null, pattern: 'solid', glasses: 'none', avatar: 'D' }, body: 'I’ll check.' },
      { pack: p.id, thread: group, event: reply, title: 'Rivet · Workshop', sender: { member: rivet, name: 'Rivet', portrait_index: 1, color: null, pattern: 'solid', glasses: 'none', avatar: 'R' }, body: 'Verified.' },
    ])
    assert.deepEqual(feed.collect(p), [])

    const task = p.message(chat, 'Check the release.', true)
    p.run("update tasks set state='waiting_for_input' where id=?", task)
    const row = p.one('select * from tasks where id=?', task)
    const question = p.card(row, 'input', { assignmentQuestion: true, originThread: chat, question: 'Ship the release?' })
    const generic = p.card(row, 'input', { question: 'Review a system decision.' })
    const systemTask=p.message(chat,'Check a different release.',true)
    p.run("update tasks set state='waiting_for_input' where id=?",systemTask)
    const senderless = p.card(p.one('select * from tasks where id=?',systemTask), 'input', { question: 'Review a senderless decision.' })
    p.run("update events set author='system' where kind='card' and json_extract(body,'$.id')=?",senderless)
    const eventFor = (id: string) => p.one("select id from events where kind='card' and json_extract(body,'$.id')=?", id).id
    const notices = feed.collect(p)
    assert.deepEqual(notices.map(({ event, attention, sender }) => [event, attention, (sender as { member?: string } | undefined)?.member]), [
      [eventFor(question), true, dexter],
      [eventFor(senderless), true, undefined],
      [eventFor(generic), true, dexter],
    ])
    const restarted = desktopMessages()
    restarted.watch(p)
    assert.deepEqual(restarted.collect(p), [])
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
