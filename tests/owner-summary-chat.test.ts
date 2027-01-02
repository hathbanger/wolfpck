import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript-compiler'

// The renderer reads its desktop bridge as soon as it is imported.
Object.assign(globalThis, { window: { wolfpack: {}, isSecureContext: false } })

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

const record = 'Fixed refund rounding. ' + 'Every spot check is listed in this record. '.repeat(12)
const line = 'Fixed refund rounding; nothing merged yet.'

test('a transcript reply shows the complete record without a disclosure', async () => {
  const { textContent } = await import('../ui/app/textContent.tsx')
  const complete = record.repeat(40) + 'Final check passed.'
  assert.ok(complete.length > 16_000)
  const html = renderToStaticMarkup(
    textContent({
      shell: { pack: 'p', thread: 't', data: { groups: [] }, E() {}, member: () => undefined },
      compose: { addPreviewToDraft() {} },
      navigation: {},
      links: {},
      actions: {},
      talk: { events: [], messageFiles: new Map() },
      agentApps: {},
      relays: { recoverableMessage: () => undefined },
      e: { id: 'reply', task: 'task', author: 'alpha', body: { text: complete } },
      ch: {},
    } as any),
  )
  assert.ok(html.includes(complete))
  assert.equal(html.split('Final check passed.').length, 2)
  assert.doesNotMatch(html, /reply-disclosure|Work record/)
})

test('task card records and rows are inline, without repeating a fallback preview', async () => {
  const { LiveMessage } = await import('../ui/LiveMessage.tsx')
  const render = (source: string, summary: string, details?: string) =>
    renderToStaticMarkup(
      createElement(LiveMessage, {
        message: {
          id: 'card',
          source,
          body: {
            title: 'Refunds',
            status: 'succeeded',
            summary,
            details,
            rows: [{ label: 'Task', value: 'Completed' }],
          },
        },
        pack: 'p',
        act: async () => {},
        openChat() {},
        fail() {},
      } as any),
    )
  const summarized = render('task/one', line, record)
  assert.ok(summarized.includes(line) && summarized.includes(record.trim()))
  assert.match(summarized, /<dt>Task<\/dt><dd>Completed<\/dd>/)
  assert.doesNotMatch(summarized, /<details|reply-disclosure/)
  const preview = render('task/one', record.slice(0, 100), record)
  assert.equal(preview.match(/Fixed refund rounding\./g)?.length, 1)
  assert.ok(render('task/one', record).includes(record.trim()))
  assert.match(render('build-pool/one', line, record), /<summary>Details<\/summary>/)
})
