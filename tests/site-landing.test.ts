import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { loadImage } from '@napi-rs/canvas'
import { warlordPath, warlordPaths } from '../runtime/warlord-mark.ts'
import { publicBrand } from '../runtime/public-brand.ts'

const require = createRequire(import.meta.url)
const { buildLanding } = require('../site/build-landing.mjs') as { buildLanding(output: string): void }

test('the deployable homepage uses the Warlord product mark and is immediately usable', async () => {
  const output = mkdtempSync(join(tmpdir(), 'wolfpck-landing-'))
  try {
    buildLanding(output)
    const html = readFileSync(join(output, 'index.html'), 'utf8')
    const css = readFileSync(join(output, 'brand.css'), 'utf8')
    const mark = readFileSync(join(output, 'favicon.svg'), 'utf8')
    const animated = readFileSync(join(output, 'wolf.svg'), 'utf8')
    assert.match(html, /<h1>Wolfpack<\/h1>/)
    assert.match(html, /Your agent team, built around your work\./)
    assert.ok(mark.includes(warlordPath))
    assert.ok(mark.includes(publicBrand.mark))
    assert.match(mark, /fill-rule="evenodd"/)
    assert.match(html, /<svg[^>]+data-wolf>/)
    assert.match(html, /<script defer src="\/wolf-motion.js"/)
    // The animation uses the exact approved outline and transparent cutout paths.
    for (const path of warlordPaths) {
      assert.ok(animated.includes(path))
      assert.ok(html.includes(path))
    }
    assert.match(animated, /<mask id="wolf-cutouts"/);
    assert.match(animated, /@media \(prefers-reduced-motion: no-preference\)/)
    assert.match(animated, /@keyframes wolf-blink/)
    assert.match(animated, /@keyframes wolf-attention/)
    assert.doesNotMatch(mark, /animation|<style/)
    assert.doesNotMatch(animated, /<script/)
    assert.match(html, /class="member-access" href="https:\/\/pages\.wolfpck\.dev\/p\/[a-f0-9]{48}">Sign in<\/a>/)
    assert.doesNotMatch(html, /Download for Mac|Browse plugins|Source on GitHub/)
    assert.doesNotMatch(html, /role="(?:status|progressbar)"|aria-busy|Hold still\./)
    assert.equal(html.match(/<script\b/g)?.length, 2)
    assert.match(html, /<script defer src="https:\/\/static\.cloudflareinsights\.com\//)
    assert.match(css, /--canvas: #f8fcff/)
    for (const asset of ['download/index.html', 'plugins/index.html']) {
      const interior = readFileSync(join(output, asset), 'utf8')
      assert.match(interior, /href="\/brand.css"/)
      assert.match(interior, /src="\/favicon.svg\?v=warlord"/)
      assert.match(interior, /https:\/\/wolfpck.app\/og.png/)
    }
    for (const asset of ['install.sh', 'instrument-sans.woff2', 'wolf-motion.js']) assert.ok(readFileSync(join(output, asset)).length > 0, asset)
    for (const [asset, width, height] of [['og.png', 1200, 630], ['og.jpg', 1200, 630], ['apple-touch-icon.png', 180, 180]] as const) {
      const image = await loadImage(readFileSync(join(output, asset)))
      assert.deepEqual([image.width, image.height], [width, height])
    }
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})


test('homepage expressions vary without repeats and pause for reduced motion or a hidden page', () => {
  const script = readFileSync(new URL('../site/public/wolf-motion.js', import.meta.url), 'utf8')
  const wolf = { dataset: {} as { expression?: string }, classList: { add() {} } }
  const listeners = new Map<string, () => void>()
  const motion = { matches: false, addEventListener: (name: string, fn: () => void) => listeners.set(name, fn) }
  const document = { hidden: false, querySelector: () => wolf, addEventListener: (name: string, fn: () => void) => listeners.set(name, fn) }
  const window = { matchMedia: () => motion, addEventListener: (name: string, fn: () => void) => listeners.set(name, fn) }
  let seed = 491
  let timer: { fn: () => void; delay: number } | undefined
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  runInNewContext(script, {
    document, window, Math: { random, floor: Math.floor },
    setTimeout: (fn: () => void, delay: number) => { timer = { fn, delay }; return 1 },
    clearTimeout: () => { timer = undefined },
  })
  const names: string[] = [], gaps = new Set<number>()
  for (let i = 0; i < 80; i++) {
    assert.ok(timer)
    const next = timer
    timer = undefined
    next.fn()
    if (wolf.dataset.expression) {
      names.push(wolf.dataset.expression)
      gaps.add(next.delay)
    }
  }
  assert.deepEqual([...new Set(names)].sort(), ['alert', 'attention', 'blink', 'curious', 'double-blink', 'squint'])
  assert.ok(names.every((name, i) => i === 0 || name !== names[i-1]))
  assert.ok(gaps.size > 10)
  motion.matches = true
  listeners.get('change')!()
  assert.equal(timer, undefined)
  assert.equal(wolf.dataset.expression, undefined)
  motion.matches = false
  listeners.get('change')!()
  assert.ok(timer)
  document.hidden = true
  listeners.get('visibilitychange')!()
  assert.equal(timer, undefined)
  document.hidden = false
  listeners.get('visibilitychange')!()
  assert.ok(timer)
})
