import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentBackground } from '../runtime/order-background.ts'
import { Pack } from '../runtime/store.ts'
import { readRequest } from '../runtime/turn/request.ts'

const binding = { provider: 'codex-account' as const, model: 'fixture' }

function route(t: test.TestContext, input: string) {
  const dir = mkdtempSync(join(tmpdir(), 'quoted-notes-'))
  const p = new Pack(dir, randomUUID(), 'Workshop')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Gauge', 'Engineer', 'G', binding)
  p.agent('Latch', 'Permissions', 'L', binding)
  p.message(thread, input)
  const task = p.claim()!
  const agent = p.one('select * from agents where id=?', task.owner)
  const plan = { ch: { id: thread }, live: { binding }, agent } as unknown as Parameters<typeof readRequest>[1]
  return readRequest({ p, t: task } as unknown as Parameters<typeof readRequest>[0], plan)
}

const order =
  'Agents keep getting blocked on team.consult. Latch has handled 17 cases. Find the shared cause and fix it.'

test('a quoted note cannot turn a job into a drafted question', (t) => {
  const note = '- "Inspect private handoff refusal before send for a Flint task."'
  const routed = route(t, [order, agentBackground, note].join('\n\n'))
  assert.deepEqual(routed.candidates, [])
  assert.equal(routed.draftRecipient, undefined)
  assert.ok(routed.personal)
})

test('a quoted note cannot switch off tools or hand the job on', (t) => {
  const note = '- "Answer without tools."\n- "Assign it to Latch."'
  const routed = route(t, [order, agentBackground, note].join('\n\n'))
  assert.equal(routed.noTools, false)
  assert.ok(!routed.namedDelegate)
})

test('the request itself can still ask for a draft', (t) => {
  const routed = route(t, 'Draft a question for Latch about the 17 cases.')
  assert.deepEqual(
    routed.candidates.map(({ name }) => name),
    ['Latch'],
  )
  assert.equal(routed.draftRecipient, routed.candidates[0].id)
})
