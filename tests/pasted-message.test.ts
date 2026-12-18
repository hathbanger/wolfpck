import test from 'node:test'
import assert from 'node:assert/strict'
import { pastedMessage } from '../ui/pasted-message.ts'
const text = 'first line\n' + '<literal>'.repeat(100)
const paste = (html: string) => pastedMessage({ getData: type => type === 'text/html' ? html : text })
test('Wolfpack paste keeps the sender and complete multiline plain text', () => {
  assert.deepEqual(paste('<blockquote data-wolfpack-sender="UI%20Scribe"><pre>ignored</pre></blockquote>'), { sender: 'UI Scribe', text })
})
test('ordinary text, generic quotes and malformed metadata keep normal paste', () => {
  for (const html of ['', '<blockquote>ordinary</blockquote>', '<blockquote data-wolfpack-sender="%">']) assert.equal(paste(html), undefined)
})
