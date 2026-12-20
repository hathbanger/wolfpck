import { runPi } from '../runtime/pi.ts'
import { providerRequest, type Binding } from '../runtime/providers.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
const dir = mkdtempSync(join(tmpdir(), 'wolfpack-pi-')),
  marker = randomBytes(5).toString('hex')
const keys = {
  openrouter: process.env.OPENROUTER_API_KEY,
  'vercel-token-pass': process.env.VERCEL_TOKEN_PASS_API_KEY,
  openai: process.env.OPENAI_API_KEY,
  anthropic: process.env.ANTHROPIC_API_KEY,
  ollama: '',
}
delete process.env.VERCEL_TOKEN_PASS_API_KEY
delete process.env.OPENROUTER_API_KEY
delete process.env.OPENAI_API_KEY
delete process.env.ANTHROPIC_API_KEY
let file: string | undefined, id: string | undefined
try {
  for (const [i, p] of (
    process.env.WOLFPACK_PROOF_PROVIDERS ?? 'ollama,openrouter'
  )
    .split(',')
    .entries()) {
    const binding: Binding = {
      provider: p as Binding['provider'],
      model: (
        {
          openrouter: 'openai/gpt-4.1-mini',
          'vercel-token-pass': 'zai/glm-5.3-flash',
          openai: 'gpt-4.1-mini',
          anthropic: 'claude-haiku-4-5',
          ollama: 'llama3.2:3b',
        } as any
      )[p],
    }
    const result = await runPi({
      dir,
      file,
      binding,
      instructions: 'Give the requested short answer.',
      prompt: i
        ? 'Return the marker exactly from our previous turn.'
        : 'Remember this marker and repeat it exactly: ' + marker,
      request: (body) =>
        providerRequest(binding, body, keys[binding.provider] ?? ''),
    })
    assert(result.text.trim(), 'Expected a live model response from ' + p)
    if (i)
      assert(
        result.text.includes(marker),
        p + ' did not recall the previous session marker',
      )
    if (id) assert.equal(result.id, id)
    id = result.id
    file = result.file
    console.log('PASS Pi turn', p, binding.model, id, result.leaf)
  }
} finally {
  rmSync(dir, { force: true, recursive: true })
}
