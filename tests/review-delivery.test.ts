import test from 'node:test'
import assert from 'node:assert/strict'
import { accountTurn } from '../runtime/codex-account.ts'

test('a stale review can use its final model call to deliver to the same target', async () => {
  const url = 'https://github.com/example/team/pull/42'
  for (const target of [url, url + '0']) {
    let steps = 0
    let writes = 0
    const output = await accountTurn(
      {
        packDir: 'fixture',
        owner: 'owner',
        thread: 'chat',
        model: 'fixture',
        prompt: 'Post our review.',
        system: '',
        signal: new AbortController().signal,
        deadline: Date.now() + 30_000,
        reserve() {},
        opened() {},
        remainingRequests: () => 2 - steps,
        toolkit: {
          tools: [],
          nonce: 'test',
          async call() {
            writes++
            return {
              id: 'test',
              outcome: writes === 1 ? 'stale' : 'ok',
              summary: 'receipt',
              provenance: [],
              artifacts: [],
              next: null,
              data: writes === 1 ? null : { comment: url + '#issuecomment-55' },
            }
          },
        },
      },
      async (config) => {
        assert.equal(config.answerOnly, false)
        steps++
        return {
          id: 'test',
          draft: undefined,
          text: JSON.stringify({
            reply: '',
            tool: 'github.issue_update',
            arguments: JSON.stringify({
              action: 'comment',
              target: steps === 1 ? url : target,
              body: 'Our updated review',
            }),
          }),
        }
      },
    )
    assert.equal(steps, 2)
    assert.equal(writes, target === url ? 2 : 1)
    assert.match(
      output.text,
      target === url ? /#issuecomment-55/ : /still pending/,
    )
  }
})

test('personal jobs can use more than 24 different tool continuations and stop identical loops', async () => {
  for (const stuck of [false, true]) {
    let turns = 0,
      reads = 0
    const output = await accountTurn(
      {
        packDir: 'fixture',
        owner: 'owner',
        thread: 'chat',
        model: 'fixture',
        prompt: 'Review the files.',
        system: '',
        signal: new AbortController().signal,
        deadline: Date.now() + 30_000,
        reserve() {},
        opened() {},
        remainingRequests: () => Infinity,
        toolkit: {
          tools: [],
          nonce: 'test',
          async call(_, args) {
            reads++
            return {
              id: 'test',
              outcome: 'ok',
              summary: 'Read file',
              provenance: [],
              artifacts: [],
              next: null,
              data: args as Record<string, unknown>,
            }
          },
        },
      },
      async (config) => {
        turns++
        const more = !config.answerOnly && (stuck || turns <= 30)
        return {
          id: 'test',
          draft: undefined,
          text: JSON.stringify(
            more
              ? {
                  reply: '',
                  tool: 'github.repository',
                  arguments: JSON.stringify({
                    path: stuck ? 'one' : 'file' + turns,
                  }),
                }
              : { reply: 'Finished review.', tool: '', arguments: '' },
          ),
        }
      },
    )
    assert.equal(reads, stuck ? 3 : 30)
    assert.equal(output.text, 'Finished review.')
  }
})

test('the structured fallback lists only direct tools and unwraps tools.call for stale delivery and teammate handoffs', async () => {
  const url = 'https://github.com/example/team/pull/42'
  const ids = ['github.issue_update', 'team.consult', ...Array.from({ length: 24 }, (_, i) => 'pages.extra' + i), 'tools.find', 'tools.call']
  const tool = (id: string) => ({ id, description: 'About ' + id, fields: {} })
  const run = async (calls: { tool: string; arguments: object }[]) => {
    let steps = 0
    const seen: [string, unknown][] = []
    const systems: string[] = []
    const output = await accountTurn(
      {
        packDir: 'fixture', owner: 'owner', thread: 'chat', model: 'fixture', prompt: 'Post our review.', system: '',
        signal: new AbortController().signal, deadline: Date.now() + 30_000, reserve() {}, opened() {},
        remainingRequests: () => calls.length - steps,
        toolkit: {
          tools: ids.map(tool),
          nonce: 'test',
          async call(id: string, args: unknown) {
            seen.push([id, args])
            const stale = id === 'github.issue_update' && seen.length === 1
            return { id: 'test', outcome: stale ? 'stale' : 'ok', summary: 'receipt', provenance: [], artifacts: [], next: null,
              data: id === 'team.consult' ? { mode: 'ask' } : stale ? null : { comment: url + '#issuecomment-55' } }
          },
        },
      },
      async (config) => {
        systems.push(config.system)
        const call = calls[steps++]
        return { id: 'test', draft: undefined, text: JSON.stringify({ reply: '', tool: call.tool, arguments: JSON.stringify(call.arguments) }) }
      },
    )
    return { output, seen, systems }
  }
  const wrapped = (tool: string, input: object) => ({ tool: 'tools.call', arguments: { tool, input } })
  const review = await run([
    wrapped('github.issue_update', { action: 'comment', target: url, body: 'Review' }),
    wrapped('pack_github_issue_update', { action: 'comment', target: url, body: 'Updated review' }),
  ])
  assert.deepEqual(review.seen.map(([id]) => id), ['github.issue_update', 'github.issue_update'])
  assert.match(review.output.text, /#issuecomment-55/)
  assert.doesNotMatch(review.systems[0], /pages\.extra/)
  assert.match(review.systems[0], /tools\.find/)

  const consult = await run([wrapped('team.consult', { member: 'Bob', topic: 'scope', focus: 'fact' }), { tool: 'github.issue_update', arguments: {} }])
  assert.deepEqual(consult.seen.map(([id]) => id), ['team.consult'])
  assert.equal(consult.output.text, '')

  const invalid = await run([
    { tool: 'tools.call', arguments: { tool: 'team.consult', input: {}, unknownField: true } },
    wrapped('team.consult', { member: 'Bob', topic: 'scope', focus: 'fact' }),
    { tool: 'github.issue_update', arguments: {} },
  ])
  assert.deepEqual(invalid.seen.map(([id]) => id), ['tools.call', 'team.consult'])
})
