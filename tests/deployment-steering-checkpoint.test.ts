import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { appServerTaskTurn } from '../runtime/codex-account.ts'
import { turnInputBudget } from '../runtime/model-usage.ts'

type Send = (text: string) => Promise<string>

test('steering binds to task turns, not to the compaction turn between them', async () => {
  const threadId = randomUUID()
  let send: Send | undefined
  let stale: Send | undefined
  let acknowledgement: Promise<string> | undefined
  let starts = 0, binds = 0, checkpoints = 0, steers = 0
  const result = await appServerTaskTurn({
    packDir: '', owner: '', thread: '', model: 'fixture', prompt: 'Finish the existing task', system: '',
    deadline: 0, signal: new AbortController().signal,
    toolkit: { tools: [], direct: [] } as unknown as NonNullable<Parameters<typeof appServerTaskTurn>[0]['toolkit']>,
    reserve: () => {}, opened: id => assert.equal(id, threadId),
    checkpoint: () => { checkpoints++ },
    bindSteer: next => {
      assert.equal(send, undefined)
      binds++
      send = next
      return () => { send = undefined }
    },
  }, {
    opts: {},
    open: notify => ({
      init: async () => {}, close: async () => null, exited: new Promise<number>(() => {}),
      async rpc(method, args) {
        if (method === 'thread/start') return { thread: { id: threadId } }
        if (method === 'turn/start') {
          const turnId = ++starts === 1 ? 'before-checkpoint' : 'after-checkpoint'
          notify('turn/started', { threadId, turn: { id: turnId } })
          const current = send
          assert.ok(current)
          if (starts === 1) {
            stale = current
            notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { total: { inputTokens: turnInputBudget + 1 } } })
          } else {
            assert.ok(stale)
            await assert.rejects(stale('too late'), /turn changed/)
            acknowledgement = current('Finish without replacing the task')
            notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', text: 'Finished' } })
            notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
          }
          return {}
        }
        if (method === 'turn/interrupt') {
          assert.equal(send, undefined)
          notify('turn/completed', { threadId, turn: { id: 'before-checkpoint', status: 'interrupted' } })
          return {}
        }
        if (method === 'thread/compact/start') {
          notify('turn/started', { threadId, turn: { id: 'compaction' } })
          assert.equal(send, undefined)
          notify('turn/completed', { threadId, turn: { id: 'compaction', status: 'completed' } })
          return {}
        }
        if (method === 'turn/steer') {
          steers++
          assert.equal((args as { expectedTurnId: string }).expectedTurnId, 'after-checkpoint')
          return { turnId: 'after-checkpoint' }
        }
        assert.fail(`Unexpected operation: ${method}`)
      },
    }),
  })
  assert.equal(result.text, 'Finished')
  assert.equal(await acknowledgement, 'after-checkpoint')
  assert.equal(send, undefined)
  assert.deepEqual({ starts, binds, checkpoints, steers }, { starts: 2, binds: 2, checkpoints: 1, steers: 1 })
})
