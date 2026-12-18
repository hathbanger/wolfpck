import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file: string) => readFileSync(new URL('../ui/' + file, import.meta.url), 'utf8')

test('the chat keeps the same task and activity disclosure when the inline reply arrives', () => {
  const chat = read('main.tsx')
  assert.match(chat, /\{liveTask && <ConversationTask key=\{liveTask.id\} task=\{liveTask\} replyComplete=\{!!inlineResult\}/)
  assert.doesNotMatch(chat, /inlineResult && <TaskThinking/)
  const activity = read('ConversationTask.tsx')
  const row = activity.indexOf('className="task-status-row"')
  const update = activity.indexOf('className="task-reply-update"')
  const disclosure = activity.indexOf('<TaskThinking chatActivity task={task.id}')
  assert.ok(row >= 0 && row < update && update < disclosure)
  assert.match(read('TaskThinking.tsx'), /chatActivity \? \(open \? 'Hide activity' : 'Show activity'\) : 'Thinking'/)
})
