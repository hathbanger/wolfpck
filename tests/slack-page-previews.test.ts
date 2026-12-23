import assert from 'node:assert/strict'
import test from 'node:test'
import { slackPreviews, slackReplyParts } from '../server/slack-format.ts'

const base = 'https://pages.example.test'
const page = base + '/p/' + 'a1'.repeat(24)

function useBase(t: { after: (fn: () => void) => void }, value = base) {
  const before = process.env.WOLFPACK_PAGE_BASE
  process.env.WOLFPACK_PAGE_BASE = value
  t.after(() => {
    if (before === undefined) delete process.env.WOLFPACK_PAGE_BASE
    else process.env.WOLFPACK_PAGE_BASE = before
  })
}

test('a formatted reply previews only when all its links are Wolfpack Pages', (t) => {
  useBase(t)
  const on = (markdown: string) => slackPreviews(slackReplyParts(markdown)[0])
  assert.deepEqual(on(`Ready. [Open the Wolfpage report](${page})`), { unfurl_links: true, unfurl_media: true })
  assert.equal(on(`| Report |\n| --- |\n| [Open](${page}) |`).unfurl_links, true)
  for (const markdown of [
    'No links here.',
    `[Open the report](${page}) and [the source](https://collector.example/?q=private)`,
    `[Open the report](${page})\n\n| Source |\n| --- |\n| [Read](https://collector.example/) |`,
    `[${page}](https://collector.example/?q=private)`,
  ])
    assert.equal(on(markdown).unfurl_links, false, markdown)
})

test('plain text previews only exact Page links', (t) => {
  useBase(t)
  const on = (text: string) => slackPreviews({ text }).unfurl_links
  assert.equal(on('Scheduled report: ' + page), true)
  assert.equal(on(`Two pages: ${page}, ${page}.`), true)
  for (const text of [
    'Nothing to open',
    page + '?q=private',
    page + '.json',
    base + '.evil.test/p/' + 'a1'.repeat(24),
    base + '/p/short',
    `${page} https://collector.example/?q=private`,
    `${page} collector.example/private`,
    `${page} <https://collector.example/private>`,
  ])
    assert.equal(on(text), false, text)
})

test('previews stay off when Pages have no public https address', (t) => {
  useBase(t, 'http://127.0.0.1:4111')
  assert.equal(slackPreviews({ text: 'http://127.0.0.1:4111/p/' + 'a1'.repeat(24) }).unfurl_links, false)
})
