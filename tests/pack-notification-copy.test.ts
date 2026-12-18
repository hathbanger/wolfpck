import test from 'node:test'
import assert from 'node:assert/strict'
import { notificationLine } from '../ui/pack-notification-copy.ts'

test('notification outcomes retain factual words and link labels without raw Markdown or URLs', () => {
  assert.equal(notificationLine('\n- **CI failed:** `CLI smoke test`. [See checks](https://github.com/org/repo/pull/42/checks)\n\nFull details.'), 'CI failed: CLI smoke test. See checks')
  assert.equal(notificationLine('https://github.com/org/repo/issues/42\n~~Pending~~ **Merged**.'), 'Merged.')
  assert.equal(notificationLine('https://github.com/org/repo/issues/42'), '')
  assert.equal(notificationLine('  '), '')
})

test('long notification outcomes stay compact and leave the full message in chat', () => {
  const text = 'Build failed. ' + 'Extra diagnostic context '.repeat(15)
  const outcome = notificationLine(text)
  assert.match(outcome, /^Build failed\./u)
  assert.match(outcome, /…$/u)
  assert(outcome.length <= 181)
})
