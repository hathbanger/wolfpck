import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import ts from 'typescript-compiler'

const id = 'a'.repeat(48)
let reply: () => unknown = () => undefined
const calls: unknown[] = []
// The renderer reads its desktop bridge as soon as it is imported.
Object.assign(globalThis, {
  window: {
    isSecureContext: false,
    wolfpack: { command: async (action: string, args: unknown) => (calls.push([action, args]), reply()) },
  },
})

// Load renderer sources the way the bundler does: extensionless imports, TSX and asset imports.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && !context.parentURL?.includes('/node_modules/'))
      for (const extension of ['', '.ts', '.tsx']) {
        const url = new URL(specifier + extension, context.parentURL)
        if (/\.[a-z]+$/.test(url.pathname) && existsSync(url)) return next(url.href, context)
      }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (/\.(css|svg|png|jpe?g|webp|gif)$/.test(url))
      return { format: 'module', source: "export default ''", shortCircuit: true }
    if (!/\.tsx?$/.test(url) || url.includes('/node_modules/')) return next(url, context)
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      fileName: new URL(url).pathname,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    })
    return { format: 'module', source: outputText, shortCircuit: true }
  },
})

const { readOwnerPage, revealOwnerPage } = await import('../ui/ChatReply.tsx')

test('an owner Page link reads exactly the Page it names', async () => {
  reply = () => ({ id, result: 'Saved result' })
  assert.deepEqual(await readOwnerPage('pack', id), { id, result: 'Saved result' })
  assert.deepEqual(calls, [['ownerPageRead', { pack: 'pack', id }]])
})

test('a missing, refused or mismatched owner Page is unavailable', async () => {
  for (const answer of [
    () => {
      throw Error('This owner Page is unavailable.')
    },
    () => undefined,
    () => ({ id: 'b'.repeat(48), result: 'Another Page' }),
    () => ({ id }),
  ]) {
    reply = answer
    assert.equal(await readOwnerPage('pack', id), undefined)
  }
})

test('the opened Page is scrolled into view and focused', () => {
  const seen: unknown[] = []
  revealOwnerPage({
    scrollIntoView: (options: unknown) => seen.push(['scroll', options]),
    focus: (options: unknown) => seen.push(['focus', options]),
  } as unknown as HTMLElement)
  revealOwnerPage(null)
  assert.deepEqual(seen, [
    ['scroll', { block: 'nearest' }],
    ['focus', { preventScroll: true }],
  ])
})
