import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import ts from 'typescript-compiler'
import * as wolfShape from '../ui/wolf-shape.ts'

const require = createRequire(import.meta.url)
const { createElement } = require('react') as typeof import('react')
const { renderToStaticMarkup } = require('react-dom/server') as typeof import('react-dom/server')

function load() {
  const source = readFileSync(new URL('../ui/DenGate.tsx', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const module = { exports: {} as { DenGate: typeof import('../ui/DenGate.tsx').DenGate } }
  const local = (id: string) => (id === './wolf-shape' ? wolfShape : require(id))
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
  const html = renderToStaticMarkup(createElement(DenGate, { name: 'Studio', status: 'Pack data didn’t load.', failed: true }))
  assert.match(html, /data-state="failed"/)
  assert.match(html, /<h2>Couldn’t open Studio<\/h2>/)
})

test('the crest reuses the wolf contour as one closed path', () => {
  const d = wolfShape.wolfOutline()
  assert.match(d, /^M32 12\.8C/)
  assert.match(d, /Z$/)
  assert.equal(d.match(/C/g)?.length, wolfShape.wolfRightSide.length * 2)
})

test('the orbit only animates when motion is allowed', () => {
  const css = readFileSync(new URL('../ui/den-gate.css', import.meta.url), 'utf8')
  const orbit = css.indexOf('animation: den-orbit')
  assert.ok(orbit > css.indexOf('@media (prefers-reduced-motion: no-preference)'))
  assert.equal(css.match(/animation: den-orbit/g)?.length, 1)
})


test('planned maintenance names the intended view without reporting a failed load', () => {
  const DenGate = load()
  const html = renderToStaticMarkup(createElement(DenGate, {
    name: 'Chief', status: 'This view will open automatically.', maintenance: true, failed: true,
  }))
  assert.match(html, /data-state="maintenance"/)
  assert.match(html, /<h2>Waiting to open Chief<\/h2>/)
  assert.match(html, /<p role="status">This view will open automatically\.<\/p>/)
  assert.doesNotMatch(html, /Couldn’t open/)
})
