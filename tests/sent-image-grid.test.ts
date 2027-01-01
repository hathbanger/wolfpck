import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import './fixtures/renderer.ts'

const image = (n: number) => ({ name: `shot-${n}.png`, type: 'image/png', size: 10, hash: `image-${n}` })
const note = { name: 'notes.txt', type: 'text/plain', size: 10, hash: 'note' }
const upload = (files: object[]) => ({ id: 'upload', thread: 't', task: 'task', body: { files } })
const count = (html: string, part: string) => html.split(part).length - 1

test('a question card draws its links and code, and keeps every other word', async () => {
  const { OwnerHandoff } = await import('../ui/OwnerHandoff.tsx')
  const { SettledQuestion } = await import('../ui/SettledQuestion.tsx')
  const question =
    'Should I update [#42](https://github.com/acme/site/pull/42) to `left-pad` 2 before merging into <branch>?'
  const title =
    /<h3>Should I update <a href="https:\/\/github\.com\/acme\/site\/pull\/42"[^>]*>#42<\/a> to <code>left-pad<\/code> 2 before merging into &lt;branch&gt;\?<\/h3>/
  const shared = { name: 'Rook', question, choices: [], busy: false, submit: async () => {} }
  assert.match(
    renderToStaticMarkup(createElement(OwnerHandoff, { ...shared, state: 'pending', stop: async () => {} })),
    title,
  )
  const screen = { decision: 'agent_can_settle' as const, quote: '', reason: 'Routine.' }
  assert.match(renderToStaticMarkup(createElement(SettledQuestion, { ...shared, screen })), title)
  const unsafe = { ...shared, question: 'Open [this](javascript:alert(1))?', state: 'pending', stop: async () => {} }
  assert.match(renderToStaticMarkup(createElement(OwnerHandoff, unsafe)), /<h3>Open this\?<\/h3>/)
})

test('an approval card that stays open says why above its buttons', async () => {
  const { OwnerHandoff } = await import('../ui/OwnerHandoff.tsx')
  const html = renderToStaticMarkup(
    createElement(OwnerHandoff, {
      name: 'Grid',
      question: 'Start it?',
      choices: ['Start this run once', 'Do not start it'],
      labels: ['Start it', 'Don’t start'],
      state: 'pending',
      busy: false,
      notice: 'I could not tell whether “hm” is a yes to this.',
      submit: async () => {},
      stop: async () => {},
    }),
  )
  assert.ok(
    html.indexOf('I could not tell') > 0 && html.indexOf('I could not tell') < html.indexOf('Start it</button>'),
  )
})

test('two or more sent images share one grid; other files stay outside it', async () => {
  const { ChatAttachments } = await import('../ui/FileUploads.tsx')
  const render = (files: object[]) =>
    renderToStaticMarkup(createElement(ChatAttachments, { event: upload(files), pack: 'p', addText() {} }))
  for (const n of [2, 3, 5]) {
    const html = render([note, ...Array.from({ length: n }, (_, i) => image(i))])
    assert.equal(count(html, 'class="sent-images"'), 1)
    assert.ok(html.includes(`data-remainder="${n % 3}"`))
    const grid = html.slice(html.indexOf('class="sent-images"'), html.indexOf('</div>'))
    assert.equal(count(grid, '<button'), n)
    assert.ok(!grid.includes('notes.txt'))
    assert.equal(count(html, '<button'), n + 1)
  }
  for (const files of [[image(0)], [note], [note, note]]) assert.ok(!render(files).includes('sent-images'))
})

test('a captioned message puts images under its text and leaves other files where they were', async () => {
  const { textContent } = await import('../ui/app/textContent.tsx')
  const render = (files?: object[]) =>
    renderToStaticMarkup(
      textContent({
        shell: { pack: 'p', thread: 't', data: { groups: [] }, E() {}, member: () => undefined },
        compose: { addPreviewToDraft() {} },
        navigation: {},
        links: {},
        actions: {},
        talk: { events: [], messageFiles: new Map(files ? [['m', upload(files)]] : []) },
        agentApps: {},
        relays: { recoverableMessage: () => undefined },
        e: { id: 'm', author: 'owner', body: { text: 'Look at these' } },
        ch: {},
      } as any),
    )
  const pictures = render([image(0), image(1)])
  assert.ok(pictures.indexOf('Look at these') < pictures.indexOf('class="attachments"'))
  assert.equal(count(pictures, 'class="attachments"'), 1)
  const documents = render([note])
  assert.ok(documents.indexOf('class="attachments"') < documents.indexOf('Look at these'))
  assert.ok(!render().includes('attachments'))
})
