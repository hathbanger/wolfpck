import { snapshotView } from './fixtures/snapshot-view.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { desktopNotificationUpdates, packInbox } from '../ui/pack-inbox-model.ts'
import type { PackNotificationItem } from '../runtime/pack-inbox.ts'
import { sentryRoutine } from '../runtime/routine-kinds.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { dispatchWatch, manageWatches, runWatchCheck } from '../runtime/github-watches.ts'
import { pendingNotificationItems } from '../runtime/pack-inbox.ts'
import { Pack } from '../runtime/store.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'

const update = (id: string): PackNotificationItem => ({ id, thread: `thread-${id}`, kind: 'update' })

test('desktop updates lead with wins and blockers, keep retries last, and preserve exact targets', () => {
  const unread = ['retry', 'missing', 'check-failure', 'win-new', 'ordinary', 'win-old', 'routine-failure', 'merged'].map(update)
  const watchNotices = new Map([['retry', 'retry'], ['check-failure', 'checks'], ['merged', 'merged']])
  const details = packInbox(snapshotView({
    cards: [], operations: [], reports: [], tasks: [{ id: 'watch', owner: 'wolf' }, { id: 'triage', owner: 'wolf' }],
    routineChat: { notices: { triage: { outcome: 'failed' } } },
    inboxUpdates: unread.filter(({ id }) => id !== 'missing').map(({ id }) => ({
      id, source: id.startsWith('win-') ? 'pack.win' : id === 'routine-failure' ? sentryRoutine : 'github.watch',
      title: 'Infrastructure checks', number: 42, url: 'https://github.com/example/repo/pull/42',
    })),
    events: unread.filter(({ id }) => id !== 'missing').map(({ id, thread }, at) => ({
      id, thread, at, kind: 'text', author: 'wolf', task: id === 'routine-failure' ? 'triage' : 'watch',
      body: { text: 'Identical message text should not decide priority.', watchNotice: watchNotices.get(id) },
    })),
  }))
  const byEvent = new Map(details.map(detail => [detail.event, detail]))
  const ordered = desktopNotificationUpdates(unread, byEvent)
  assert.deepEqual(ordered.map(({ id }) => id), ['win-new', 'win-old', 'merged', 'check-failure', 'routine-failure', 'missing', 'ordinary', 'retry'])
  for (const item of ordered) assert.strictEqual(item, unread.find(({ id }) => id === item.id))
  assert.equal(unread[0].id, 'retry', 'the original unread list is not reordered or consumed')
  assert.match(byEvent.get('check-failure')?.notification?.nextStep ?? '', /checks failed/)
  assert.match(byEvent.get('routine-failure')?.notification?.nextStep ?? '', /retry options/)
  assert.equal(byEvent.get('retry')?.notification?.tone, 'retry')
  assert.equal(byEvent.get('ordinary')?.notification, undefined)
})

test('watch polls store failed checks as a blocker and a transient read failure as a retry', async t => {
  const base = mkdtempSync(join(tmpdir(), 'wolfpack-notification-priority-'))
  const p = new Pack(base, randomUUID(), 'Delivery')
  t.after(() => {
    p.db.close()
    rmSync(base, { recursive: true, force: true })
  })
  const thread = p.agent('Triage', 'Track PRs', 'T', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const pr = {
    number: 42, kind: 'pull_request', title: 'Update tests', labels: [],
    url: 'https://github.com/example/repo/pull/42', state: 'OPEN',
    tracking: {
      ci: 'SUCCESS', draft: false, head: 'a'.repeat(40), linked: [],
      review: '', reviews: 0, comments: 0, mergeable: 'MERGEABLE',
      failed: [] as string[], assignees: [],
    },
  }
  const read = async () => ({ issues: [pr], configuredRepository: 'example/repo' })
  const owner = ownerPrincipal(p, member)
  await manageWatches(p, owner, { action: 'start', target: '#42' }, read, owner.guard)
  const watch = p.one('select id from github_watches').id
  pr.tracking.ci = 'FAILURE'
  pr.tracking.failed = ['CLI smoke test']
  for (const [outcome, priority] of [['ok', 'checks'], ['failed', 'retry']] as const) {
    const task = dispatchWatch(p, Date.now(), watch)
    assert.ok(task)
    p.run("update tasks set state='running',started=?,epoch=epoch+1 where id=?", Date.now(), task)
    await runWatchCheck(p, p.one('select * from tasks where id=?', task), new AbortController().signal, async () => ({
      id: randomUUID(), outcome, summary: outcome === 'failed' ? 'Fixture connection unavailable.' : '',
      data: outcome === 'ok' ? await read() : null, next: null, provenance: [], artifacts: [],
    }))
    const event = p.one("select id, body from events where task=? and thread=? and kind='text'", task, thread)
    assert.equal(JSON.parse(event.body).watchNotice, priority)
    assert.ok(pendingNotificationItems(p).some(item => item.id === event.id && item.thread === thread && item.kind === 'update'))
  }
  assert.equal(p.one('select status from github_watches where id=?', watch).status, 'watching')
  assert.equal(p.rows('select * from inbox_reviewed').length, 0)
})
