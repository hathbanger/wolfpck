import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { antigravityModels, antigravityToolkitTask, AntigravityQuotaError, runAntigravityTask } from '../runtime/antigravity.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { Engine } from '../runtime/engine.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { Pack } from '../runtime/store.ts'
import { normalizeUsage } from '../runtime/model-usage.ts'

const model = 'gemini-4-hydrogen-low'
const gemini = { provider: 'antigravity', model } as const
const ollama = { provider: 'ollama', model: 'fixture' } as const

test('Antigravity checks the host catalog and quota before submitting one restricted task', {
  skip: process.platform !== 'darwin',
}, async t => {
  const home = mkdtempSync(join(tmpdir(), 'wolfpack-agy-test-'))
  const oldHome = process.env.HOME
  t.after(() => {
    if (oldHome === undefined) delete process.env.HOME
    else process.env.HOME = oldHome
    rmSync(home, { recursive: true, force: true })
  })
  const bin = join(home, '.local/bin')
  mkdirSync(bin, { recursive: true })
  execFileSync('/usr/bin/cc', ['-Wall', '-Wextra', '-Werror', '-o', join(bin, 'agy'),
    fileURLToPath(new URL('./fixtures/antigravity/agy.c', import.meta.url))])
  process.env.HOME = home
  const quota = join(home, 'usage')
  const inference = join(home, 'inference')
  const reset = new Date(Date.now() + 7200_000).toISOString()
  const capacity = (remaining_fraction: number) => writeFileSync(quota, JSON.stringify({
    status: 'SUCCESS',
    command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [
        { window: '5h', remaining_fraction, reset_time: reset },
        { window: 'weekly', remaining_fraction: 0.6 },
      ] },
      { name: 'Claude Models', buckets: [{ window: 'weekly', remaining_fraction: 0 }] },
    ] } },
  }))
  const brief = 'Use the synthetic owner context, including basalt blue.'
  let reserve = 0, opened = 0
  const task = { model, brief, signal: AbortSignal.timeout(30_000),
    reserve: () => { reserve++ }, opened: () => { opened++ } }

  capacity(0)
  assert.deepEqual((await antigravityModels()).map(option => option.id), [model])
  await assert.rejects(runAntigravityTask(task), error => {
    assert.ok(error instanceof AntigravityQuotaError)
    assert.equal(error.resetsAt, Date.parse(reset) / 1000)
    return true
  })
  assert.equal(reserve, 0)
  assert.equal(opened, 0)
  assert.ok(!existsSync(inference))

  const p = new Pack(home, randomUUID(), 'Quota recovery')
  t.after(() => p.db.close())
  const thread = p.agent('Anvil', 'Review the disposable fixture.', 'A', ollama)
  const chat = () => p.one('select * from threads where id=?', thread)
  p.applySwitch(chat(), JSON.stringify(gemini))
  const accepted = p.tx(() => {
    const accepted = acceptConversationMessage(p, thread, randomUUID(), brief, {})
    assert.equal(accepted.worker, true)
    trackConversationWork(p, thread, accepted.id, brief)
    return accepted
  })
  const execution = () => p.one('select * from tasks where id=?', accepted.id)
  const original = execution()
  const engine = new Engine(new Set([p]), async () => { throw Error('A replacement provider must not run automatically.') })
  const blocked = p.tx(() => p.claim())
  await engine.run(p, blocked!, new AbortController())
  assert.equal(execution().state, 'blocked')
  assert.deepEqual(JSON.parse(chat().binding), gemini)
  assert.equal(p.one("select json_extract(body,'$.providerLimit') provider from events where task=? and kind='error'", original.id).provider, 'antigravity')
  assert.equal(p.one('select requests from roots where id=?', original.root).requests, 0)
  assert.ok(!existsSync(inference))

  p.tx(() => p.applySwitch(chat(), JSON.stringify(ollama)))
  assert.equal(execution().state, 'blocked')
  p.tx(() => p.retry(original.id))
  const resumed = p.tx(() => p.claim())!
  assert.equal(resumed.id, original.id)
  assert.equal(resumed.root, original.root)
  assert.equal(resumed.thread, thread)
  assert.equal(resumed.input, brief)
  assert.deepEqual(JSON.parse(resumed.executionBinding), ollama)

  writeFileSync(quota, '{ invalid')
  await assert.rejects(runAntigravityTask(task), /couldn’t verify Gemini plan quota/)
  capacity(0.25)
  await assert.rejects(runAntigravityTask({ ...task, model: 'gemini-unlisted' }), /Choose a Gemini model/)
  assert.equal(reserve, 0)
  assert.ok(!existsSync(inference))

  const answer = await runAntigravityTask(task)
  assert.equal(answer.text, 'AgY fixture received the brief.')
  assert.equal(answer.usage.input_tokens, 100)
  assert.equal(reserve, 1)
  assert.equal(opened, 1)
  const submit = readFileSync(inference, 'utf8').trim().split('\n')
  assert.deepEqual(submit.slice(0, 5), ['--model', model, '--mode', 'plan', '--sandbox'])
  const settings = JSON.parse(submit[submit.indexOf('--settings') + 1])
  assert.equal(settings.useG1Credits, false)
  assert.ok(settings.permissions.deny.includes('command(*)'))
  assert.ok(settings.permissions.deny.includes('read_file(*)'))
  assert.deepEqual(JSON.parse(submit.at(-1)!), { event: 'user', message: { content: brief } })
  let calls = 0
  const packet = await antigravityToolkitTask({
    model, system: 'Use only approved fixture tools.', prompt: 'Read project context.',
    packDir: home, owner: randomUUID(), thread: randomUUID(),
    deadline: performance.now() + 30_000, signal: AbortSignal.timeout(30_000),
    remainingRequests: () => 4,
    reserve: () => { reserve++ }, opened: () => { opened++ },
    toolkit: {
      nonce: randomUUID(),
      tools: [{ id: 'project.context', description: 'Read fixture context.', fields: {} }],
      async call(id, args, callId) {
        assert.equal(id, 'project.context')
        assert.deepEqual(args, {})
        assert.ok(callId)
        calls++
        return { id: randomUUID(), outcome: 'ok', summary: 'WP-AGY-TEST-RECEIPT-1', data: null, provenance: [], artifacts: [], next: null }
      },
    },
  })
  assert.equal(packet.text, 'WP-AGY-TEST-RECEIPT-1')
  assert.equal(calls, 1)
  assert.equal(reserve, 3)
  assert.equal(opened, 2)
  assert.equal(normalizeUsage(packet.usage)?.input, 200)

})

test('Antigravity reads a turn image from its own folder and nothing else in the home folder', {
  skip: process.platform !== 'darwin',
}, async t => {
  const home = mkdtempSync(join(tmpdir(), 'wolfpack-agy-picture-'))
  const oldHome = process.env.HOME
  t.after(() => {
    if (oldHome === undefined) delete process.env.HOME
    else process.env.HOME = oldHome
    rmSync(home, { recursive: true, force: true })
  })
  const bin = join(home, '.local/bin')
  mkdirSync(bin, { recursive: true })
  execFileSync('/usr/bin/cc', ['-Wall', '-Wextra', '-Werror', '-o', join(bin, 'agy'),
    fileURLToPath(new URL('./fixtures/antigravity/agy.c', import.meta.url))])
  process.env.HOME = home
  writeFileSync(join(home, 'usage'), JSON.stringify({
    status: 'SUCCESS',
    command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 0.5 }] }] } },
  }))
  writeFileSync(join(home, 'canary'), 'private owner file')
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  const task = { model, brief: 'Check the picture.', signal: AbortSignal.timeout(30_000), reserve: () => {}, opened: () => {} }

  const answer = await runAntigravityTask({ ...task, images: [{ type: 'image', mimeType: 'image/png', data: png }] })
  assert.equal(answer.text, 'AgY fixture received the brief.')
  assert.equal(readFileSync(join(home, 'picture-check'), 'utf8').trim(), 'image:read canary:denied')
  const submit = readFileSync(join(home, 'inference'), 'utf8').trim().split('\n')
  const settings = JSON.parse(submit[submit.indexOf('--settings') + 1])
  assert.ok(!settings.permissions.deny.includes('read_file(*)'))
  for (const rule of ['command(*)', 'write_file(*)', 'read_url(*)', 'download_url(*)', 'mcp(*)', 'read_file(' + realpathSync(home) + ')', 'read_file(/Users)'])
    assert.ok(settings.permissions.deny.includes(rule), rule)
  const content = JSON.parse(submit.at(-1)!).message.content
  assert.match(content, /^Check the picture\./)
  assert.match(content, /image-1\.png/)

  await assert.rejects(runAntigravityTask({ ...task, images: [{ type: 'image', mimeType: 'image/svg+xml', data: png }] }),
    /PNG, JPEG, GIF and WebP/)
  await assert.rejects(antigravityToolkitTask({
    model, system: 'Look.', prompt: 'Describe the image.', packDir: home, owner: randomUUID(), thread: randomUUID(),
    deadline: performance.now() + 30_000, signal: AbortSignal.timeout(30_000),
    reserve: () => {}, opened: () => {}, images: [{ type: 'image', mimeType: 'image/svg+xml', data: png }],
  }), /PNG, JPEG, GIF and WebP/)
  rmSync(join(home, 'picture-check'))
  const toolkitAnswer = await antigravityToolkitTask({
    model, system: 'Look.', prompt: 'Describe the image.', packDir: home, owner: randomUUID(), thread: randomUUID(),
    deadline: performance.now() + 30_000, signal: AbortSignal.timeout(30_000),
    reserve: () => {}, opened: () => {}, images: [{ type: 'image', mimeType: 'image/png', data: png }],
  })
  assert.equal(toolkitAnswer.text, 'AgY fixture received the brief.')
  assert.equal(readFileSync(join(home, 'picture-check'), 'utf8').trim(), 'image:read canary:denied')

  // Each step is a separate CLI run, so the picture and the tool's screenshot both have to be sent again.
  writeFileSync(join(home, 'inference'), '')
  const twoSteps = await antigravityToolkitTask({
    model, system: 'Look.', prompt: 'Compare the image with the tool screenshot.', packDir: home, owner: randomUUID(), thread: randomUUID(),
    deadline: performance.now() + 30_000, signal: AbortSignal.timeout(30_000), remainingRequests: () => 4,
    reserve: () => {}, opened: () => {}, images: [{ type: 'image', mimeType: 'image/png', data: png }],
    toolkit: {
      nonce: randomUUID(),
      tools: [{ id: 'project.context', description: 'Read fixture context.', fields: {} }],
      async call() {
        return { id: randomUUID(), outcome: 'ok', summary: 'WP-AGY-TEST-RECEIPT-1', data: null, provenance: [], artifacts: [], next: null, visualImage: png }
      },
    },
  })
  assert.equal(twoSteps.text, 'WP-AGY-TEST-RECEIPT-1')
  const briefs = readFileSync(join(home, 'inference'), 'utf8').split('\n').filter(line => line.startsWith('{"event":"user"'))
  assert.equal(briefs.length, 2)
  assert.match(briefs[0], /oldest first: image-1\.png\./)
  assert.match(briefs[1], /oldest first: image-1\.png, image-2\.jpg\./)
})
