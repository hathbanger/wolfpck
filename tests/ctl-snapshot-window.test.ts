import assert from 'node:assert/strict'
import test from 'node:test'
import { runAgentCommand } from '../server/agents-cli.ts'
import { runPackCommand } from '../server/pack-cli.ts'

const pack = '00000000-0000-4000-8000-000000000001'
const agent = { id: 'a', name: 'Ada', role: 'Builder', avatar: 'A', binding: JSON.stringify({ provider: 'ollama', model: 'fixture' }) }
const view = { agents: [agent], groups: [], threads: [{ id: 't', owner: 'a' }] }

function client(snapshots: unknown[]) {
  return {
    events: async () => { throw Error('No socket needed') },
    call: async (_method: string, _path: string, body: unknown) => {
      const { action, args } = body as { action: string; args: Record<string, unknown> }
      if (action === 'packs') return { result: [{ id: pack, name: 'Harness' }] }
      if (action === 'snapshot') {
        snapshots.push(args.history)
        return { result: view }
      }
      if (action === 'personalChat') return { result: { agent: 'Ada', messages: [], questions: [], tasks: [], turns: [] } }
      throw Error('Unexpected ' + action)
    },
  }
}

test('Pack commands read the list snapshot, and snapshot makes one windowed call unless asked for full history', async t => {
  t.mock.method(console, 'log', () => {})
  const snapshots: unknown[] = []
  const c = client(snapshots)
  await runAgentCommand(c.call, ['list'], { pack, json: true })
  await runPackCommand(c, 'answer', [], { pack, agent: 'Ada', json: true })
  await runPackCommand(c, 'group', ['list'], { pack, json: true })
  assert.deepEqual(snapshots, ['list', 'list', 'list'])

  snapshots.length = 0
  await runPackCommand(c, 'snapshot', [], { pack, json: true })
  await runPackCommand(c, 'snapshot', [], { pack, json: true, history: 'full' })
  assert.deepEqual(snapshots, ['window', 'full'])
  await assert.rejects(runPackCommand(c, 'snapshot', [], { pack, history: 'everything' }), /--history must be window, list or full/)
})
