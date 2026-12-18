import test from 'node:test'
import assert from 'node:assert/strict'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { linkMemoryReferences, quoteSnippet, replyPreview } from '../ui/reply-preview.ts'

const reasoning =
  'We checked the behavior against the recorded fixture and documented the assumptions for the release engineer. '.repeat(
    5,
  )
test('a review preview keeps original verdicts and the closing verification caveat', () => {
  const review = [
    'Keep the first change and revise the second.',
    '1. **Keep the receipt.** ' +
      reasoning +
      '\n2. **Revise the timeout.** ' +
      reasoning,
    reasoning + 'Production remains unverified.',
  ].join('\n\n')
  const excerpt = replyPreview(review)!
  assert.match(excerpt, /1\. \*\*Keep the receipt\.\*\*/)
  assert.match(excerpt, /2\. \*\*Revise the timeout\.\*\*/)
  assert.match(excerpt, /Production remains unverified\.$/)
  assert.doesNotMatch(excerpt, /recorded fixture/)
})
test('ordinary short updates and two conversational paragraphs stay in full', () => {
  assert.equal(replyPreview('The rollout finished.'), undefined)
  assert.equal(replyPreview(reasoning + '\n\n' + reasoning), undefined)
})
test('versioned memory links preserve ordinary code, existing links and code blocks', () => {
  const ref = 'memory/a0f12f12-1234-4312-bdef-abcdef123456@3'
  const tree = fromMarkdown(
    [
      'Read `' + ref + '`.',
      '[the prior handoff](https://example.com)',
      '```\n' + ref + '\n```',
    ].join('\n\n'),
  )
  linkMemoryReferences()(tree)
  const links = JSON.stringify(tree)
  assert.match(links, /#pack-memory\/a0f12f12-1234-4312-bdef-abcdef123456\/3/)
  assert.match(links, /https:\/\/example.com/)
  assert.match(links, /"type":"code","lang":null,"meta":null,"value":"memory\//)
})

test('chat quote snippets keep the message words without Markdown or newlines', () => {
  assert.equal(quoteSnippet('**Both builds** hit the guard.\n\n[See details](https://example.com) and `logs`.'),
    'Both builds hit the guard. See details and logs.')
  assert.equal(quoteSnippet('First  \nsecond'), 'First second')
  assert.equal(quoteSnippet('   '), 'Message')
})
