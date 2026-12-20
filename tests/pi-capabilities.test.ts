import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runPi } from '../runtime/pi.ts'
import { managedOutputLimit, providerRequest, providerRequestTimeout } from '../runtime/providers.ts'

test('Pi uses local model capabilities and selects a bounded light or standard effort', async t => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const model = 'fixture-reasoner'
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname === '/api/show') return Response.json({
      capabilities: ['completion', 'thinking'], parameters: 'num_ctx 32768',
      model_info: { 'fixture.context_length': 65536 },
    })
    if (url.pathname === '/api/ps') return Response.json({ models: [{ name: model, context_length: 32768 }] })
    return originalFetch(input, init)
  }
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-pi-capabilities-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const requests: Record<string, unknown>[] = []
  for (const light of [false, true]) {
    const result = await runPi({
      dir: join(dir, light ? 'light' : 'standard'),
      binding: { provider: 'ollama', model },
      instructions: 'Give the short answer.', prompt: 'Return the marker.', light,
      async request(body) {
        requests.push(JSON.parse(body))
        const base = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model }
        const events = [
          { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'Marker' }, finish_reason: null }] },
          { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 6, total_tokens: 106 } },
        ]
        return { type: 'text/event-stream', content: events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n' }
      },
    })
    assert.equal(result.text, 'Marker')
  }
  assert.equal(requests[0].reasoning_effort, 'medium')
  assert.equal(requests[0].max_completion_tokens, 16_384)
  assert.equal(requests[1].reasoning_effort, 'low')
  assert.equal(requests[1].max_completion_tokens, 4_096)
})

test('managed cloud provider keeps the higher host output ceiling and respects lower requested caps', async t => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const requests: Record<string, unknown>[] = []
  globalThis.fetch = async (_input, init) => {
    requests.push(JSON.parse(String(init?.body)))
    return new Response('ok')
  }
  await providerRequest({ provider: 'openai', model: 'fixture' }, JSON.stringify({
    model: 'fixture', max_output_tokens: 80_000,
  }), 'fixture-key')
  await providerRequest({ provider: 'anthropic', model: 'fixture' }, JSON.stringify({
    model: 'fixture', max_tokens: 8192,
  }), 'fixture-key')
  assert.equal(requests[0].max_output_tokens, managedOutputLimit)
  assert.equal(requests[0].store, false)
  assert.equal(requests[1].max_tokens, 8192)
})

test('local inference allows for GPU queueing while cloud request limits keep their existing bound', () => {
  assert.equal(providerRequestTimeout('ollama'), 300_000)
  for (const provider of ['openai', 'anthropic', 'openrouter'] as const)
    assert.equal(providerRequestTimeout(provider), 90_000)
})

test('Ollama receives grammar-compatible nested schemas while cloud providers keep original constraints', async t => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const requests: Record<string, any>[] = []
  globalThis.fetch = async (_input, init) => {
    requests.push(JSON.parse(String(init?.body)))
    return new Response('ok')
  }
  const parameters = {
    type: 'object', required: ['items'], properties: {
      items: { type: 'array', maxItems: 8, items: { type: 'object', properties: {
        maxLength: { type: 'string', minLength: 1, maxLength: 16_000, pattern: '^.+$' },
        reference: { anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] },
        excluded: { type: 'string', not: { type: 'string', maxLength: 1 } },
        exclusive: { oneOf: [{ type: 'string', maxLength: 1 }, { type: 'string', minLength: 2 }] },
      }, required: ['maxLength'] } },
    },
  }
  const body = JSON.stringify({ model: 'fixture', tools: [{ type: 'function', function: { name: 'fixture', parameters } }] })
  await providerRequest({ provider: 'ollama', model: 'fixture' }, body, '')
  await providerRequest({ provider: 'openrouter', model: 'fixture' }, body, 'fixture-key')
  const local = requests[0].tools[0].function.parameters
  assert.deepEqual(local, { type: 'object', required: ['items'], properties: {
    items: { type: 'array', maxItems: 8, items: { type: 'object', properties: {
      maxLength: { type: 'string' }, reference: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      excluded: { type: 'string' }, exclusive: { anyOf: [{ type: 'string' }, { type: 'string' }] },
    }, required: ['maxLength'] } },
  } })
  assert.deepEqual(requests[1].tools[0].function.parameters, parameters)
})

test('Pi retains a compacted checkpoint and accounts for both the answer and summary calls', async t => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const model = 'fixture-compaction'
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname === '/api/show') return Response.json({
      capabilities: ['completion'], parameters: 'num_ctx 8192',
      model_info: { 'fixture.context_length': 8192 },
    })
    if (url.pathname === '/api/ps') return Response.json({ models: [] })
    return originalFetch(input, init)
  }
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-pi-compact-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const marker = 'COMPACTION-KEEP-4815'
  let file: string | undefined, calls = 0, compacted = false
  for (let turn = 0; turn < 8; turn++) {
    const before = calls
    const result = await runPi({
      dir, file, binding: { provider: 'ollama', model },
      instructions: 'Keep the original owner marker and current task criteria.',
      prompt: (turn === 0 ? 'Original marker is ' + marker + '. ' : 'The marker stays the same. ') +
        ('Context ' + turn + ' with details about the work. ').repeat(80) + ' Return the marker exactly.',
      async request() {
        calls++
        const base = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model }
        const events = [
          { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'Result ' + marker }, finish_reason: null }] },
          { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 7000, completion_tokens: 10, total_tokens: 7010 } },
        ]
        return { type: 'text/event-stream', content: events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n' }
      },
    })
    file = result.file
    assert.match(result.text, new RegExp(marker))
    assert.equal(result.usage?.total, (calls - before) * 7010)
    const entries = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const summaries = entries.filter(entry => entry.type === 'compaction')
    if (summaries.length) {
      compacted = true
      assert.match(summaries.at(-1).summary, new RegExp(marker))
    }
  }
  assert.ok(compacted, 'Expected a durable native compaction entry')
})

test('Token Pass restricts inference to subscription models and exactly one upstream provider', async t => {
  const originalFetch=globalThis.fetch
  t.after(()=>{globalThis.fetch=originalFetch})
  const seen: any[]=[]
  globalThis.fetch=async (url,init)=>{
    seen.push({url:String(url),headers:init?.headers,body:JSON.parse(String(init?.body))})
    return new Response('ok')
  }
  const binding={provider:'vercel-token-pass',model:'zai/glm-5.3-flash'} as const
  await providerRequest(binding,JSON.stringify({model:binding.model,models:['openai/gpt-6.2'],providerOptions:{gateway:{only:['anthropic'],byok:{}}},provider:{sort:'cost'},max_completion_tokens:80000,max_tokens:99,service_tier:'priority'}),'test-key')
  assert.equal(seen[0].url,'https://ai-gateway.vercel.sh/v1/chat/completions')
  assert.equal(seen[0].headers.authorization,'Bearer test-key')
  assert.deepEqual(seen[0].body.providerOptions,{gateway:{only:['token-pass'],order:['token-pass']}})
  assert.equal(seen[0].body.models,undefined)
  assert.equal(seen[0].body.provider,undefined)
  assert.equal(seen[0].body.service_tier,undefined)
  assert.equal(seen[0].body.max_completion_tokens,managedOutputLimit)
  assert.equal(seen[0].body.max_tokens,undefined)
  await assert.rejects(providerRequest({provider:'vercel-token-pass',model:'openai/gpt-6.2'},JSON.stringify({model:'openai/gpt-6.2'}),'test-key'),/outside the Token Pass catalog/)
  assert.equal(seen.length,1)
})

test('Token Pass Pi native task uses the exact pinned snapshot and streams tool-compatible usage', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-token-pass-pi-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const binding={provider:'vercel-token-pass',model:'deepseek/deepseek-v4.1-flash-1214'} as const
  const result=await runPi({dir,binding,instructions:'Return the marker.',prompt:'Return PASS.',async request(body){
    assert.equal(JSON.parse(body).model,binding.model)
    const base={id:'fixture',object:'chat.completion.chunk',created:1,model:binding.model}
    const events=[{...base,choices:[{index:0,delta:{role:'assistant',content:'PASS'},finish_reason:null}]},{...base,choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:2,total_tokens:102}}]
    return {type:'text/event-stream',content:events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')+'data: [DONE]\n\n'}
  }})
  assert.equal(result.text,'PASS')
  assert.equal(result.usage?.total,102)
  assert.equal(result.usage?.cost,undefined)
})

test('Token Pass distinguishes explicit exhausted allowance from access denial', async t=>{
  const originalFetch=globalThis.fetch
  t.after(()=>{globalThis.fetch=originalFetch})
  const binding={provider:'vercel-token-pass',model:'zai/glm-5.3-flash'} as const
  globalThis.fetch=async()=>new Response('Token Pass monthly allowance exhausted',{status:403})
  await assert.rejects(providerRequest(binding,JSON.stringify({model:binding.model}),'fixture-key'),/subscription allowance is exhausted/)
  globalThis.fetch=async()=>new Response('Invalid credential scope',{status:403})
  await assert.rejects(providerRequest(binding,JSON.stringify({model:binding.model}),'fixture-key'),/lacks permission/)
})
