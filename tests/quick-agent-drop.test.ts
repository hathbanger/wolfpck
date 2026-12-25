import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { attachFiles, sendStoredAttachment } from '../runtime/chat-uploads.ts'
import { Pack } from '../runtime/store.ts'
import { acceptsAvatarDrop } from '../ui/quick-drop.ts'

test('the avatar takes images only, and nothing while busy', () => {
  assert.equal(acceptsAvatarDrop([{ name: 'photo.png' }, { name: 'photo.JPG' }], false), true)
  assert.equal(acceptsAvatarDrop([{ name: 'photo.png' }], true), false)
  assert.equal(acceptsAvatarDrop([{ name: 'notes.txt' }], false), false)
  assert.equal(acceptsAvatarDrop([{ name: 'photo.png' }, { name: 'setup.exe' }], false), false)
  assert.equal(acceptsAvatarDrop([], false), false)
})

test('a dropped photo is saved without a task, then sent once with the typed message', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-avatar-drop-'))
  const p = new Pack(join(root, 'packs'), crypto.randomUUID(), 'Avatar drop fixture')
  t.after(() => {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const thread = p.agent('Dibs', 'Synthetic agent', 'D', { provider: 'ollama', model: 'fixture' })
  const key = crypto.randomUUID()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  const tasks = () => p.rows('select id from tasks where thread=?', thread).length
  attachFiles(p, { thread, key, files: [{ name: 'photo.png', bytes: png }] })
  assert.equal(tasks(), 0)
  const send = { thread, event: key, caption: 'What is wrong here?' }
  const task = sendStoredAttachment(p, send)
  assert.equal(sendStoredAttachment(p, send), task)
  assert.equal(tasks(), 1)
  const upload = p.rows('select task,body from events where id=?', key)[0]
  assert.equal(upload.task, task)
  const caption = p.rows('select task,body from events where id=?', JSON.parse(upload.body).captionEvent)[0]
  assert.equal(caption.task, task)
  assert.equal(JSON.parse(caption.body).text, send.caption)
  assert.equal(p.rows("select id from events where thread=? and kind='upload'", thread).length, 1)
})
