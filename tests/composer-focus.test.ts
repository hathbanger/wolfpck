import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const dock = readFileSync(new URL('../ui/chat-dock.css', import.meta.url), 'utf8')

test('the chat editor has a horizontal inset and shows its focus cue on the outer dock', () => {
  assert.match(dock, /\.composer > textarea\s*\{[^}]*padding:\s*7px 8px;/)
  assert.match(dock, /\.composer:not\(\.drop-target\):has\(> textarea:focus-visible\)\s*\{[^}]*outline:\s*1px solid var\(--blue\);/)
  assert.doesNotMatch(dock, /textarea:focus(?:-visible)?\s*\{[^}]*outline:/)
})
