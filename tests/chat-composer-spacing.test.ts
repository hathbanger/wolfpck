import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const css = readFileSync(new URL('../ui/style.css', import.meta.url), 'utf8')

test('chat transcript ends reserve the standard message gap independently of activity', () => {
  const endRules = [...css.matchAll(/([^{}]+\.transcript-end[^{}]*)\{([^{}]*)\}/g)]
    .filter(([, selector]) => selector.trim().startsWith('.chat-stage > .transcript'))
  const endPadding = endRules.filter(([, , body]) => body.includes('padding-block-end:'))
  assert.deepEqual(endPadding.map(([, selector, body]) => [selector.trim(), body.trim()]), [
    ['.chat-stage > .transcript:has(> .transcript-end:last-child)', 'padding-block-end: var(--chat-message-gap);'],
  ])
  assert.match(css, /\.entry\s*\{\s*margin: 0 0 var\(--chat-message-gap\);/)
  assert.match(css, /\.chat-stage > \.transcript > \.entry:has\(\+ \.transcript-end:last-child\)\s*\{\s*margin-block-end: 0;/)
})
