import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import type { PackEnvelope as Envelope } from '../runtime/pack-envelope.ts'

function writer(parent: number, packs: string) {
  const rows = execFileSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' })
  return rows.split('\n').map(s => s.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).find(m => m && Number(m[2]) === parent && m[3].includes('/runtime/service.ts') && m[3].includes(packs))?.[1]
}

test('the last window closes before a delivered consultation loses its writer', { skip: process.platform !== 'darwin' }, async t => {
  const profile = mkdtempSync(join(tmpdir(), 'wp-consult-recovery-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const packs = join(profile, 'packs')
  const p = new Pack(packs, randomUUID(), 'Recovery')
  let q: Envelope
  try {
    const binding = { provider: 'ollama' as const, model: 'fixture' }
    const thread = p.agent('DATBOI', 'Build', 'D', binding)
    p.agent('Vox', 'Research', 'V', binding)
    const context = p.message(thread, 'Read the design brief')
    p.run("update tasks set state='completed' where id=?", context)
    p.tx(() => p.message(thread, 'chat with Vox on it'))
    q = JSON.parse(p.one("select body from outbox where json_extract(body,'$.kind')='question'").body)
    // Hold dispatch until the last window closes and model claims until recovery.
    p.run('update outbox set next=? where id=?', Number.MAX_SAFE_INTEGER, q.id)
    p.run('update pack set paused=1')
    // Recipient persistence still commits; only the sender confirmation rolls back.
    p.db.exec(`create trigger hold_confirmation before update of confirmed_at on outbox
      when json_extract(old.body,'$.kind')='question'
      begin select raise(abort,'fixture: confirmation held'); end`)
  } finally {
    p.db.close()
  }
  const db = new DatabaseSync(join(p.dir, 'state.sqlite'))
  t.after(() => db.close())
  db.exec('pragma busy_timeout=3000')
  const app = await _electron.launch({ args: [resolve('.')], env: { HOME: profile, PATH: process.env.PATH!, WOLFPACK_PROFILE: profile, WOLFPACK_NODE: process.execPath, WOLFPACK_TEST_WINDOW: 'hidden' } })
  try {
    await app.firstWindow()
    // Stub only model output; peers, writer, supervision and SQLite are real.
    await app.evaluate(() => {
      globalThis.fetch = async url => {
        if (String(url) !== 'http://127.0.0.1:11434/v1/chat/completions') throw Error('Unexpected fixture request')
        const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({ id: 'fixture', model: 'fixture', created: 1, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'
        return new Response(chunk({ role: 'assistant', content: 'Recovery fixture answer.' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
      }
    })
    const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
    assert.equal(await windows(), 1)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await expect.poll(windows).toBe(0)
    db.prepare('update outbox set next=0 where id=?').run(q.id)
    const receipt = db.prepare("select id,state from outbox where json_extract(body,'$.kind')='receipt' and json_extract(body,'$.parent')=?")
    const task = db.prepare('select state,epoch from tasks where id=? and owner=? and root=?')
    const delivery = db.prepare("select count(*) n from events where task=? and json_extract(body,'$.message')=?")
    const original = db.prepare('select state,confirmed_at from outbox where id=?')
    const wait = { timeout: 30000 }
    await expect.poll(() => receipt.all(q.id).length, wait).toBe(1)
    const receiptId = receipt.get(q.id)!.id
    assert.equal(delivery.get(q.task, q.id)!.n, 1)
    assert.equal(task.get(q.task, q.to, q.root)!.state, 'queued')
    assert.equal(original.get(q.id)!.confirmed_at, null)
    const parent = app.process().pid!
    const old = writer(parent, packs)
    assert.ok(old, 'Expected the writer for this test profile')
    process.kill(Number(old), 'SIGKILL')
    await expect.poll(() => { const pid = writer(parent, packs); return !!pid && pid !== old }, wait).toBe(true)
    db.exec('drop trigger hold_confirmation; update pack set paused=0')
    await expect.poll(() => original.get(q.id)?.state, wait).toBe('persisted')
    const answers = db.prepare("select state,body from outbox where json_extract(body,'$.kind')='answer' and json_extract(body,'$.parent')=?")
    await expect.poll(() => answers.get(q.id)?.state, wait).toBe('persisted')
    assert.equal(answers.all(q.id).length, 1)
    assert.equal(JSON.parse(String(answers.get(q.id)!.body)).text, 'Recovery fixture answer.')
    assert.equal(task.get(q.task, q.to, q.root)!.epoch, 1, 'one recipient claim')
    assert.equal(delivery.get(q.task, q.id)!.n, 1)
    assert.deepEqual(receipt.all(q.id).map(r => [r.id, r.state]), [[receiptId, 'persisted']])
    assert.equal(await windows(), 0)
  } finally {
    await app.close()
  }
})
