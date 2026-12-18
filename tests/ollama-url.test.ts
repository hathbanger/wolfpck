import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'

const origin = (value?: string) =>
  execFileSync(process.execPath, ['--input-type=module', '-e',
    "const { ollamaOrigin } = await import('./runtime/ollama-url.ts'); process.stdout.write(ollamaOrigin)"],
  { env: { ...process.env, WOLFPACK_OLLAMA_URL: value ?? '' }, encoding: 'utf8' })

test('the Ollama address accepts only a loopback override', () => {
  assert.equal(origin(), 'http://127.0.0.1:11434')
  assert.equal(origin('http://127.0.0.1:51234'), 'http://127.0.0.1:51234')
  for (const rejected of ['https://example.com', 'http://localhost:1', 'http://127.0.0.1:1/path', 'http://10.0.0.1:11434'])
    assert.equal(origin(rejected), 'http://127.0.0.1:11434', rejected)
})
