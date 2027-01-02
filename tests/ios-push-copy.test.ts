import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { Pack } from '../runtime/store.ts'
import { pushPayload } from '../server/apns.ts'

test('existing chat and decision notices carry only bounded context to the owner’s iPhone', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-push-copy-'))
  const p = new Pack(dir, uuid(), 'Delivery')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Dexter', 'Engineering', 'D', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const feed = desktopMessages()
  feed.watch(p)
  const task = (title: string, state: string) => {
    const root = uuid()
    p.run('insert into roots(id,objective) values(?,?)', root, 'Fixture')
    const id = p.task(root, member, thread, 'Raw tool input, not a notification topic', state)
    p.run('update tasks set display_title=? where id=?', title, id)
    return id
  }
  const question = (title: string, prompt: string, assignment = false) => {
    const id = task(title, 'waiting_for_input')
    p.card(p.one('select * from tasks where id=?', id), 'input', {
      question: prompt,
      choices: ['Secret choice'],
      ...(assignment && { assignmentQuestion: true, originThread: thread }),
    })
    return p.one("select id from events where task=? and kind='card'", id).id
  }
  const direct = question('Friday release', 'Should we ship on Friday?')
  const unsafe = question('Design review', 'Open /Users/sample/private first?', true)
  const approval = uuid()
  const approvalTask = task('Update the release notes', 'waiting_for_approval')
  p.run(
    "insert into operations values(?,?,'team.assignment',?,'pending')",
    approval,
    approvalTask,
    JSON.stringify({ question: 'Opaque tool arguments; do not send' }),
  )
  const approvalEvent = p.event(thread, approvalTask, member, 'approval', { id: approval })
  const completed = p.event(thread, task('Check the install links', 'completed'), member, 'text', {
    text: 'Raw result, not a preview',
  })
  const blocked = p.event(thread, task('Build the iPhone app', 'blocked'), member, 'text', {
    text: 'Token and internal details stay in chat',
  })
  const reply = p.event(thread, null, member, 'text', { text: 'Internal notes stay in chat' })
  const pulled = p.event(thread, null, member, 'text', {
    text: 'Raw CI diagnostics',
    watchNotice: 'merged',
    watchPullRequest: { number: 42, title: 'Fix the login screen', state: 'merged' },
  })
  p.event(thread, null, 'system', 'outcome', {
    text: 'Done: Count the penguins',
    questPhase: 'end',
    side: uuid(),
    sideReturn: uuid(),
  })
  const expected = new Map([
    [direct, ['Question: Friday release', 'Should we ship on Friday?']],
    [unsafe, ['Question: Design review', 'Open the chat to answer.']],
    [approvalEvent, ['Approval: Update the release notes', 'Open Wolfpack to approve or decline.']],
    [completed, ['Task: Check the install links', 'Finished. Open the chat for the result.']],
    [blocked, ['Task: Build the iPhone app', 'Blocked. Open the chat to see what’s needed.']],
    [reply, ['Reply from Dexter', 'Open the chat to read it.']],
    [pulled, ['PR #42: Fix the login screen', 'Merged.']],
  ])
  const notices = feed.collect(p)
  assert.equal(notices.length, expected.size)
  for (const notice of notices) {
    const { pack, thread: chat, event, attention, sender, iosPushContext } = notice
    assert.equal(typeof pack, 'string')
    assert.equal(typeof chat, 'string')
    assert.equal(typeof event, 'string')
    const destination = {
      pack: String(pack),
      thread: String(chat),
      event: String(event),
      attention: attention === true,
      sender,
      iosPushContext,
    }
    const owner = pushPayload(destination, true)
    const other = pushPayload(destination)
    const [title, body] = expected.get(destination.event)!
    const payload = JSON.parse(owner.body)
    assert.deepEqual(payload.aps.alert, { title, body })
    assert.deepEqual(payload.wolfpack, { pack: p.id, thread, event: destination.event })
    assert.deepEqual(JSON.parse(other.body).aps.alert, {
      title: 'Wolfpack',
      body: notice.attention ? 'A decision needs your attention.' : 'You have a new message.',
    })
    assert.equal(owner.collapse, other.collapse)
    assert.equal(owner.group, other.group)
    assert.equal(payload.aps['mutable-content'], 1)
    assert.doesNotMatch(owner.body, /Secret choice|\/Users\/|Opaque tool|Internal notes|Raw result|Raw CI/)
  }
  assert.deepEqual(feed.collect(p), [])
})
