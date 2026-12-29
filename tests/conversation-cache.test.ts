import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { seededConversationTurn, seedPrompt } from '../runtime/conversation-seed.ts'
import { admittedResponse } from '../runtime/toolkit/native-wire.ts'

const seedId = '01a26c9e-8966-7102-9ead-14a753f44559'

test('chat turns fork a cached seed of the stable instructions instead of resending them', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-seed-'))
  const p = new Pack(dir, randomUUID(), 'Seeds')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const seeds: any[] = [], attempts: any[] = []
  let present = true
  const run = (async (input: any) => { seeds.push(input); return { id: seedId, text: '{}', draft: undefined, usage: { input_tokens: 900, output_tokens: 9 } } }) as any
  const exists = (_dir: string, id: string) => present && id === seedId
  const turn = (system: string, prompt: string) => seededConversationTurn(p, { member: 'm1' }, { model: 'gpt-6.2-sol' }, system, prompt,
    async (input) => { attempts.push(input); return { id: randomUUID(), text: '{"action":"reply","text":"hi","task":""}', draft: undefined } }, run, exists)

  await turn('STABLE SYSTEM', 'first request')
  assert.deepEqual(attempts[0], { system: 'STABLE SYSTEM', prompt: 'first request' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(seeds.length, 1)
  assert.equal(seeds[0].system, 'STABLE SYSTEM')
  assert.equal(seeds[0].prompt, seedPrompt)
  assert.equal(seeds[0].owner, 'm1-conversation-seed')
  assert.equal(p.one("select count(*) n from model_usage where surface='chat'").n, 1)

  await turn('STABLE SYSTEM', 'second request')
  assert.deepEqual(attempts[1], { system: '', prompt: 'second request', seed: seedId })
  assert.equal(seeds.length, 1)

  await turn('CHANGED SYSTEM', 'third request')
  assert.deepEqual(attempts[2], { system: 'CHANGED SYSTEM', prompt: 'third request' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(seeds.length, 2)

  present = false
  await turn('STABLE SYSTEM', 'fourth request')
  assert.deepEqual(attempts[3], { system: 'STABLE SYSTEM', prompt: 'fourth request' })
})

const codex = join(import.meta.dirname, '../node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex')

test('an ephemeral fork keeps the seed prompt cache key and persists nothing', { skip: !existsSync(codex) }, async (t) => {
  const seen: any[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => body += chunk)
    req.on('end', () => {
      seen.push(JSON.parse(body))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(admittedResponse({ usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 },
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }] }, new Set()))
    })
  })
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok))
  const home = mkdtempSync(join(tmpdir(), 'codex-fork-'))
  t.after(() => {
    server.close()
    // Codex leaves a helper running that can still write here for a moment after it exits.
    rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  const port = (server.address() as { port: number }).port
  const exec = (args: string[], input: string) => new Promise<string | undefined>((ok) => {
    const child = spawn(codex, ['exec', '--ignore-user-config', '--skip-git-repo-check', '--json', '-s', 'read-only', '-m', 'stub-model',
      '-c', 'model_provider="stub"', '-c', 'model_providers.stub.name="stub"', '-c', `model_providers.stub.base_url="http://127.0.0.1:${port}/v1"`,
      '-c', 'model_providers.stub.wire_api="responses"', '-c', 'model_providers.stub.request_max_retries=0', '-c', 'model_providers.stub.stream_max_retries=0',
      ...args, '-'], { cwd: home, env: { PATH: '/usr/bin:/bin', HOME: home, CODEX_HOME: home } })
    let out = ''
    child.stdout.on('data', chunk => out += chunk)
    child.on('close', () => ok(out.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return {} } })
      .find(event => event.type === 'thread.started')?.thread_id))
    child.stdin.end(input)
  })
  const rollouts = () => {
    const found: string[] = []
    const walk = (d: string) => { for (const f of readdirSync(d)) { const path = join(d, f); if (statSync(path).isDirectory()) walk(path); else if (f.startsWith('rollout-')) found.push(path) } }
    walk(join(home, 'sessions'))
    return found.map(path => statSync(path).size)
  }
  const seed = await exec([], 'STABLE SYSTEM')
  assert.ok(seed)
  await exec([], 'a fresh request')
  const stored = rollouts()
  assert.ok(await exec(['--ephemeral', 'fork', seed!], 'second request'))
  await exec(['--ephemeral', 'fork', seed!], 'third request')
  assert.deepEqual(rollouts(), stored)
  const [first, fresh, second, third] = seen
  assert.notEqual(fresh.prompt_cache_key, first.prompt_cache_key)
  assert.equal(second.prompt_cache_key, first.prompt_cache_key)
  assert.equal(third.prompt_cache_key, first.prompt_cache_key)
  const text = (r: any) => JSON.stringify(r.input.map(({ id, ...item }: any) => item))
  assert.ok(text(third).startsWith(text(first).slice(0, -1)))
  assert.doesNotMatch(text(third), /second request/)
  assert.match(text(third), /STABLE SYSTEM[\s\S]*third request/)
})
