import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const dock = readFileSync(new URL('../ui/chat-dock.css', import.meta.url), 'utf8')

test('editor focus and file drop highlight the existing dock border without adding a stroke', () => {
  assert.match(dock, /\.composer:has\(> textarea:focus\),\s*\.chat-composer-dock > \.composer\.drop-target\s*\{\s*border-color:\s*var\(--blue\);\s*\}/)
  assert.doesNotMatch(dock, /\.composer[^\n{]*:has\(> textarea:focus(?:-visible)?\)[^{]*\{[^}]*(?:outline|box-shadow)\s*:/)
  assert.doesNotMatch(dock, /textarea:focus(?:-visible)?\s*\{[^}]*outline:/)
})

test('the chat editor keeps its horizontal inset and dock controls keep their own keyboard cue', () => {
  assert.match(dock, /\.composer > textarea\s*\{[^}]*padding:\s*7px 8px;/)
  assert.match(dock, /\.chat-composer-dock :is\(button, summary, \[tabindex='0'\]\):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--blue\);/)
})
