import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { colorMode, palettes, paletteTokens, selectedTheme } from '../ui/appearance.ts'

test('native iOS color palettes and wolf geometry match the desktop source', () => {
  const script = fileURLToPath(new URL('../scripts/sync-ios-appearance.ts', import.meta.url))
  execFileSync(process.execPath, [script, '--check'])
})

test('offers six unique palettes in each mode without counting System', () => {
  for (const mode of ['light', 'dark'] as const) {
    const group = palettes.filter(([, , value]) => value === mode)
    assert.equal(group.length, 6)
    assert.equal(new Set(group.map(([id]) => id)).size, 6)
    assert.equal(new Set(group.map(([, , , colors]) => colors?.[0])).size, 6)
    for (const [id] of group) assert.equal(colorMode(id), mode)
  }
  assert.equal(colorMode('system'), 'system')
})

test('restores the saved palette only for its matching native appearance mode', () => {
  assert.equal(selectedTheme('light', 'linen'), 'linen')
  assert.equal(selectedTheme('dark', 'midnight'), 'midnight')
  assert.equal(selectedTheme('dark', 'linen'), 'dark')
  assert.equal(selectedTheme('dark', 'removed'), 'dark')
  assert.equal(selectedTheme('light', null), 'light')
  assert.equal(selectedTheme('system', 'midnight'), 'system')
})

function luminance(hex: string) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
    const x = parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255
    return sum + weight * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
  }, 0)
}

test('custom palette text tokens meet 4.5:1 on primary app backgrounds', () => {
  for (const [id, , , colors] of palettes) {
    if (!colors) continue
    assert.equal(colors.length, paletteTokens.length)
    for (const fg of ['ink', 'quiet', 'blue'] as const) {
      for (const bg of ['canvas', 'rail', 'surface', 'bubble', 'hover'] as const) {
        const a = luminance(colors[paletteTokens.indexOf(fg)])
        const b = luminance(colors[paletteTokens.indexOf(bg)])
        assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, `${id}: ${fg} on ${bg}`)
      }
    }
  }
})
