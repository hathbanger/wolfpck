import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pageInteract } from '../runtime/page-interactions.ts'
import { verifyPlanWork, type Participant } from '../runtime/page-work.ts'
import { claimPersonInvite, createPersonInvite, planGrants, reviewPerson } from '../runtime/people.ts'
import { setPageAccess } from '../runtime/pages.ts'
import { Pack } from '../runtime/store.ts'
import { sessionAllows } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { roomJobContext } from '../runtime/watering-work.ts'
import { viewerAuthStore } from '../server/viewer-auth/store.ts'

test('a completed Watering Hole assignment can leave one private, evidence-bound follow-up', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'watering-experiment-'))
  const id = uuid()
  let pack = new Pack(join(dir, 'packs'), id, 'Studio')
  const auth = viewerAuthStore(join(dir, 'server'), () => Buffer.alloc(32, 7))
  t.after(() => {
    auth.close()
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  auth.saveConfig({ owner: ['github:owner'] })
  const sign = (login: string): Participant => {
    const { secret } = auth.createSession({ provider: 'github', subject: login, login })
    const session = auth.session(secret)!
    return { viewer: session.viewer, owner: login === 'owner', ownerPage: false, session: session.id }
  }
  const owner = sign('owner')
  const guest = sign('guest')
  const person = reviewPerson(
    dir,
    {
      action: 'save',
      fields: {
        name: 'Pat',
        aliases: [],
        accounts: [],
        memberships: [{ pack: id, plans: planGrants, context: '', email: '', telegram: '', github: '' }],
      },
    },
    [{ id, name: 'Studio' }],
  ).id
  claimPersonInvite(dir, createPersonInvite(dir, person).token, guest.viewer)
  const thread = pack.agent('Ash', 'Lead', 'A', { provider: 'ollama', model: 'fixture' })
  const member = pack.one('select owner from threads where id=?', thread).owner
  const page = (wateringHoleCommand(pack, { action: 'open' }, uuid()) as { page: string }).page
  setPageAccess(pack, page, { mode: 'signed-in', allow: ['github:guest'] })
  const call = (actor: Participant, operation: object) =>
    pageInteract(pack, page, actor, operation, async () => 'Room reply')
  const read = async (actor: Participant, operation: object = { action: 'read' }) =>
    (await call(actor, operation)) as {
      revision: string
      wateringHole: { request: string; work?: { result: string; status: string } }[]
      experiments?: Record<
        string,
        {
          evidence?: string
          proposal?: { task?: string; bottleneck: string; experiment: string; suggestedOwner: string; success: string }
        }
      >
    }
  const discussed = await read(owner, { action: 'discuss', key: uuid(), text: 'Measure the fixture latency' })
  const revision = discussed.revision
  await read(owner, {
    action: 'work',
    revision,
    post: discussed.wateringHole[0].request,
    key: uuid(),
    text: 'Measure latency',
  })
  const source = pack.one('select id from tasks').id
  assert.equal((await read(owner)).experiments?.[source], undefined)
  const result = 'Baseline evidence: 100 ms p95.'
  pack.event(thread, source, member, 'text', { text: result })
  pack.run("update tasks set state='completed' where id=?", source)
  const completed = await read(owner)
  assert.equal(completed.wateringHole[0].work?.result, result)
  const evidence = completed.experiments?.[source]?.evidence
  assert.ok(evidence, 'completed work with a visible result offers an evidence reference')
  const proposal = {
    bottleneck: 'Private fixture queue',
    experiment: 'Try a batch size of 2',
    suggestedOwner: 'Ash',
    success: 'p95 under 80 ms',
  }
  const save = { action: 'saveExperiment', revision, source, evidence, ...proposal }
  const start = { action: 'startExperiment', revision, source, evidence }
  await assert.rejects(call(guest, save), /owner/i)
  await assert.rejects(call({ ...guest, owner: true }, save), /owner/i)
  await assert.rejects(call(owner, start), /proposal/i)
  await assert.rejects(call(owner, { ...save, source: uuid() }), /evidence/i)
  assert.deepEqual((await read(owner, save)).experiments?.[source].proposal, proposal)
  await read(owner, save)
  await assert.rejects(call(owner, { ...save, success: 'Different measure' }), /already saved/i)
  const guestView = await read(guest)
  assert.equal(guestView.wateringHole[0].work?.status, 'done')
  assert.doesNotMatch(JSON.stringify(guestView), /Private fixture queue|100 ms p95|experiments/)
  await assert.rejects(call(guest, start), /owner/i)
  assert.equal(pack.rows('select id from tasks').length, 1, 'saving and refused starts do not create work')

  const newer = pack.event(thread, source, member, 'text', { text: 'A different result.' })
  await assert.rejects(call(owner, start), /evidence/i)
  assert.equal(pack.rows('select id from tasks').length, 1)
  pack.run('delete from events where id=?', newer)

  pack.db.close()
  pack = new Pack(join(dir, 'packs'), id, 'Studio')
  const launched = (await read(owner, start)).experiments?.[source].proposal?.task
  assert.ok(launched)
  assert.equal((await read(owner, start)).experiments?.[source].proposal?.task, launched)
  assert.equal(pack.rows('select id from tasks').length, 2)
  const task = pack.one('select * from tasks where id=?', launched)
  const objective = pack.one('select objective from roots where id=?', task.root).objective
  assert.equal(objective, proposal.experiment)
  const context = roomJobContext(pack, task.root)
  for (const value of [...Object.values(proposal), result]) assert.ok(context.includes(value), value)
  assert.equal(task.owner, member)
  verifyPlanWork(pack, task.root)
  const principal = agentPrincipal(pack, task, uuid())
  assert.ok(sessionAllows(principal, 'source.read'))
  for (const tool of ['workspace.push', 'team.consult', 'pages.publish', 'computer.run'] as const)
    assert.ok(!sessionAllows(principal, tool), tool)
  assert.equal(auth.revokeSessions({ id: owner.session!.slice(0, 16) }), 1)
  await assert.rejects(call(owner, start), /Session expired/)
  assert.throws(() => verifyPlanWork(pack, task.root), /Session expired/)
  assert.equal(pack.rows('select id from tasks').length, 2)
})
