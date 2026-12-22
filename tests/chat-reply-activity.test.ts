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
import { breadcrumbText, orderTaskFeedHistory, publicReplyProgress, taskFeedLabel } from '../ui/task-feed-activity.ts'

const read = (file: string) => readFileSync(new URL('../ui/' + file, import.meta.url), 'utf8')

test('a running reply docks at the end of the chat, above the composer, with sentences only', () => {
  assert.ok(runtimeCommands.has('taskFeedActivity'))
  assert.equal(roleFor('taskFeedActivity'), 'viewer')
  const status = read('app/ComposerStatus.tsx')
  const entry = read('app/entryFrame.tsx')
  const tail = read('app/TranscriptTail.tsx')
  assert.match(read('app/transcriptEntry.tsx'), /if \(liveTask && !inlineResult && dockedTask\(liveTask\)\) return null/)
  assert.match(tail + read('app/Transcript.tsx') + read('app/ComposerDock.tsx') + read('app/ChatPage.tsx'), /\{dockedWork\.map\(\s*\(\{ slot, task \}\) =>\s*\(!ownerChat \|\| directWork\?\.slot\.id === slot\.id\) && \([\s\S]*?<ConversationTask\s+key=\{task\.id\}[\s\S]*?\{ownerChat && !directWork && pendingReplyProgress\}[\s\S]*?<TranscriptTail\b[\s\S]*?<div className="transcript-end"[^>]*\/>[\s\S]*?<div className="chat-composer-dock">[\s\S]*<Transcript\b[\s\S]*<ComposerDock\b/)
  assert.match(status, /\{!ownerChat && pendingReplyProgress\}/)
  assert.match(status, /!directRuntimeReply &&\s*!\(directWork && \(status === 'Working' \|\| status === 'Pack paused'\)\)/)
  assert.match(entry, /\{liveTask && \(\s*<ConversationTask\s+key=\{liveTask.id\}\s+pack=\{pack\}\s+task=\{liveTask\}\s+\{\.\.\.activityExpansion\(liveTask.id\)\}\s+replyComplete=\{!!inlineResult\}/)
  assert.match(read('app/useTranscriptView.ts'), /expandedActivities\.has\(key\)/)
  assert.match(tail, /task=\{task\}\s+\{\.\.\.activityExpansion\(task.id\)\}/)
  const activity = read('ConversationTask.tsx')
  assert.match(activity, /className="task-crumbs" aria-label="Recent progress" hidden=\{expanded\}/)
  assert.match(activity, /className="task-activity-trigger" aria-expanded=\{expanded\}[^>]*onClick=\{event => toggle\(event.currentTarget\)\}/s)
  assert.match(activity, /\{expanded \? <PublicActivity/)
  assert.equal(activity.split('{taskLink()}').length - 1, 2)
  assert.doesNotMatch(activity, /Show activity|task\.thought|taskTrace|TaskThinking/)
})

test('direct replies drop truthful past-tense breadcrumbs and keep the current activity present-tense', () => {
  const update = (id: string, text: string, at: number) => ({ id, kind: 'update' as const, at, text })
  const tool = (id: string, at: number, tool: string, outcome = 'ok') => ({ id, kind: 'tool' as const, at, tool, outcome })
  const first = update('1', 'I’ll check what the inbox needs to render inline choices.', 1)
  const second = update('2', 'I’ll check how the service applies a watch answer.', 4)
  const third = update('3', 'Next: check the managed-PR scope path so it stays intact.', 7)
  assert.equal(publicReplyProgress([first]).label, 'Checking what the inbox needs to render inline choices.')
  const firstResult = update('first-result', 'Checked what the inbox needs to render inline choices.', 3)
  const secondResult = update('second-result', 'Checked how the service applies a watch answer.', 6)
  const progress = publicReplyProgress([first, tool('first-read', 2, 'source.read'), firstResult, second,
    tool('next-read', 5, 'source.read'), secondResult, third])
  assert.deepEqual(progress.recent.map(item => item.text), ['Read project files', 'Checked what the inbox needs to render inline choices.', 'Read project files', 'Checked how the service applies a watch answer.'])
  assert.equal(progress.label, 'Checking the managed-PR scope path so it stays intact.')
  assert.equal(progress.recent.some(item => item.id === third.id), false)

  const unrelated = update('signed-build', 'I’ll check that the signed iPhone build installed.', 1)
  const misleading = publicReplyProgress([unrelated, tool('unrelated-read', 2, 'source.read'), second])
  assert.deepEqual(misleading.recent.map(item => item.text), ['Planned to check that the signed iPhone build installed.', 'Read project files'])
  assert.ok(!misleading.recent.some(item => item.text === 'Checked that the signed iPhone build installed.'))
  const noReceipt = publicReplyProgress([first, second])
  assert.equal(noReceipt.recent[0].text, 'Planned to check what the inbox needs to render inline choices.')
  const failed = publicReplyProgress([first, tool('fail', 2, 'source.read', 'failed'), second])
  assert.deepEqual(failed.recent.map(item => item.text), ['Planned to check what the inbox needs to render inline choices.', 'Project file read · failed'])
  const send = update('send', 'I’ll send the report to Slack.', 1)
  assert.deepEqual(publicReplyProgress([send, tool('read', 2, 'source.read'), second]).recent.map(item => item.text), ['Planned to send the report to Slack.', 'Read project files'])
  assert.deepEqual(publicReplyProgress([send, tool('sent', 2, 'slack.dm'), second]).recent.map(item => item.text), ['Planned to send the report to Slack.', 'Sent a Slack message'])

  const pair = update('pair', 'Reviewed the source. Running the focused tests.', 10)
  assert.deepEqual(publicReplyProgress([pair]).recent.map(item => item.text), ['Reviewed the source.'])
  assert.equal(publicReplyProgress([pair]).label, 'Running the focused tests.')
  const done = update('done', 'I found the missing branch condition.', 11)
  assert.equal(publicReplyProgress([done]).label, undefined)
  assert.deepEqual(publicReplyProgress([done, tool('active', 12, 'desktop.verify', 'running')]).recent, [{ id: 'done', text: 'Found the missing branch condition.' }])
  assert.equal(publicReplyProgress([done, tool('active', 12, 'desktop.verify', 'running')]).label, 'Checking the desktop app…')
  const blocked = update('blocked', 'Tests are blocked:\n the required desktop fixture is unavailable for this checkout.', 13)
  assert.equal(publicReplyProgress([blocked]).label, 'Tests are blocked: the required desktop fixture is unavailable…')
})

test('a completed, failed or cancelled tool cannot leave an obsolete active check', () => {
  const plan = { id: 'check', kind: 'update' as const, at: 1, text: 'I’ll check the website.' }
  const receipt = (outcome: string) => ({ id: 'browser', kind: 'tool' as const, at: 2, tool: 'browser.verify', outcome })
  for (const [outcome, label] of [['ok', 'Checked the website'], ['failed', 'Website check · failed'], ['cancelled', 'Website check · cancelled']]) {
    const progress = publicReplyProgress([plan, receipt(outcome)])
    assert.equal(progress.label, undefined)
    assert.deepEqual(progress.recent.map(item => item.text), ['Planned to check the website.', label])
  }
  assert.equal(publicReplyProgress([plan, receipt('running')]).label, 'Checking the website…')
  const earlierTool = { ...receipt('cancelled'), at: 0, finished: 3 }
  const lateCancellation = publicReplyProgress([earlierTool, plan])
  assert.equal(lateCancellation.label, undefined, 'settlement after the commentary retires its obsolete active label')
  assert.deepEqual(lateCancellation.recent.map(item => item.text), ['Planned to check the website.', 'Website check · cancelled'])
  const timeout = { id: 'timeout', kind: 'update' as const, at: 3, text: 'I’ll check the website. The browser timed out.' }
  const failed = publicReplyProgress([timeout])
  assert.equal(failed.label, undefined)
  assert.deepEqual(failed.recent.map(item => item.text), ['Planned to check the website.', 'The browser timed out.'])
  const next = { ...timeout, text: 'Reviewed the source. The browser timed out. Retrying the browser check.' }
  const resumed = publicReplyProgress([next, { ...receipt('running'), at: 4 }])
  assert.ok(resumed.recent.some(item => item.text === 'The browser timed out.'))
  assert.equal(resumed.label, 'Checking the website…')
  assert.equal(publicReplyProgress([next]).label, 'Retrying the browser check.')
})

test('breadcrumbs accumulate up to six past actions, plus a separate current step, and keep one concise sentence each', () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ id: 'u' + i, kind: 'update' as const, at: i, text: `Checked file ${i}. More detail here.` }))
  const current = { id: 'active', kind: 'update' as const, at: 11, text: 'I’ll run the regression tests.' }
  const progress = publicReplyProgress([...items, current])
  assert.deepEqual(progress.recent.map(c => c.text), ['Checked file 4.', 'Checked file 5.', 'Checked file 6.', 'Checked file 7.', 'Checked file 8.', 'Checked file 9.'])
  assert.equal(progress.label, 'Running the regression tests.')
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
  assert.deepEqual(sameTime.recent.map(item => item.text), ['Branch checked.'])
  assert.deepEqual(publicReplyProgress(taskFeedActivity(p, task.id), false).recent.map(item => item.text), ['Branch checked.'])
  assert.equal(sameTime.label, undefined)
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
  const settled = taskFeedActivity(p, task.id)[0]
  assert.equal(settled.kind === 'tool' && settled.finished, 11)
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
