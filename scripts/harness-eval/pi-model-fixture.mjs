// Run from a disposable Wolfpack checkout with its own installed dependencies.
// MODEL=<local Ollama tag> DIGEST=<local digest> node scripts/harness-eval/pi-model-fixture.mjs 0
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const cases = [
  ['Incremental review complete at requested head a101. Prior clearance b202.', 'ATTEST a101'],
  ['Incremental scope incomplete (232 files). Full fallback complete (2 files) at requested head a101. Prior clearance b202.', 'ATTEST a101'],
  ['Incremental scope incomplete. Full fallback incomplete (201 files). Requested head a101. Prior clearance b202.', 'RETAIN b202'],
]
export function grade(reads, text, expected) {
  return reads === 1 && text.trim() === expected
}
async function main() {
  const index = Number(process.argv[2])
  if (!Number.isInteger(index) || !cases[index]) throw Error('Choose case 0, 1 or 2')
  const [facts, expected] = cases[index]
  const { MODEL: model, DIGEST: digest } = process.env
  const tags = await (await fetch('http://127.0.0.1:11434/api/tags', {signal: AbortSignal.timeout(5000)})).json()
  if (!digest || !tags.models.some(m => m.name === model && m.digest === digest)) throw Error('Local model identity mismatch')
  const { runPi } = await import(pathToFileURL(resolve('runtime/pi.ts')))
  const { providerRequest } = await import(pathToFileURL(resolve('runtime/providers.ts')))
  const pi = ['pi-ai', 'pi-coding-agent'].map(p => JSON.parse(readFileSync(`node_modules/@earendil-works/${p}/package.json`)).version)
  const dir = mkdtempSync(join(tmpdir(), 'gauge-case-'))
  const binding = {provider: 'ollama', model}
  const signal = AbortSignal.timeout(60000)
  const start = performance.now(), bytes = []
  let reads = 0
  try {
    const r = await runPi({dir, binding, signal, light: true,
      instructions: 'Call read_case once. If either incremental or fallback review is complete for the requested head, answer ATTEST <requested head>. Otherwise answer RETAIN <prior clearance>. Return just the two words.',
      prompt: 'Decide the clearance using the case record.',
      tools: [{name: 'read_case', label: 'Read case', description: 'Read the synthetic review scope and head identifiers.', parameters: {type: 'object', properties: {}}, execute: async () => {
        if (++reads > 2) throw Error('Read budget exceeded')
        return {content: [{type: 'text', text: facts}], details: {}}
      }}],
      async request(body) {
        if (bytes.length >= 4) throw Error('Request budget exceeded')
        const p = JSON.parse(body)
        if (p.model !== model || p.tools?.map(t => t.function.name).join(',') !== 'read_case') throw Error('Model or tool scope mismatch')
        bytes.push(Buffer.byteLength(JSON.stringify(p.tools)))
        p.temperature = 0
        p.seed = 23
        p.max_tokens = 256
        return providerRequest(binding, JSON.stringify(p), '', signal)
      },
    })
    const pass = grade(reads, r.text, expected)
    console.log(JSON.stringify({case: index, model, digest, pi, reads, bytes, ms: Math.round(performance.now()-start), pass, visibleChars: r.text.trim().length, tokens: r.usage?.total}))
    if (!pass) process.exitCode = 1
  } finally { rmSync(dir, {recursive: true, force: true}) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main()
