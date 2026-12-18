import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { accountToolkit } from './toolkit/adapters.ts'
import { registered, sessionDynamicTools } from './toolkit/native-wire.ts'
import type { DesktopImageReceipt } from './toolkit/host.ts'

type Toolkit = Omit<ReturnType<typeof accountToolkit>, 'desktopImageStillShared'> &
  Partial<Pick<ReturnType<typeof accountToolkit>, 'desktopImageStillShared'>>

const failure = (text: string): CallToolResult =>
  ({ isError: true, content: [{ type: 'text', text }] })

// One temporary MCP endpoint per Wolfpack task invocation. The host retains
// operation authorization and idempotent receipts. No provider can call this
// endpoint after the task has stopped.
export async function providerMcp(toolkit: Toolkit, signal: AbortSignal, reserve: () => void, admit?: () => Promise<void>) {
  signal.throwIfAborted()
  const controller = new AbortController()
  const active = AbortSignal.any([signal, controller.signal])
  const path = '/' + randomUUID()
  const allowed = new Map(toolkit.tools.map(tool => [tool.id, tool]))
  const direct = toolkit.direct && new Set(toolkit.direct.map(id => 'pack_' + id.replaceAll('.', '_')))
  const specs = sessionDynamicTools(toolkit, direct).flatMap(spec => {
    const tool = allowed.get(registered(spec.name))
    return tool ? [{ name: spec.name, description: tool.description,
      inputSchema: { ...spec.inputSchema, type: 'object' as const, properties: tool.fields } }] : []
  })
  const names = new Set(specs.map(spec => spec.name))
  const calls = new Map<string, { fingerprint: string; result: Promise<CallToolResult> }>()
  const images: DesktopImageReceipt[] = []
  const imageAvailable = async () => {
    if (!images.length) return
    const verify = toolkit.desktopImageStillShared
    if (!verify || !(await Promise.all(images.map(image => verify(image, active).catch(() => false)))).every(Boolean)) {
      controller.abort(Error('A shared desktop image is no longer available. Capture it again to continue.'))
      active.throwIfAborted()
    }
  }
  let checking = false
  const interval = setInterval(() => {
    if (checking || active.aborted) return
    checking = true
    void imageAvailable().catch(() => {}).finally(() => { checking = false })
  }, 750)
  interval.unref()
  const mcp = new Server({ name: 'wolfpack', version: '1' }, { capabilities: { tools: {} } })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), enableJsonResponse: true })
  mcp.setRequestHandler(ListToolsRequestSchema, async () => {
    active.throwIfAborted()
    return { tools: specs }
  })
  mcp.setRequestHandler(CallToolRequestSchema, ({ params }, extra) => {
    const name = params.name
    if (!names.has(name)) return Promise.resolve(failure('This Wolfpack tool is not available on this turn.'))
    const key = JSON.stringify(extra.requestId)
    const fingerprint = JSON.stringify([name, params.arguments ?? {}])
    const existing = calls.get(key)
    if (existing) return existing.fingerprint === fingerprint
      ? existing.result : Promise.resolve(failure('Wolfpack received a conflicting tool request.'))
    const result = (async (): Promise<CallToolResult> => {
      active.throwIfAborted()
      extra.signal.throwIfAborted()
      await admit?.()
      active.throwIfAborted()
      await imageAvailable()
      // Charge the next provider step before dispatching its operation. The
      // host's reservation also rechecks the task and current evidence scope.
      reserve()
      const id = registered(name)
      const reply = await toolkit.call(id, params.arguments ?? {}, randomUUID())
      active.throwIfAborted()
      extra.signal.throwIfAborted()
      const { visualImage, ...metadata } = reply
      const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(metadata) }]
      if (visualImage) {
        const observed = reply.data as { image?: { ref: string }; observation?: { ref: string; proofEligible: boolean };
          after?: { id: string; ref: string; proofEligible: boolean } } | null
        const direct = id === 'tools.call' && typeof params.arguments?.tool === 'string'
          ? params.arguments.tool.replace(/^pack_/, '').replaceAll('_', '.') : id
        const frame = direct === 'computer.window' && observed?.image
          ? { tool: direct, invocation: reply.id, ref: observed.image.ref } as const
          : direct === 'computer.chrome' && observed?.after?.proofEligible
            ? { tool: direct, invocation: observed.after.id, ref: observed.after.ref } as const
            : direct === 'computer.chrome' && observed?.observation?.proofEligible
              ? { tool: direct, invocation: reply.id, ref: observed.observation.ref } as const
              : undefined
        if (!frame) throw Error('Wolfpack could not validate the shared desktop image.')
        images.push(frame)
        await imageAvailable()
        content.push({ type: 'image', data: visualImage, mimeType: 'image/jpeg' })
      }
      return { isError: reply.outcome !== 'ok', content }
    })().catch(error => {
      if (active.aborted) return failure('The Wolfpack task has stopped.')
      // Do not continue with stale source access or a failed reservation.
      controller.abort(error)
      return failure('Wolfpack stopped this tool request. Check the task and retry if needed.')
    })
    calls.set(key, { fingerprint, result })
    return result
  })
  try { await mcp.connect(transport) } catch (error) { clearInterval(interval); throw error }
  const http = createServer(async (req, res) => {
    const address = http.address()
    if (active.aborted || req.url !== path || req.headers.origin || !address ||
      typeof address === 'string' || req.headers.host !== '127.0.0.1:' + address.port) {
      res.writeHead(404).end(); return
    }
    try {
      if (req.method !== 'POST') { await transport.handleRequest(req, res); return }
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 128 * 1024) { res.writeHead(413).end(); return }
        chunks.push(chunk)
      }
      await transport.handleRequest(req, res, JSON.parse(Buffer.concat(chunks).toString()))
    } catch { if (!res.headersSent) res.writeHead(400).end(); else res.end() }
  })
  try {
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject)
      http.listen(0, '127.0.0.1', resolve)
    })
  } catch (error) {
    clearInterval(interval)
    await mcp.close()
    throw error
  }
  const address = http.address()
  if (!address || typeof address === 'string') throw Error('Could not open the scoped Wolfpack tool bridge.')
  const url = 'http://127.0.0.1:' + address.port + path
  const close = async () => {
    clearInterval(interval)
    controller.abort()
    await mcp.close()
    await new Promise<void>(resolve => { http.close(() => resolve()); http.closeAllConnections() })
  }
  return { url, signal: active, names: [...names], verify: imageAvailable, close }
}
