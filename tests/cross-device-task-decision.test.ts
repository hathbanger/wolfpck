import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack, digest } from '../runtime/store.ts'
import { gallery } from '../runtime/interactions.ts'
import { exited, launch } from './fixtures/wolfpackd.ts'

test('paired members and viewers see the original designs and one durable decision', { timeout: 15_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-cross-device-decision-'))
  const pack = new Pack(join(root, 'packs'), crypto.randomUUID(), 'Cross-device decision')
  const packId = pack.id
  const thread = pack.agent('Fixture agent', 'Fixture', 'F', { provider: 'ollama', model: 'fixture' })
  const owner = pack.one('select owner from threads where id=?', thread).owner
  const secondThread = pack.agent('Second fixture agent', 'Fixture', 'S', { provider: 'ollama', model: 'fixture' })
  const second = pack.one('select owner from threads where id=?', secondThread).owner
  const taskRoot = crypto.randomUUID()
  pack.run('insert into roots(id,objective) values(?,?)', taskRoot, 'Choose a build')
  pack.run('update threads set root=? where id=?', taskRoot, thread)
  const task = pack.task(taskRoot, owner, thread, 'Check the build', 'waiting_for_input')
  const card = pack.askOwner(pack.one('select * from tasks where id=?', task), 'Which build?')
  const designTask = pack.task(taskRoot, owner, thread, 'Review the designs', 'waiting_for_input')
  const design = gallery(pack, pack.one('select * from tasks where id=?', designTask), 'B', 'Better contrast')
  const designEvent = pack.one("select id from events where task=? and kind='card'", designTask).id
  const designCard = pack.one('select version,scope from cards where id=?', design)
  const option = JSON.parse(designCard.scope).options[1]
  pack.db.close()

  let server = launch(root)
  t.after(async () => {
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root, { recursive: true, force: true })
  })
  let { port } = await server.listening
  const control = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const post = (path: string, body: unknown, credential?: string) => fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(credential ? { authorization: `Bearer ${credential}` } : {}) },
    body: JSON.stringify(body),
  })
  const command = (credential: string, action: string, args: Record<string, unknown> = {}) =>
    post('/v1/command', { action, args: { pack: packId, ...args } }, credential)
  async function snapshot(credential: string) {
    const response = await command(credential, 'snapshot')
    assert.equal(response.status, 200)
    const { result } = await response.json() as { result: {
      cards: Array<{ id: string; state: string; version: number; answer: unknown }>
      events: Array<{ task: string; author: string; kind: string; body: { request?: string; text?: string } }>
    } }
    const current = result.cards.find(row => row.id === card)
    assert.ok(current)
    const receipts = result.events.filter(row =>
      row.task === task && row.author === 'owner' && row.kind === 'text' && row.body.request === card)
    return { state: current.state, version: current.version, answer: current.answer, receipts }
  }

  const pairing = await post('/v1/pairing-codes', { role: 'member' }, control)
  assert.equal(pairing.status, 200)
  const { code } = await pairing.json()
  const paired = await post('/v1/pair', { code, name: 'Phone fixture' })
  assert.equal(paired.status, 200)
  const phone = await paired.json()
  assert.equal(phone.role, 'member')
  const viewerCode = await post('/v1/pairing-codes', {role: 'viewer'}, control)
  const viewerPair = await post('/v1/pair', { code: (await viewerCode.json()).code, name: 'Viewer fixture' })
  const viewer = await viewerPair.json()

  const initial = await snapshot(control)
  assert.equal(initial.state, 'pending')
  assert.deepEqual(initial.receipts, [])
  assert.deepEqual(await snapshot(phone.access), initial)

  const submitted = { id: card, version: initial.version, answer: 'Build 12' }
  const accepted = await command(phone.access, 'answerInput', submitted)
  assert.equal(accepted.status, 200)
  await accepted.json()

  // A retry of the old card must neither add a receipt nor replace the answer.
  const replay = await command(phone.access, 'answerInput', { ...submitted, answer: 'Build 99' })
  assert.equal(replay.status, 400)
  await replay.json()
  const onPhone = await snapshot(phone.access)
  const reopenedDesktop = await snapshot(control)
  assert.equal(onPhone.state, 'submitted')
  assert.deepEqual(onPhone.answer, { answer: submitted.answer })
  assert.equal(onPhone.receipts.length, 1)
  assert.equal(onPhone.receipts[0].body.text, submitted.answer)
  assert.deepEqual(reopenedDesktop, onPhone)

  const imageRequest = { card: design, event: designEvent, cardVersion: designCard.version, thread,
    id: option.id, version: option.version }
  const image = (await (await command(viewer.access, 'choiceArtifact', imageRequest)).json()).result
  assert.equal(image, 'data:image/png;base64,' + readFileSync(new URL('../ui/variants/B.png', import.meta.url)).toString('base64'))
  assert.equal((await command(viewer.access, 'artifact', imageRequest)).status, 403)
  assert.equal((await command(viewer.access, 'choiceArtifact', {...imageRequest, event: crypto.randomUUID()})).status, 400)
  const selection = { id: design, version: designCard.version, answer: option.id, custom: false }
  assert.equal((await command(viewer.access, 'choice', selection)).status, 403)
  assert.equal((await command(phone.access, 'choice', {...selection, version: designCard.version + 1})).status, 400)
  assert.equal((await command(phone.access, 'choice', selection)).status, 200)
  assert.equal((await command(phone.access, 'choice', {...selection, answer: 'Use both', custom: true})).status, 400)

  const files = ['A', 'B'].map(label => ({
    name: `Launch-${label}.png`, png: readFileSync(new URL(`../ui/variants/${label}.png`, import.meta.url)).toString('base64'),
  }))
  const phoneFiles = [files[0], {...files[1], name: 'Launch-B.jpg'}]
  const request = digest(crypto.randomUUID())
  const draft = {thread, request, files: phoneFiles}
  assert.equal((await command(viewer.access, 'createDesignReview', draft)).status, 403)
  const deliveries = await Promise.all([command(phone.access, 'createDesignReview', draft), command(phone.access, 'createDesignReview', draft)])
  assert.deepEqual(deliveries.map(response => response.status), [200, 200])
  const [{result: imported}, {result: replayed}] = await Promise.all(deliveries.map(response => response.json()))
  assert.deepEqual(replayed, imported)
  assert.equal((await command(phone.access, 'createDesignReview', {...draft, files: [...phoneFiles].reverse()})).status, 400)
  assert.equal((await command(phone.access, 'createDesignReview', {...draft, request: digest(crypto.randomUUID()), recipient: second})).status, 400)

  const {result: group} = await (await command(phone.access, 'group', {members: [owner, second]})).json()
  const {result: groupReview} = await (await command(phone.access, 'createDesignReview', {
    thread: group, request: digest(crypto.randomUUID()), files, recipient: second,
  })).json()
  assert.ok(groupReview.card && groupReview.event)

  server.child.kill('SIGTERM')
  await exited(server.child)
  server = launch(root)
  port = (await server.listening).port
  assert.deepEqual(await snapshot(control), onPhone)
  assert.deepEqual(await snapshot(phone.access), onPhone)
  const {result: after} = await (await command(control, 'snapshot')).json()
  const decision = after.cards.find((row: {id: string}) => row.id === design)
  assert.equal(decision.state, 'submitted')
  assert.equal(decision.answer.answer, option.id)
  assert.deepEqual(decision.answer.options[1], option)
  assert.equal(after.events.filter((row: {task: string; kind: string}) => row.task === designTask && row.kind === 'decision').length, 1)
  assert.equal((await (await command(viewer.access, 'choiceArtifact', imageRequest)).json()).result, image)
  assert.deepEqual((await (await command(phone.access, 'createDesignReview', draft)).json()).result, imported)
  const reviews = after.cards.filter((row: any) => row.scope?.importRequest === request)
  assert.equal(reviews.length, 1)
  assert.equal(reviews[0].id, imported.card)
  assert.equal(reviews[0].scope.question, 'Which design should we use?')
  assert.deepEqual(reviews[0].scope.options.map((variant: any) => variant.alt), phoneFiles.map(file => file.name))
  const importedTask = after.tasks.find((row: any) => row.id === reviews[0].task)
  assert.equal(importedTask.state, 'waiting_for_input')
  assert.notEqual(importedTask.root, taskRoot)
  assert.equal(after.threads.find((row: any) => row.id === thread).root, taskRoot)
  assert.equal(after.events.filter((row: any) => row.task === importedTask.id && row.kind === 'card').length, 1)
  const groupCard = after.cards.find((row: any) => row.id === groupReview.card)
  assert.equal(after.tasks.find((row: any) => row.id === groupCard.task).owner, second)
  const legacy = await command(phone.access, 'importDesigns', {thread, files})
  assert.equal(legacy.status, 200)
  assert.equal(typeof (await legacy.json()).result, 'string')
})
