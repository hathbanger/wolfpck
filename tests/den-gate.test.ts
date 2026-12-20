import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import ts from 'typescript-compiler'
import { productMarkPath } from '../runtime/product-mark.ts'
import * as denCrest from '../ui/DenCrest.ts'

const require = createRequire(import.meta.url)
const { createElement } = require('react') as typeof import('react')
const { renderToStaticMarkup } = require('react-dom/server') as typeof import('react-dom/server')

function load() {
  const source = readFileSync(new URL('../ui/DenGate.tsx', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const module = { exports: {} as { DenGate: typeof import('../ui/DenGate.tsx').DenGate } }
  const local = (id: string) => (id === './DenCrest.ts' ? denCrest : require(id))
  new Function('require', 'module', 'exports', outputText)(local, module, module.exports)
  return module.exports.DenGate
}

test('the opening view names the Pack and states only what the client knows', () => {
  const DenGate = load()
  const html = renderToStaticMarkup(createElement(DenGate, { name: 'Studio', status: 'Loading Pack data…' }))
  assert.match(html, /<h2>Opening Studio<\/h2>/)
  assert.match(html, /<p role="status">Loading Pack data…<\/p>/)
  assert.match(html, /<svg[^>]*aria-hidden="true"/)
  assert.match(html, /data-state="opening"/)
  assert.match(html, /<circle class="den-orbit"/)
  assert.doesNotMatch(html, /den-paw/)
  assert.doesNotMatch(html, /<progress|role="progressbar"|aria-valuenow|%/)
})

test('a failed open stops the waiting treatment', () => {
  const DenGate = load()
  const html = renderToStaticMarkup(createElement(DenGate, {
    name: 'Studio', status: 'The server didn’t respond. Check your connection, then try again.', failed: true,
  }, createElement('button', null, 'Try again')))
  assert.match(html, /data-state="failed"/)
  assert.match(html, /<h2>Couldn’t open Studio<\/h2>/)
  assert.match(html, /Check your connection/)
  assert.match(html, /<button>Try again<\/button>/)
  assert.doesNotMatch(html, /den-orbit|Wolfpack is getting an update/)
})

test('the crest uses the approved product mark with transparent cutouts', () => {
  const html = renderToStaticMarkup(createElement(denCrest.DenCrest))
  assert.ok(html.includes(productMarkPath))
  assert.match(html, /fill-rule="evenodd"/)
  assert.doesNotMatch(html, /den-eye/)
})

test('only ordinary opening animates, and only when motion is allowed', () => {
  const css = readFileSync(new URL('../ui/den-gate.css', import.meta.url), 'utf8')
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.den-gate\[data-state='opening'\]\s*\{\s*animation: den-gate-in[^}]+\}\s*\.den-gate\[data-state='opening'\] \.den-orbit\s*\{\s*animation: den-orbit/)
  assert.match(css, /\.den-landing \.den-orbit\s*\{\s*animation: den-orbit/)
  assert.equal(css.match(/animation:/g)?.length, 3)
})

test('confirmed maintenance shows a static crest and automatic recovery copy for Pack and Chief', () => {
  const DenGate = load()
  for (const name of ['Studio', 'Chief chat']) {
    const html = renderToStaticMarkup(createElement(DenGate, {
      name, status: 'Load failed', maintenance: true, failed: true,
    }, createElement('button', null, 'Try again')))
    assert.match(html, /data-state="maintenance"/)
    assert.match(html, /<svg class="den-crest"[^>]*aria-hidden="true"/)
    assert.match(html, /<h2>Wolfpack is getting an update<\/h2>/)
    assert.ok(html.includes(`<p role="status">We’ll open ${name} automatically when the server is ready.</p>`))
    assert.doesNotMatch(html, /den-orbit|Couldn’t open|Load failed|Try again|<progress|role="progressbar"|aria-valuenow|%/)
  }
})
