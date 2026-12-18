import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

const fakeClaude = String.raw`
import fs from 'node:fs'
import readline from 'node:readline'
const args = process.argv.slice(2)
const home = process.env.HOME
const send = value => process.stdout.write(JSON.stringify(value) + '\n')
if (args[0] === 'auth') {
  send({ loggedIn: true, apiProvider: 'firstParty', authMethod: 'claude.ai' })
} else {
  if (!args.includes('--no-session-persistence') || !args.includes('--restricted')) process.exit(1)
  let selected
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line)
    if (frame.type === 'user') {
      fs.appendFileSync(home + '/received', selected + '\n')
      send({ type: 'result', subtype: 'success', is_error: false, result: 'x'.repeat(200_000) })
      continue
    }
    let response
    if (frame.request.subtype === 'initialize') {
      response = { models: [
        { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default' },
        { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' },
        { value: 'opus', resolvedModel: 'claude-opus-6-0', displayName: 'Opus 6.0' },
        { value: '../injected', resolvedModel: '../invalid', displayName: 'Invalid' },
      ], account: { email: 'private@example.test' } }
    } else {
      const model = frame.request.model
      // Simulate a CLI that answers successfully with a fallback model.
      selected = model === 'claude-sonnet-99-9' ? 'claude-sonnet-5-5' : model
      response = { model: selected }
    }
    send({ type: 'control_response', response: {
      subtype: 'success', request_id: frame.request_id, response,
    } })
  }
}
`

test('Claude catalog discovers aliases and exact versions, and a mismatched model receives no prompt',
  { skip: process.platform !== 'darwin' }, async () => {
    const home = await mkdtemp(join(tmpdir(), 'wolfpack-claude-model-test-'))
    try {
      const bin = join(home, '.local', 'bin')
      await mkdir(bin, { recursive: true })
      const fixture = join(home, 'fixture.mjs')
      await writeFile(fixture, fakeClaude)
      const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
      await writeFile(join(bin, 'claude'),
        '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' + quote(fixture) + ' "$@"\n', { mode: 0o700 })
      await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
        import assert from 'node:assert/strict'
        import { existsSync, readFileSync } from 'node:fs'
        import { claudeCodeModels, checkClaudeCodeModel, claudeCodeReply } from ${JSON.stringify(
          new URL('../runtime/claude-code.ts', import.meta.url).href)}
        const catalog = await claudeCodeModels()
        const ids = catalog.map(option => option.id)
        assert.equal(new Set(ids).size, ids.length)
        for (const id of ['default', 'sonnet', 'claude-opus-6-0', 'claude-sonnet-5-5',
          'claude-fable-5-2', 'claude-haiku-5-5', 'claude-fable-5-1', 'claude-haiku-4-5',
          'claude-sonnet-5', 'claude-opus-5', 'claude-fable-5', 'claude-opus-4-8',
          'claude-opus-4-7', 'claude-opus-4-6', 'claude-sonnet-4-6']) {
          assert.ok(ids.includes(id), id)
        }
        assert.ok(!JSON.stringify(catalog).includes('private@example.test'))
        assert.ok(!ids.includes('../injected'))
        const supplied = { system: 'system', prompt: 'owner prompt', signal: AbortSignal.timeout(10000) }
        const received = process.env.HOME + '/received'
        await checkClaudeCodeModel('claude-opus-4-7')
        await assert.rejects(checkClaudeCodeModel('claude-sonnet-99-9'), /couldn’t select/)
        await assert.rejects(claudeCodeReply({ ...supplied, model: 'claude-sonnet-99-9' }), /couldn’t select/)
        assert.equal(existsSync(received), false)
        assert.equal((await claudeCodeReply({ ...supplied, model: 'claude-sonnet-5-5' })).text, 'x'.repeat(200_000))
        assert.equal(readFileSync(received, 'utf8').trim(), 'claude-sonnet-5-5')
      `], { env: { ...process.env, HOME: home }, timeout: 15_000 })
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
