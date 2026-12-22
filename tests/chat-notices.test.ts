import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { accountSignInExpired, accountSignInNeeded } from '../runtime/account-errors.ts'
import { duplicateSignInNotices } from '../ui/chat-notices.ts'

const notice = (id: string, text: string, task = 'turn') => ({ id, kind: 'error', task, body: { text } })

test('personal chat keeps one actionable sign-in notice during and after a turn', () => {
  const first = notice('1', accountSignInNeeded)
  const second = notice('2', accountSignInNeeded)
  const third = notice('3', accountSignInExpired)
  const reply = { id: 'reply', kind: 'text', task: 'turn', body: { text: 'Finished' } }
  const visible = (events: (typeof first)[], inline = new Set<string>()) => {
    const duplicates = duplicateSignInNotices(events, inline)
    return events.filter(event => !duplicates.has(event.id)).map(event => event.id)
  }
  assert.deepEqual(visible([first, second]), ['2'])
  assert.deepEqual(visible([first, second, reply, third]), ['reply', '3'])
  assert.deepEqual(visible([first, second, third], new Set(['2'])), ['2'])
  const denied = notice('denied', 'X DM not sent; local review did not start.')
  assert.deepEqual(visible([first, second, denied, notice('later', accountSignInNeeded, 'other')]), ['2', 'denied', 'later'])
  assert.deepEqual(visible([denied]), ['denied'])
})

test('a chat row without renderable content omits the article and its header', () => {
  const renderer = readFileSync(new URL('../ui/app/entryFrame.tsx', import.meta.url), 'utf8')
  assert.match(renderer, /if \(!content && !live && !batchItems\.length && !appSource && !retryStopped && !retryConversation\) return null\s+return \(\s*<article/)
})
