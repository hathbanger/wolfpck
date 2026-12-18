import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file: string) =>
  readFileSync(new URL(`../ui/${file}`, import.meta.url), 'utf8')

test('the Library inherits the live desktop palette rather than an OS-only palette', () => {
  const css = read('project-library.css')
  for (const [local, desktop] of Object.entries({
    bg: 'canvas',
    ink: 'ink',
    rule: 'line',
    control: 'surface',
  })) {
    assert.ok(css.includes(`--library-${local}: var(--${desktop});`))
  }
  assert.ok(!css.includes('prefers-color-scheme'))
  assert.match(css, /--tint:[^;]+var\(--library-control\)[^;]+var\(--category\)/)
  assert.match(css, /--accent:[^;]+var\(--library-ink\)[^;]+var\(--category\)/)
  assert.match(css, /\.document-markdown \{[^}]+background: var\(--library-control\)/)
  assert.match(
    read('library-garden.css'),
    /\.garden-finding,\s*\.garden-aside section \{[^}]+background: var\(--library-control\)/,
  )
})

test('the Library uses the same appearance picker without navigating away', () => {
  const library = read('ProjectLibrary.tsx')
  assert.match(library, /import \{ Appearance \} from '\.\/Settings'/)
  assert.match(
    library,
    /\{showAppearance && \([\s\S]*?<Appearance fail=\{setAppearanceError\} \/>[\s\S]*?\{gardening \?/,
  )
})
