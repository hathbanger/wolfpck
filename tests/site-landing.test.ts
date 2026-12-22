import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { loadImage } from '@napi-rs/canvas'
import { productMarkPath, productMarkPaths } from '../runtime/product-mark.ts'
import { publicBrand } from '../runtime/public-brand.ts'

const require = createRequire(import.meta.url)
const { buildLanding } = require('../site/build-landing.mjs') as { buildLanding(output: string): void }

test('the deployable homepage uses the Predator product mark and is immediately usable', async () => {
  const output = mkdtempSync(join(tmpdir(), 'wolfpck-landing-'))
  try {
    buildLanding(output)
    const html = readFileSync(join(output, 'index.html'), 'utf8')
    const css = readFileSync(join(output, 'brand.css'), 'utf8')
    const mark = readFileSync(join(output, 'favicon.svg'), 'utf8')
    const animated = readFileSync(join(output, 'wolf.svg'), 'utf8')
    assert.match(html, /<h1>Wolfpack<\/h1>/)
    assert.match(html, /Your agent team, built around your work\./)
    assert.ok(mark.includes(productMarkPath))
    assert.ok(mark.includes(publicBrand.mark))
    assert.match(mark, /fill-rule="evenodd"/)
    assert.match(html, /<svg[^>]+data-wolf>/)
    assert.match(html, /<script defer src="\/wolf-motion.js"/)
    // The animation uses the exact approved outline and transparent cutout paths.
    for (const path of productMarkPaths) {
      assert.ok(animated.includes(path))
      assert.ok(html.includes(path))
    }
    assert.match(animated, /<mask id="wolf-cutouts"/);
    assert.match(animated, /@media \(prefers-reduced-motion: no-preference\)/)
    assert.match(animated, /@keyframes wolf-blink/)
    assert.match(animated, /@keyframes wolf-listen/)
    const ears = [...animated.matchAll(/<animate data-ear-motion="([^"]+)"[^>]+values="([^"]+)"\/>/g)]
    assert.equal(ears.length, 8)
    for (const [, name, values] of ears) {
      const frames = values.split(';')
      assert.equal(frames[0], productMarkPaths[0], name)
      assert.equal(frames.at(-1), productMarkPaths[0], name)
      assert.ok(frames.some(frame => frame !== productMarkPaths[0]), name)
      const commands = (path: string) => path.match(/[MLQZ]/g)
      for (const frame of frames) assert.deepEqual(commands(frame), commands(productMarkPaths[0]), name)
    }
    assert.doesNotMatch(mark, /animation|<style/)
    assert.doesNotMatch(animated, /<script/)
    assert.match(html, /class="member-access" href="https:\/\/pages\.wolfpck\.dev\/p\/[a-f0-9]{48}">Sign in<\/a>/)
    assert.match(html, /href="https:\/\/docs\.wolfpck\.app\/">Docs<\/a>/)
    assert.doesNotMatch(html, /Download for Mac|Browse plugins|Source on GitHub/)
    assert.doesNotMatch(html, /role="(?:status|progressbar)"|aria-busy|Hold still\./)
    assert.equal(html.match(/<script\b/g)?.length, 3)
    assert.match(html, /<script defer src="https:\/\/static\.cloudflareinsights\.com\//)
    assert.match(css, /--canvas: #f8fcff/)
    for (const asset of ['download/index.html', 'plugins/index.html']) {
      const interior = readFileSync(join(output, asset), 'utf8')
      assert.match(interior, /href="\/brand.css"/)
      assert.match(interior, /src="\/favicon.svg\?v=predator"/)
      assert.match(interior, /https:\/\/wolfpck.app\/og.png/)
    }
    for (const template of [html, ...['download/index.html', 'plugins/index.html'].map(asset => readFileSync(join(output, asset), 'utf8'))]) {
      assert.match(template, /<script src="\/theme\.js"><\/script>[\s\S]*<link rel="stylesheet" href="\/brand\.css"/)
      assert.match(template, /<label class="theme-picker" hidden>\s*Theme\s*<select data-theme-picker>\s*<option value="system">System<\/option>\s*<option value="light">Light<\/option>\s*<option value="dark">Dark<\/option>/)
    }
    for (const asset of ['install.sh', 'instrument-sans.woff2', 'wolf-motion.js', 'theme.js']) assert.ok(readFileSync(join(output, asset)).length > 0, asset)
    for (const [asset, width, height] of [['og.png', 1200, 630], ['og.jpg', 1200, 630], ['apple-touch-icon.png', 180, 180]] as const) {
      const image = await loadImage(readFileSync(join(output, asset)))
      assert.deepEqual([image.width, image.height], [width, height])
    }
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})


test('public theme palettes keep text, focus and control boundaries readable', () => {
  const css = readFileSync(new URL('../site/public/brand.css', import.meta.url), 'utf8')
  const luminance = (token: string) => {
    const hex = css.match(new RegExp(`--${token}: #([0-9a-f]{6}|[0-9a-f]{3});`))?.[1]
    assert.ok(hex, token)
    const channels = hex.length === 3 ? [...hex].map(digit => digit.repeat(2)) : hex.match(/../g)!
    return channels.reduce((sum, channel, index) => {
      const level = Number.parseInt(channel, 16) / 255
      return sum + (level <= 0.04045 ? level / 12.92 : ((level + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][index]!
    }, 0)
  }
  for (const prefix of ['', 'dark-']) {
    for (const [foreground, background, minimum] of [
      ['ink', 'canvas', 4.5], ['quiet', 'canvas', 4.5], ['quiet', 'paper', 4.5], ['ink', 'wash', 4.5],
      ['warning-ink', 'warning-surface', 4.5], ['focus', 'canvas', 3], ['control-line', 'paper', 3],
    ] as const) {
      const a = luminance(prefix + foreground), b = luminance(prefix + background)
      assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= minimum, `${prefix}${foreground} against ${background}`)
    }
  }
})

test('public theme applies stored choices before rendering and preserves System as the default', () => {
  const script = readFileSync(new URL('../site/public/theme.js', import.meta.url), 'utf8')
  const key = 'wolfpack.web.theme'
  let saved: string | null = null
  function open(denyStorage = false) {
    const dataset: { theme?: string } = {}
    const chromeColors = [{ content: '#f8fcff' }, { content: '#101824' }]
    const label = { hidden: true }
    const callbacks = new Map<string, (event?: unknown) => void>()
    const listen = (name: string, callback: (event?: unknown) => void) => callbacks.set(name, callback)
    const picker = { value: '', addEventListener: listen, closest: () => label }
    const storage = {
      getItem: () => saved,
      setItem: (name: string, value: string) => { assert.equal(name, key); saved = value },
      removeItem: (name: string) => { assert.equal(name, key); saved = null },
    }
    const context = {
      document: { documentElement: { dataset }, querySelectorAll: () => chromeColors, querySelector: () => picker, addEventListener: listen },
      window: { addEventListener: listen },
      get localStorage() { if (denyStorage) throw new Error('Storage disabled'); return storage },
    }
    runInNewContext(script, context)
    return {
      dataset, label, picker, chromeColors,
      mount: () => callbacks.get('DOMContentLoaded')?.(),
      select: (value: string) => { picker.value = value; callbacks.get('change')?.() },
      sync: (newValue: string | null) => callbacks.get('storage')?.({ key, newValue, storageArea: storage }),
    }
  }
  const first = open()
  assert.equal(first.dataset.theme, undefined)
  assert.equal(first.label.hidden, true)
  first.mount()
  assert.equal(first.label.hidden, false)
  assert.equal(first.picker.value, 'system')
  first.select('dark')
  assert.equal(saved, 'dark')
  assert.deepEqual(first.chromeColors.map(meta => meta.content), ['#101824', '#101824'])
  const next = open()
  assert.equal(next.dataset.theme, 'dark')
  next.mount()
  assert.equal(next.picker.value, 'dark')
  first.select('light')
  next.sync('light')
  assert.equal(next.picker.value, 'light')
  assert.equal(next.dataset.theme, 'light')
  next.select('system')
  assert.equal(saved, null)
  assert.equal(next.dataset.theme, undefined)
  assert.deepEqual(next.chromeColors.map(meta => meta.content), ['#f8fcff', '#101824'])
  saved = 'unexpected'
  assert.equal(open().dataset.theme, undefined)
  const denied = open(true)
  denied.mount()
  denied.select('dark')
  assert.equal(denied.dataset.theme, 'dark')
  assert.equal(open(true).dataset.theme, undefined)
})

test('homepage expressions vary without repeats and pause for reduced motion or a hidden page', () => {
  const script = readFileSync(new URL('../site/public/wolf-motion.js', import.meta.url), 'utf8')
  const earEvents: string[] = []
  const wolf = { dataset: {} as { expression?: string; side?: string }, classList: { add() {} }, querySelector(selector: string) {
    return /ear-twitch|attention|curious|alert/.test(selector) ? { beginElement() { earEvents.push('start') }, endElement() { earEvents.push('stop') } } : null
  } }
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
  const names: string[] = [], gaps = new Set<number>(), sides = new Set<string>()
  for (let i = 0; i < 240; i++) {
    assert.ok(timer)
    const next = timer
    timer = undefined
    next.fn()
    if (wolf.dataset.expression) {
      names.push(wolf.dataset.expression)
      sides.add(wolf.dataset.side!)
      gaps.add(next.delay)
    }
  }
  assert.deepEqual([...new Set(names)].sort(), ['alert', 'attention', 'blink', 'curious', 'double-blink', 'ear-twitch', 'squint'])
  assert.ok(names.every((name, i) => i === 0 || name !== names[i-1]))
  assert.ok(gaps.size > 10)
  assert.deepEqual([...sides].sort(), ['left', 'right'])
  assert.ok(earEvents.includes('start'))
  assert.ok(earEvents.includes('stop'))
  assert.ok(earEvents.every((action, index) => action === (index % 2 === 0 ? 'start' : 'stop')))
  motion.matches = true
  listeners.get('change')!()
  assert.equal(timer, undefined)
  assert.equal(wolf.dataset.expression, undefined)
  assert.equal(wolf.dataset.side, undefined)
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
