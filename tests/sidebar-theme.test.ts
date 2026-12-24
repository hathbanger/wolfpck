import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { paletteTokens } from '../ui/appearance.ts'

const css = (path: string) =>
  readFileSync(new URL('../ui/' + path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rules = (source: string) =>
  [...source.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector.trim(),
    body,
  }))

test('the Improvements panel takes its colors from the theme', () => {
  const panel = rules(css('workshop.css')).filter(({ selector }) => selector.includes('improvement'))
  const surface = panel.find(({ selector }) => selector === '.right-sidebar.improvements')
  assert.ok(surface, 'the panel must outrank the shared .right-sidebar surface')
  assert.match(surface.body, /background: var\(--rail\)/)
  const aliases = [...surface.body.matchAll(/--([\w-]+): var\(--([\w-]+)\)/g)]
  for (const [, , token] of aliases) assert.ok(paletteTokens.includes(token as never), token)
  const known = new Set<string>([...paletteTokens, ...aliases.map(([, name]) => name), 'kind', 'danger'])
  const styles = [
    ...panel.map(({ body }) => body),
    css('agent-apps/activity.css'),
    css('agent-apps/crew-feed.css'),
  ].join('\n')
  for (const [, name] of styles.matchAll(/var\(--([\w-]+)/g))
    assert.ok(known.has(name), '--' + name + ' is not a theme color')
})

test('a Pack color does not replace a chosen palette in the left sidebars', () => {
  const overrides = rules(css('style.css')).filter(({ body }) =>
    /--(rail|quiet|line|hover|blue): var\(--pack-chat-/.test(body),
  )
  assert.ok(overrides.length)
  for (const { selector } of overrides)
    for (const part of selector.split(/,\s*\n/))
      if (/\.rail\b|\.packs-column/.test(part)) assert.match(part, /^:root:not\(\[data-custom-palette\]\) /)
})
