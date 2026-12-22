import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const renderer = readFileSync(new URL('../ui/app/ComposerStatus.tsx', import.meta.url), 'utf8')
const dock = readFileSync(new URL('../ui/chat-dock.css', import.meta.url), 'utf8')

test('Jump to latest shows only a named down arrow and retains the jump action', () => {
  const button = renderer.match(/<button\b[^>]*className="chat-jump-latest"[\s\S]*?<\/button>/)?.[0]
  assert.ok(button)
  assert.match(button, /aria-label="Jump to latest"/)
  assert.match(button, /title="Jump to latest"/)
  assert.match(button, /onClick=\{\(\) => \{\s*jumpToLatest\(\)/)
  assert.match(button, /\}\}\s*>\s*<ArrowDown\b[^>]*aria-hidden="true"[^>]*\/>\s*<\/button>$/)
})

test('the jump strip uses the transcript canvas and retains a wide hit area', () => {
  assert.match(dock, /\.chat-composer-dock:has\(> \.chat-footer-rows > \.chat-jump-latest\)\s*\{[^}]*background-color: var\(--canvas\);/)
  const button = dock.match(/\.chat-footer-rows > \.chat-jump-latest\s*\{([^}]+)\}/)?.[1]
  assert.ok(button)
  assert.match(button, /inline-size: min\(100%, 8rem\);/)
  assert.match(button, /min-height: 30px;/)
})
