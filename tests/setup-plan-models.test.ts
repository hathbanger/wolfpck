import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { newPackModels } from '../runtime/model-usage.ts'
import { setRecoveryPolicy } from '../runtime/subscription-recovery.ts'
import type { Pack } from '../runtime/store.ts'
import { workshopAlpha } from '../runtime/workshop/alpha.ts'
import { setupRoomCommand, setupRoomView, settleSetupRoom } from '../runtime/workshop/setup-room.ts'
import { createWorkshop } from '../runtime/workshop/workspace.ts'

const plan = {
  product: 'Tidepool',
  brief: 'Build the tide table page. Every feature needs a passing test before it is done.',
  crew: [
    { name: 'Rowan', role: 'Owns the page and its tests', firstTask: 'Build the tide table' },
    { name: 'Hazel', role: 'Reviews and checks the release', firstTask: 'Write the acceptance tests' },
  ],
}

test('the plan lists the crew’s models, and a changed model needs a fresh approval', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'setup-plan-models-')))
  const before = process.env.WOLFPACK_OWNER_PROJECTS
  process.env.WOLFPACK_OWNER_PROJECTS = join(dir, 'projects')
  mkdirSync(join(dir, 'app', 'packs'), { recursive: true })
  const packs = new Set<Pack>()
  const w = createWorkshop(join(dir, 'app', 'packs'), packs)
  t.after(() => {
    for (const p of packs) if (p.db.isOpen) p.db.close()
    if (before === undefined) delete process.env.WOLFPACK_OWNER_PROJECTS
    else process.env.WOLFPACK_OWNER_PROJECTS = before
    rmSync(dir, { recursive: true, force: true })
  })
  const mason = async () => 'Ready.\n\n```pack-plan\n' + JSON.stringify(plan) + '\n```'
  const owner = (operation: unknown) => setupRoomCommand(w, operation, mason, 'https://wolfpack.example.test')
  const view = () => {
    const seen = setupRoomView(w)
    assert.ok(seen.open)
    return seen
  }
  const { member, thread } = workshopAlpha(w)
  const stored = w.one('select binding from threads where id=?', thread).binding
  const { provider, model } = JSON.parse(stored)
  const backup = { provider: 'claude-code', model: 'claude-sonnet-5-6' }
  setRecoveryPolicy(w, member, { primary: JSON.parse(stored), chat: [backup], work: [backup] })

  await owner({ action: 'open' })
  const { room } = view()
  assert.deepEqual(view().models, [])
  await owner({ action: 'say', room, key: randomUUID(), text: 'A tide table.' })
  await settleSetupRoom(w, room, mason)
  const first = view()
  assert.deepEqual(first.models[0], { provider, model, use: 'main' })
  assert.deepEqual(
    first.models.filter(({ use }) => use === 'backup'),
    [{ ...backup, use: 'backup' }],
  )
  assert.deepEqual(newPackModels({ provider: 'codex-account', model: 'gpt-6.2-sol' }), [
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6-luna',
  ])

  const other = JSON.stringify({ provider: 'openrouter', model: 'vendor/other' })
  w.run('update threads set binding=? where id=?', other, thread)
  assert.equal(view().models[0].model, 'vendor/other')
  await assert.rejects(owner({ action: 'build', room, version: first.version }), /plan changed/)
  w.run('update threads set binding=? where id=?', stored, thread)
  assert.equal(view().version, first.version)
})
