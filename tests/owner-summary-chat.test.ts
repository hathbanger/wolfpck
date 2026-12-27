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

test('a finished Alpha reply shows its summary with the untouched record behind Work record', async () => {
  const { textContent } = await import('../ui/app/textContent.tsx')
  const render = (task: object) =>
    renderToStaticMarkup(
      textContent({
        shell: { pack: 'p', thread: 't', data: { groups: [] }, E() {}, member: () => undefined },
        compose: { addPreviewToDraft() {} },
        navigation: {},
        links: {},
        actions: {},
        talk: { events: [], messageFiles: new Map() },
        agentApps: {},
        relays: { recoverableMessage: () => undefined },
        e: { id: 'reply', task: 'task', author: 'alpha', body: { text: record, defaultView: 'full' } },
        liveTask: task,
        ch: {},
      } as any),
    )
  const summarized = render({ id: 'task', result: 'reply', ownerSummary: line })
  assert.ok(summarized.includes(line))
  assert.ok(!summarized.includes('Every spot check'))
  assert.match(summarized, /<button[^>]*aria-expanded="false"[^>]*>Work record<\/button>/)
  for (const task of [
    { id: 'task', result: 'reply', ownerSummary: null },
    { id: 'task', result: 'newer-reply', ownerSummary: line },
  ]) {
    const html = render(task)
    assert.ok(html.includes('Every spot check'))
    assert.ok(!html.includes('Work record') && !html.includes(line))
  }
})

test('opening the work record shows the whole reply', async () => {
  const { ChatReply } = await import('../ui/ChatReply.tsx')
  const html = renderToStaticMarkup(
    createElement(ChatReply, {
      text: record,
      summary: line,
      before: null,
      agentReply: true,
      initiallyExpanded: true,
      pack: 'p',
      sharedOnly: false,
      onError() {},
    }),
  )
  assert.ok(html.includes(record.trim()))
  assert.match(html, /aria-expanded="true"[^>]*>Hide work record<\/button>/)
})

test('a task card names its disclosure Work record only when it shows a summary', async () => {
  const { LiveMessage } = await import('../ui/LiveMessage.tsx')
  const render = (source: string, summary: string) =>
    renderToStaticMarkup(
      createElement(LiveMessage, {
        message: {
          id: 'card',
          source,
          body: { title: 'Refunds', status: 'succeeded', summary, details: record, rows: [] },
        },
        pack: 'p',
        act: async () => {},
        openChat() {},
        fail() {},
      } as any),
    )
  assert.match(render('task/one', line), /<summary>Work record<\/summary>/)
  assert.match(render('task/one', record.slice(0, 4000)), /<summary>Details<\/summary>/)
  assert.match(render('build-pool/one', line), /<summary>Details<\/summary>/)
})
