import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { attachFiles, readAttachment, turnAttachments } from '../runtime/chat-uploads.ts'
import { designFileType } from '../runtime/upload-types.ts'

function box(name: string, ...content: Buffer[]) {
  const size = Buffer.alloc(4)
  size.writeUInt32BE(8 + content.reduce((n, item) => n + item.length, 0))
  return Buffer.concat([size, Buffer.from(name), ...content])
}

function clip(name: string, brand: string, ...tracks: string[]) {
  const raw = Buffer.concat([
    box('ftyp', Buffer.from(brand), Buffer.alloc(4)),
    box('mdat', Buffer.from('sample binary')),
    box(
      'moov',
      ...tracks.map((handler) => box('trak', box('mdia', box('hdlr', Buffer.alloc(8), Buffer.from(handler))))),
    ),
  ])
  return { name, bytes: raw.toString('base64') }
}

test('a chat stores playable clip containers once and rejects mismatched or truncated batches atomically', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-clips-'))
  const id = randomUUID()
  let pack = new Pack(dir, id, 'Studio')
  t.after(() => {
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const binding = { provider: 'ollama', model: 'fixture' } as const
  const thread = pack.agent('Scout', 'Research', 'S', binding)
  const other = pack.agent('Cloud', 'Design', 'C', binding)
  const audio = clip('Voice.m4a', 'M4A ', 'soun')
  const video = clip('Recording.mp4', 'isom', 'vide', 'soun')
  const movie = clip('Demo.mov', 'qt  ', 'vide')
  const input = { thread, key: randomUUID(), caption: 'For review', files: [audio, video, movie] }
  for (const bad of [
    { ...video, name: audio.name },
    { ...audio, name: video.name },
    { ...movie, name: video.name },
    { ...video, bytes: video.bytes.slice(0, -4) },
    clip('Image.mp4', 'heic', 'pict'),
    clip('Empty.mov', 'qt  '),
    { name: audio.name, bytes: Buffer.from('ordinary text').toString('base64') },
  ])
    assert.throws(() => attachFiles(pack, { ...input, files: [audio, bad] }), /clip contents/)
  assert.equal(pack.one('select count(*) n from chat_file_bytes').n, 0)
  assert.equal(pack.one('select count(*) n from tasks').n, 0)
  assert.equal(attachFiles(pack, input), input.key)
  pack.db.close()
  pack = new Pack(dir, id)
  assert.equal(attachFiles(pack, input), input.key)
  assert.equal(pack.one('select count(*) n from tasks').n, 1)
  const { task, body } = pack.one("select task,body from events where kind='upload' and id=?", input.key)
  const { files } = JSON.parse(body)
  assert.deepEqual(
    files.map((file: { type: string }) => file.type),
    ['audio/mp4', 'video/mp4', 'video/quicktime'],
  )
  for (const [index, file] of input.files.entries()) {
    const args = { thread, event: input.key, hash: files[index].hash }
    assert.equal(readAttachment(pack, args).bytes, file.bytes)
    assert.throws(() => readAttachment(pack, { ...args, thread: other }))
    assert.throws(() => designFileType(file.name))
  }
  const attachments = turnAttachments(pack, thread, task)
  assert.deepEqual(attachments.images, [])
  assert.doesNotMatch(attachments.context, /sample binary/)
})
