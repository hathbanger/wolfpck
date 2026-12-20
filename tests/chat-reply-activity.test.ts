import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { roleFor } from '../server/roles.ts'
import { Pack } from '../runtime/store.ts'
import { recordPublicTaskUpdate, recordThought, taskFeedActivity, taskFeedHistory, taskFeedHistoryOutcomes } from '../runtime/task-trace.ts'
import { breadcrumbText, orderTaskFeedHistory, publicReplyProgress, taskBreadcrumbs, taskFeedLabel } from '../ui/task-feed-activity.ts'

const read = (file: string) => readFileSync(new URL('../ui/' + file, import.meta.url), 'utf8')

test('a running reply docks at the end of the chat, above the composer, with sentences only', () => {
  assert.ok(runtimeCommands.has('taskFeedActivity'))
  assert.equal(roleFor('taskFeedActivity'), 'viewer')
  const chat = read('main.tsx')
  assert.match(chat, /if \(liveTask && !inlineResult && dockedTask\(liveTask\)\) return null/)
  assert.match(chat, /\{dockedWork\.map\(\(\{ slot, task \}\) => \(!ownerChat \|\| directWork\?\.slot\.id === slot\.id\) && \([\s\S]*?<ConversationTask key=\{task\.id\}[\s\S]*?\{ownerChat && !directWork && pendingReplyProgress\}\s*<div className="transcript-end"[^>]*\/>[\s\S]*?<div className="chat-composer-dock">/)
  assert.match(chat, /\{!ownerChat && pendingReplyProgress\}/)
  assert.match(chat, /!directRuntimeReply && !\(directWork && \(status === 'Working' \|\| status === 'Pack paused'\)\)/)
  assert.match(chat, /\{liveTask && <ConversationTask key=\{liveTask.id\} pack=\{pack\} task=\{liveTask\} \{\.\.\.activityExpansion\(liveTask.id\)\} replyComplete=\{!!inlineResult\}/)
  assert.match(chat, /expandedActivities\.has\(key\)/)
  assert.match(chat, /task=\{task\} \{\.\.\.activityExpansion\(task.id\)\}/)
  const activity = read('ConversationTask.tsx')
  assert.match(activity, /className="task-crumbs" aria-label="Recent progress" hidden=\{expanded\}/)
  assert.match(activity, /className="task-activity-trigger" aria-expanded=\{expanded\}[^>]*onClick=\{event => toggle\(event.currentTarget\)\}/s)
  assert.match(activity, /\{expanded \? <PublicActivity/)
  assert.equal(activity.split('{taskLink()}').length - 1, 2)
  assert.doesNotMatch(activity, /Show activity|task\.thought|taskTrace|TaskThinking/)
})

test('direct replies keep two meaningful prior updates without duplicating the current sentence', () => {
  const update = (id: string, text: string) => ({ id, kind: 'update' as const, at: 1, text })
  const tool = { id: 't', kind: 'tool' as const, at: 2, tool: 'computer.run', outcome: 'ok' }
  assert.deepEqual(publicReplyProgress([tool, update('blank', ' ')]), { updates: [], recent: [], label: undefined })
  const first = update('1', 'I’m checking the branch.')
  assert.equal(publicReplyProgress([first]).label, 'Checking the branch.')
  const second = update('2', 'I’ll run the regression tests.')
  assert.equal(publicReplyProgress([first, second]).label, 'Next: run the regression tests.')
  assert.deepEqual(publicReplyProgress([first, second, update('repeat', first.text)]).recent, [{ id: '2', text: second.text }])
  const last = update('3', 'Tests are blocked:\n the required desktop fixture is unavailable for this checkout.')
  const progress = publicReplyProgress([first, second, last, tool])
  assert.deepEqual(progress.recent.map(item => item.id), ['1', '2'])
  assert.deepEqual(progress.updates.map(item => item.id), ['1', '2', '3'])
  assert.equal(progress.label, 'Tests are blocked: the required desktop fixture is unavailable…')
})

test('breadcrumbs keep the last five sentences, one short sentence each', () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ id: 'u' + i, kind: 'update' as const, at: i, text: `Step ${i}. More detail here.` }))
  const tool = { id: 't', kind: 'tool' as const, at: 9, tool: 'computer.run', outcome: 'ok' }
  assert.deepEqual(taskBreadcrumbs([...items, tool]).map(c => c.text), ['Step 3.', 'Step 4.', 'Step 5.', 'Step 6.', 'Step 7.'])
  assert.equal(breadcrumbText('x'.repeat(200)).length, 90)
  assert.equal(breadcrumbText('Version 1.2 ships today'), 'Version 1.2 ships today')
})

test('only the running chat indicator pulses, with no layout animation or reduced-motion pulse', () => {
  const activity = read('ConversationTask.tsx')
  assert.match(activity, /const running = activity === 'running'/)
  assert.match(activity, /data-running=\{running\}/)
  assert.match(activity, /\{running\s*\? <span className="task-dots"[^\n]*\n\s*: <span className="task-signal"/)
  assert.match(activity, /paused \? 'paused' : execution\?\.state === 'waiting_for_teammate' \? 'waiting_for_teammate' : 'running'/)
  assert.match(activity, /<ActivityPhrase activity=\{activity\} progress=\{currentLabel\}/)

  const css = read('conversation-task.css')
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\s*\.task-activity\[data-running="true"\] > \.task-dots \{\s*animation: task-dots-pulse [^;]+ infinite;/)
  assert.doesNotMatch(css, /\.task-(?:signal|dots i)[^{]*\{[^}]*animation\s*:/)
  const pulse = css.match(/@keyframes task-dots-pulse \{\s*0%, 100% \{ opacity: ([\d.]+); \}\s*50% \{ opacity: ([\d.]+); \}\s*\}/)
  assert.ok(pulse, 'pulse must animate opacity only')
  assert.ok(Number(pulse[1]) < Number(pulse[2]), 'pulse must visibly brighten the dots')
})

test('the chat controls wrap and stay focus-visible', () => {
  const css = read('conversation-task.css')
  assert.match(css, /\.task-status-row \{[^}]*display: flex;[^}]*flex-wrap: wrap;/)
  assert.match(css, /\.task-activity-trigger:focus-visible,\s*\.reply-public-activity \.task-view:focus-visible \{[^}]*outline: 2px solid/)
  assert.match(css, /\.task-crumbs li:last-child/)
})

test('the feed keeps the latest seven sentences and seven tools, and preserves tool outcomes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-feed-'))
  const p = new Pack(dir, randomUUID(), 'Activity fixture')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Sample', 'Test', 'S', { provider: 'ollama', model: 'fixture' })
  p.tx(() => p.message(thread, 'Check the destination'))
  const task = p.claim()!
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, thread, task.id)
  recordThought(p, task.id, run, 'Private even if newer', 999)
  assert.deepEqual(taskFeedActivity(p, task.id), [])
  assert.equal(publicReplyProgress(taskFeedActivity(p, task.id)).label, undefined)
  recordPublicTaskUpdate(p, task.id, 'Checking the branch.', 1)
  recordPublicTaskUpdate(p, task.id, 'Branch checked.', 1)
  const sameTime = publicReplyProgress(taskFeedActivity(p, task.id))
  assert.deepEqual(sameTime.recent.map(item => item.text), ['Checking the branch.'])
  assert.deepEqual(publicReplyProgress(taskFeedActivity(p, task.id), false).recent.map(item => item.text), ['Checking the branch.', 'Branch checked.'])
  assert.equal(sameTime.label, 'Branch checked.')
  p.run('delete from task_public_updates where task=?', task.id)

  const addTool = (at: number, outcome: string) => {
    const id = randomUUID()
    p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
      values(?,'agent',?,'fixture',?,?,?,'browser.verify','fixture',0,?,?,?)`,
    id, task.owner, thread, run, task.root, at, outcome === 'running' ? null : at + 1, outcome)
    return id
  }
  const labels = () => taskFeedActivity(p, task.id).map(taskFeedLabel)
  const tool = addTool(10, 'running')
  assert.deepEqual(labels(), ['Checking the website…'])
  p.run("update kit_activity set outcome='ok',finished=11 where id=?", tool)
  assert.deepEqual(labels(), ['Checked the website'])
  recordPublicTaskUpdate(p, task.id, 'I’ll compare the homepage with the saved preview.', 12)
  recordPublicTaskUpdate(p, task.id, 'I’ll compare the homepage with the saved preview.', 13)
  addTool(20, 'failed')
  addTool(30, 'interrupted')
  addTool(40, 'unknown')
  addTool(50, 'queued')
  addTool(60, 'cancelled')
  assert.deepEqual(labels(), ['Checked the website', 'I’ll compare the homepage with the saved preview.',
    'Website check · failed', 'Website check · interrupted', 'Website check · unconfirmed',
    'Website check · queued', 'Website check · cancelled'])
  addTool(70, 'running')
  assert.ok(labels().includes('I’ll compare the homepage with the saved preview.'))
  assert.equal(labels().at(-1), 'Checking the website…')
  p.run("update tasks set state='interrupted' where id=?", task.id)
  assert.equal(labels().at(-1), 'Website check · interrupted')
  for (let i = 0; i < 10; i++) recordPublicTaskUpdate(p, task.id, `Update ${i}`, 100 + i)
  assert.deepEqual(labels().filter(label => label.startsWith('Update')), Array.from({ length: 7 }, (_, i) => `Update ${i + 3}`))
  assert.equal(labels().filter(label => !label.startsWith('Update')).length, 7)
  assert.equal(p.one('select count(*) n from task_public_updates where task=?', task.id).n, 11)
})


test('expanded history pages all recorded public updates and actions in stable chronological order', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-feed-history-'))
  const p = new Pack(dir, randomUUID(), 'History fixture')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Sample', 'Test', 'S', { provider: 'ollama', model: 'fixture' })
  const id = p.tx(() => p.message(thread, 'Review activity history'))
  const task = p.claim()!
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, thread, id)
  const addTool = (runId: string, at: number, tool = 'computer.run') => {
    const invocation = randomUUID()
    p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
      values(?,'agent',?,'fixture',?,?,?,?,'fixture',0,?,?,'ok')`, invocation, task.owner, thread, runId, task.root, tool, at, at + 1)
    return 'tool:' + invocation
  }
  recordThought(p, id, run, 'Private even in expanded history', 100)
  const initial = 'A public update with more text than the preview will show. '.repeat(5).trim()
  recordPublicTaskUpdate(p, id, initial, 1)
  assert.match(taskFeedActivity(p, id).map(taskFeedLabel)[0], /^.{1,179}…$/)
  const tools = Array.from({ length: 68 }, () => addTool(run, 2))
  for (let i = 0; i < 68; i++) recordPublicTaskUpdate(p, id, `Step ${i}`, 2)
  const lastTool = addTool(run, 3)
  const oldId = tools[0].slice('tool:'.length)
  p.run("update kit_activity set outcome='running',finished=null where id=?", oldId)
  const sibling = p.tx(() => p.message(thread, 'Other activity'))
  const otherRun = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", otherRun, thread, sibling)
  const siblingTool = addTool(otherRun, 2)
  recordPublicTaskUpdate(p, sibling, 'Sibling task update', 2)
  assert.equal(taskFeedActivity(p, id).length, 14)
  const first = taskFeedHistory(p, id)
  assert.equal(first.items.length, 64)
  assert.equal(first.hasMore, true)
  assert.equal(first.items.map(taskFeedLabel)[0], initial)
  let all = [...first.items]
  let after = first.cursor
  let pageCount = 1
  while (pageCount < 4) {
    const page = taskFeedHistory(p, id, after)
    all.push(...page.items)
    after = page.cursor
    pageCount++
    if (!page.hasMore) break
  }
  all = orderTaskFeedHistory(all)
  assert.equal(pageCount, 3)
  assert.equal(all.length, 138)
  assert.equal(new Set(all.map(item => item.id)).size, all.length)
  assert.deepEqual(all.filter(item => item.kind === 'update').map(taskFeedLabel), [initial, ...Array.from({ length: 68 }, (_, i) => `Step ${i}`)])
  assert.deepEqual(all.map(item => item.kind), [...Array(69).fill('update'), ...Array(69).fill('tool')])
  assert.deepEqual(all.filter(item => item.kind === 'tool').map(item => item.id), [...tools, lastTool])
  assert.ok(!all.some(item => item.id === siblingTool))
  assert.deepEqual(taskFeedHistory(p, id, after), { items: [], cursor: after, hasMore: false })
  assert.ok(!taskFeedActivity(p, id).some(item => item.id === tools[0]), 'the running action already fell out of the preview')
  assert.deepEqual(taskFeedHistoryOutcomes(p, id, [oldId, siblingTool.slice(5)]).map(item => [item.id, item.pending]), [[tools[0], true]])
  p.run("update kit_activity set outcome='failed',finished=5 where id=?", oldId)
  p.run("update tasks set state='completed' where id=?", id)
  assert.deepEqual(taskFeedHistoryOutcomes(p, id, [oldId]).map(item => [taskFeedLabel(item), item.pending]), [['Local command · failed', false]])

  // A new update at the previous tool timestamp sorts BEFORE that tool, and
  // a delayed action can sort even earlier. Neither may be skipped on refresh.
  recordPublicTaskUpdate(p, id, 'Same-millisecond public update', 3)
  const delayedTool = addTool(run, 2)
  const tail = taskFeedHistory(p, id, after)
  const merged = orderTaskFeedHistory([...all, ...tail.items])
  assert.deepEqual(tail.items.map(item => item.id), [merged.at(-2)!.id, delayedTool])
  assert.deepEqual(merged.slice(-3).map(item => item.id), [delayedTool, tail.items[0].id, lastTool])
  assert.equal(taskFeedLabel(merged.at(-2)!), 'Same-millisecond public update')
  assert.equal(new Set(merged.map(item => item.id)).size, 140)
  assert.deepEqual(taskFeedHistory(p, id, tail.cursor).items, [])
})
