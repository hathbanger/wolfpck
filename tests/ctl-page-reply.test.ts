import assert from 'node:assert/strict'
import test from 'node:test'
import { runPackCommand } from '../server/pack-cli.ts'

// Stand-in server replies. tests/ctl-pack.test.ts covers the same commands against a real wolfpackd.
const pack = '00000000-0000-4000-8000-000000000001'
const page = 'a'.repeat(48)
const full = 'Outcome: Proof stopped.\n\nFermi is blocked on the count.'
const link = `Proof stopped. [Open the full result on your Wolfpack Page](#owner-page/${page}).`

test('chat --wait, snapshot and trace print a Page-backed reply in full', async (t) => {
  const printed: string[] = []
  t.mock.method(console, 'log', (line: string) => printed.push(line))
  t.mock.method(console, 'error', () => {})
  let readable = true
  let stored = link
  const call = async (_method: string, _path: string, body: unknown) => {
    const { action, args } = body as { action: string; args: { operation?: { action: string; after?: number } } }
    if (action === 'packs') return { result: [{ id: pack, name: 'Harness' }] }
    if (action === 'snapshot')
      return {
        result: {
          agents: [{ id: 'a', name: 'Ada', role: 'Counts.', avatar: 'A', binding: '{}' }],
          groups: [],
          threads: [{ id: 't', owner: 'a' }],
          tasks: [{ id: 'job', owner: 'a' }],
          events: [{ task: 'job', author: 'a', kind: 'text', body: { text: stored, ownerPage: page } }],
        },
      }
    if (action === 'personalChat') {
      if (args.operation?.action === 'send') return { result: 'job' }
      const sent = args.operation?.after !== undefined
      return {
        result: {
          agent: 'Ada',
          questions: [],
          turns: [],
          messages: sent ? [{ seq: 1, author: 'Ada', text: stored, ownerPage: page }] : [],
          tasks: sent ? [{ id: 'job', state: 'completed', result: 'e', resultText: stored }] : [],
        },
      }
    }
    if (action === 'taskTrace') return { result: { task: 'job', state: 'completed' } }
    if (action === 'ownerPageRead' && readable) return { result: { id: page, result: full } }
    throw Error('This owner Page is unavailable.')
  }
  const client = {
    call,
    events: async (): Promise<Response> => {
      throw Error('No socket needed')
    },
  }
  const run = async (name: string, argv: string[], flags: object = {}) => {
    printed.length = 0
    assert.equal(await runPackCommand(client, name, argv, { pack, json: true, ...flags }), 0)
    return JSON.parse(printed[0])
  }
  const chat = () => run('chat', [], { agent: 'Ada', text: 'Status, in plain text.', wait: true, timeout: '5' })

  const sent = await chat()
  assert.equal(sent.reply, full)
  assert.equal(sent.messages[0].text, full)
  assert.ok(sent.pages[0].command.endsWith(`run ownerPageRead --pack ${pack} --arg id=${page}`))
  assert.equal((await run('snapshot', [], { only: 'events' })).events[0].body.text, full)
  assert.equal((await run('trace', ['job'])).reply, full)

  // A public Page link carries no Page ID in its text, and the unverified warning is kept.
  stored =
    'Full public publication could not be verified. [Open the full result on your Wolfpack Page](#owner-page/' +
    page +
    ').'
  assert.equal((await chat()).reply, 'Full public publication could not be verified.\n\n' + full)
  stored = '[Open the full report on Wolfpack Pages](https://example.com/p/token).'
  assert.equal((await chat()).reply, full)

  // An ordinary reply that carries a Page ID is left alone.
  stored = 'Short answer.'
  assert.equal((await run('trace', ['job'])).reply, 'Short answer.')

  // A Page that cannot be read keeps its link and offers no command.
  stored = link
  readable = false
  const refused = await run('trace', ['job'])
  assert.equal(refused.reply, link)
  assert.equal(refused.pageCommand, undefined)
})
