import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript-compiler'

// The renderer reads its desktop bridge as soon as it is imported.
const writes: { action: string; args: unknown }[] = []
let result: unknown = true
Object.assign(globalThis, {
  window: {
    wolfpack: {
      async command(action: string, args: unknown) {
        writes.push({ action, args })
        if (result instanceof Error) throw result
        return result
      },
    },
    isSecureContext: false,
  },
})

test('desktop copies the exact text through the native bridge after async preparation', async () => {
  const { copyText } = await import('../ui/clipboard.ts')
  const text = await Promise.resolve('first line\n  second line — ✓\n')
  await copyText(text)
  assert.deepEqual(writes, [{ action: 'copyText', args: { text } }])
})

test('desktop copy rejects both a missing acknowledgement and a native failure', async () => {
  const { copyText } = await import('../ui/clipboard.ts')
  try {
    result = false
    await assert.rejects(copyText('sample'), /Couldn’t copy/)
    result = Error('Sample clipboard failure')
    await assert.rejects(copyText('sample'), /Sample clipboard failure/)
  } finally {
    result = true
  }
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

const text =
  'Connect with these:\n\n```\nurl: https://example.test/room\nkey: <your key>\n```\n\nUse `inline` code too.'
const buttons = (html: string) => html.split('class="code-copy"').length - 1

test('chat and Watering Hole messages offer Copy on code blocks only', async () => {
  const { ChatReply } = await import('../ui/ChatReply.tsx')
  const { Prose } = await import('../ui/WateringHole.tsx')
  const chat = (body: string, agentReply: boolean) =>
    renderToStaticMarkup(
      createElement(ChatReply, {
        text: body,
        before: null,
        agentReply,
        initiallyExpanded: true,
        pack: 'p',
        sharedOnly: false,
        onError() {},
      }),
    )
  for (const html of [chat(text, true), chat(text, false), renderToStaticMarkup(createElement(Prose, { text }))])
    assert.equal(buttons(html), 1)
  assert.equal(buttons(chat('Only `inline` code here.', true)), 0)
})
