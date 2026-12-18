import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { providerMcp } from '../runtime/provider-mcp.ts'

test('scoped provider MCP uses host tool admissions, receipts, budgets, and task cancellation', async t => {
  const controller = new AbortController()
  let calls = 0, requests = 0, grant = true
  const bridge = await providerMcp({
    nonce: randomUUID(),
    tools: [{ id: 'project.context', description: 'Read project context.', fields: {} }],
    async call(id, args, callId) {
      assert.equal(id, 'project.context')
      assert.deepEqual(args, {})
      assert.ok(callId)
      calls++
      return { id: randomUUID(), outcome: grant ? 'ok' : 'denied', summary: grant ? 'Synthetic evidence' : 'Grant revoked',
        data: null, provenance: [], artifacts: [], next: null }
    },
  }, controller.signal, () => { requests++ })
  t.after(() => bridge.close())
  const client = new Client({ name: 'fixture', version: '1' })
  const transport = new StreamableHTTPClientTransport(new URL(bridge.url))
  await client.connect(transport)
  t.after(() => client.close())
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['pack_project_context'])
  const first = await client.callTool({ name: 'pack_project_context', arguments: {} })
  assert.equal(first.isError, false)
  assert.match(JSON.stringify(first.content), /Synthetic evidence/)
  const unknown = await client.callTool({ name: 'pack_computer_run', arguments: {} })
  assert.equal(unknown.isError, true)
  assert.equal(calls, 1)
  grant = false
  const second = await client.callTool({ name: 'pack_project_context', arguments: {} })
  assert.equal(second.isError, true)
  assert.match(JSON.stringify(second.content), /Grant revoked/)
  assert.equal(calls, 2)
  assert.equal(requests, 2)
  controller.abort()
  const response = await fetch(bridge.url, { method: 'POST', body: '{}' })
  assert.equal(response.status, 404)
})

test('provider MCP aborts the current turn when a supplied desktop image is revoked', async t => {
  let shared = true
  const controller = new AbortController()
  const bridge = await providerMcp({
    nonce: randomUUID(),
    tools: [{ id: 'computer.window', description: 'Capture the shared window.', fields: {} }],
    async call() {
      return { id: 'capture-id', outcome: 'ok', summary: 'Image', data: { image: { ref: 'image-ref' } },
        visualImage: 'YWJj', provenance: [], artifacts: [], next: null }
    },
    async desktopImageStillShared(receipt) {
      assert.deepEqual(receipt, { tool: 'computer.window', invocation: 'capture-id', ref: 'image-ref' })
      return shared
    },
  }, controller.signal, () => {})
  t.after(() => bridge.close())
  const client = new Client({ name: 'fixture', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(bridge.url)))
  t.after(() => client.close())
  const result = await client.callTool({ name: 'pack_computer_window', arguments: {} })
  assert.match(JSON.stringify(result.content), /YWJj/)
  shared = false
  await assert.rejects(bridge.verify(), /shared desktop image is no longer available/)
  assert.equal(bridge.signal.aborted, true)
})
