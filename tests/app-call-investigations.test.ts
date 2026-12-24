import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appsCommand } from '../runtime/apps/runtime.ts'
import { Pack } from '../runtime/store.ts'
import type { ToolId } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { setAutonomy } from '../runtime/workshop/autonomy.ts'
import { operationalActivity, pumpFeed } from '../runtime/workshop/operational-feed.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'

test('a Babysitting call the agent can correct opens no investigation, while a fault inside an app still does', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'app-call-investigations-'))
  const pack = new Pack(dir, randomUUID(), 'Product')
  const thread = pack.agent('Rivet', 'Desktop engineer', 'R', { provider: 'ollama', model: 'fixture' })
  const w = createWorkshop(dir, new Set([pack]), developmentCheckout)
  installSkillTables(w)
  installReviews(w)
  t.after(() => {
    w.db.close()
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  for (const template of ['babysitting', 'image-gallery']) {
    const { app, version } = await appsCommand(pack, 'appsInstall', { thread, template })
    await appsCommand(pack, 'appsManage', { thread, app, version, action: 'activate' })
  }
  setAutonomy(w, pack, true)
  pack.message(thread, 'Babysit my pull request')
  const task = pack.claim()!
  const run = randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, task.id, '{}')
  const principal = agentPrincipal(pack, task, run)
  const call = (tool: ToolId, input: unknown) => invoke(pack, principal, tool, input)
  const failures = () =>
    pack
      .rows(`select a.tool,f.kind from kit_activity a join toolkit_failures f on f.invocation=a.id order by a.tool`)
      .map((r) => `${r.tool}:${r.kind}`)
  const refused = await call('apps.invoke', {
    app: 'babysitting',
    tool: 'babysit',
    requestId: randomUUID(),
    input: { target: 'the login pull request' },
  })
  assert.equal(refused.outcome, 'failed')
  assert.match(refused.summary, /Use a GitHub issue or pull request URL/)
  assert.deepEqual(failures(), ['apps.invoke:input', 'github.watch:input'])
  pumpFeed(w, pack)
  const activity = operationalActivity(w)
  assert.equal(
    activity.events.filter((e) => e.kind === 'app-call' && e.state === 'failed').length,
    1,
    'the failure stays visible',
  )
  assert.equal(activity.investigations.length, 0)

  pack.db.exec(
    "create trigger fixture_fault before insert on app_requests begin select raise(abort,'fixture fault'); end",
  )
  const fault = await call('apps.invoke', {
    app: 'image-gallery',
    tool: 'set_favorite',
    requestId: randomUUID(),
    input: { id: 'fixture:poster@1', on: true },
  })
  assert.equal(fault.outcome, 'failed')
  pumpFeed(w, pack)
  assert.equal(operationalActivity(w).investigations.length, 1)
})
