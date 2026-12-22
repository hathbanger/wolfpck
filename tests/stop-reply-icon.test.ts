import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('the pending reply shows activity without a Stop control in chat', () => {
  const source = readFileSync(new URL('../ui/app/chatStatus.tsx', import.meta.url), 'utf8')
  const indicator = source.match(/const pendingReplyProgress = pendingReply && \(\s*<div className="work-status chat-reply-progress">([\s\S]*?)<\/div>\s*\)/)?.[1]
  assert.ok(indicator, 'expected the indicator to render only for a pending reply')
  assert.match(indicator, /<ActivityPhrase\b[^>]*ariaLabel="Replying"\s*\/>/)
  assert.doesNotMatch(indicator, /<(?:Button|button|Square)\b/)
})
