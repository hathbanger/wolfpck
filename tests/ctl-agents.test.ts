import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'
import { wolfpackd } from './fixtures/wolfpackd.ts'

const run = promisify(execFile)
const ctl = join(import.meta.dirname, '../server/ctl.ts')

test('wolfpackctl lists Packs, adds agents with the shared binding and messages them by name', { timeout: 60_000 }, async t => {
  const { root, command } = await wolfpackd(t)
  const cli = async (...args: string[]) => (await run(process.execPath, [ctl, '--root', root, ...args], { encoding: 'utf8', timeout: 20_000 })).stdout
  const json = async (...args: string[]) => JSON.parse(await cli('--json', ...args))
  const fails = async (...args: string[]) => {
    const error = await cli(...args).then(() => null, (e: { stderr: string }) => e)
    assert.ok(error, `expected ${args.join(' ')} to fail`)
    return error.stderr
  }

  const pack = await command('createPack', { name: 'CLI fixture' })
  await command('createPack', { name: 'Other fixture' })
  const packs = await json('packs')
  assert.deepEqual(packs.find((p: { id: string }) => p.id === pack), { id: pack, name: 'CLI fixture', paused: false })
  assert.match(await cli('packs'), new RegExp(`${pack}  CLI fixture`))

  for (const name of ['Ada', 'Bea'])
    await json('agent', 'create', '--pack', pack, '--name', name, '--role', 'Fixture role', '--provider', 'ollama', '--model', 'fixture')

  const roleFile = join(root, 'role.md')
  writeFileSync(roleFile, 'Reviews every change\nagainst the spec.')
  const request = randomUUID()
  const created = await json('agent', 'create', '--pack', 'cli FIXTURE', '--name', 'Cyd', '--role', '@' + roleFile, '--specialties', 'Reviews', '--request', request)
  assert.equal(created.provider, 'ollama')
  assert.equal(created.model, 'fixture')
  assert.equal(created.pack, pack)
  const again = await cli('agent', 'create', '--pack', pack, '--name', 'Cyd', '--role', '@' + roleFile, '--specialties', 'Reviews', '--request', request)
  assert.equal(again.trim(), created.thread)

  const agents = await json('agent', 'list', '--pack', 'CLI fixture')
  const cyd = agents.find((a: { name: string }) => a.name === 'Cyd')
  assert.equal(agents.filter((a: { name: string }) => a.name === 'Cyd').length, 1)
  assert.equal(cyd.thread, created.thread)
  assert.equal(cyd.role, 'Reviews every change\nagainst the spec.')
  assert.equal(cyd.model, 'fixture')
  assert.match(await cli('agent', 'list', '--pack', pack), /Cyd\s+ollama\/fixture\s+\S+\s+Reviews every change against the spec\./)

  const key = randomUUID()
  const sent = await json('agent', 'message', '--pack', pack, '--agent', 'cyd', '--text', '@@Cyd please check the spec', '--request', key)
  assert.equal(sent.thread, created.thread)
  const repeat = await json('agent', 'message', '--pack', pack, '--thread', created.thread, '--text', '@@Cyd please check the spec', '--request', key)
  assert.deepEqual(repeat.result, sent.result)
  const { events } = await command('snapshot', { pack })
  const owner = events.filter((e: { thread: string; author: string; body: { text?: string } }) =>
    e.thread === created.thread && e.author === 'owner' && e.body.text === '@Cyd please check the spec')
  assert.equal(owner.length, 1)

  assert.match(await fails('agent', 'list', '--pack', 'Missing'), /No Pack "Missing"/)
  assert.match(await fails('agent', 'message', '--pack', pack, '--agent', 'Nobody', '--text', 'hi'), /No agent "Nobody"/)
  assert.match(await fails('agent', 'create', '--pack', pack, '--name', 'Dee', '--role', '@' + join(root, 'missing.md')), /no file at/)
  assert.match(await fails('status', '--model', 'x'), /supported by the Pack commands/)
})
