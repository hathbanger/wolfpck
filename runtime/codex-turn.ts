// Validate complete local responses before admitting events to Codex. Text-only
// turns admit assistant text. Tool-enabled turns also admit registered Pack calls.
import { turnUsageTracker } from './model-usage.ts'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { mkdirSync } from 'node:fs'
import {
  sessionDynamicTools,
  admittedResponse,
  nativeToolReply,
  registered,
} from './toolkit/native-wire.ts'
import { linkedContext, type LinkedBrief } from './agent-instructions.ts'
import { codexSandbox, codexServer, includesInstruction, workspaceFlags } from './codex.ts'
import { z } from 'zod'
import type { ChatImage } from './chat-uploads.ts'
import { readModelRequest, requireLocalVision } from './providers.ts'
import { ollamaOrigin } from './ollama-url.ts'
const message = z.object({
  id: z.string(),
  type: z.literal('message'),
  role: z.literal('assistant'),
  content: z.array(
    z.object({
      type: z.literal('output_text'),
      text: z.string(),
      annotations: z.array(z.never()).optional(),
    }),
  ),
  status: z.string().optional(),
})
const part = z.object({
  type: z.literal('output_text'),
  text: z.string(),
  annotations: z.array(z.never()).optional(),
})
const response = z.object({
  id: z.string(),
  model: z.string(),
  created_at: z.number(),
  object: z.literal('response'),
  status: z.string(),
  output: z.array(message),
  usage: z
    .object({
      input_tokens: z.number(),
      output_tokens: z.number(),
      total_tokens: z.number(),
    })
    .optional()
    .nullable(),
})
export function textEvents(raw: string) {
  const accepted: string[] = []
  let completed = false
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (data === '[DONE]') continue
    const ev = JSON.parse(data)
    let payload: Record<string, any> = {
      type: ev.type,
      sequence_number: ev.sequence_number,
    }
    switch (ev.type) {
      case 'response.created':
      case 'response.in_progress':
      case 'response.completed':
        payload.response = response.parse(ev.response)
        completed ||= ev.type === 'response.completed'
        break
      case 'response.output_item.added':
      case 'response.output_item.done':
        payload.item = message.parse(ev.item)
        payload.output_index = ev.output_index
        break
      case 'response.content_part.added':
      case 'response.content_part.done':
        payload.part = part.parse(ev.part)
        break
      case 'response.output_text.delta':
        payload.delta = z.string().parse(ev.delta)
        break
      case 'response.output_text.done':
        payload.text = z.string().parse(ev.text)
        break
      default:
        throw Error('Unsupported native model event')
    }
    for (const k of ['item_id', 'output_index', 'content_index'])
      if (['string', 'number'].includes(typeof ev[k])) payload[k] = ev[k]
    accepted.push(
      'event: ' + ev.type + '\ndata: ' + JSON.stringify(payload) + '\n\n',
    )
  }
  if (!completed) throw Error('Incomplete native response')
  return accepted.join('')
}
export async function nativeTurn(input: {
  dir: string
  cwd?: string
  linkedBriefs?: LinkedBrief[]
  executable: string
  model: string
  prompt: string
  images?: ChatImage[]
  system: string
  prior?: string
  reserve: () => void
  opened: (id: string) => void
  signal: AbortSignal
  toolkit?: ReturnType<typeof import('./toolkit/adapters.ts').accountToolkit>
}) {
  if (input.images?.length) await requireLocalVision(input.model)
  mkdirSync(input.dir, { recursive: true, mode: 0o700 })
  const token = randomUUID(),
    done = Promise.withResolvers<string>()
  done.promise.catch(() => {})
  let text = '',
    failure = ''
  let providedFiles = new Set<string>()
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/' + token + '/responses')
        throw Error('Invalid native endpoint')
      const raw = await readModelRequest(req, 1000000)
      const request = JSON.parse(raw)
      if (request.model !== input.model) throw Error('Native model changed')
      input.signal.throwIfAborted()
      input.reserve()
      const registeredNames = new Set<string>(Array.isArray(request.tools)
        ? request.tools.flatMap((tool: any) => tool?.type === 'function' && typeof tool.name === 'string' ? [tool.name] : [])
        : [])
      // The app server keeps the definitions registered when a thread began.
      // Compare that list with this turn's grants before forwarding tools.
      const currentTools = new Map(input.toolkit?.tools.map(tool => [tool.id, tool]))
      const tools = input.toolkit ? sessionDynamicTools(input.toolkit, registeredNames).flatMap(spec => {
        const tool = currentTools.get(registered(spec.name))
        return tool ? [{
          type: 'function',
          name: spec.name,
          description: tool.description,
          parameters: { ...spec.inputSchema, properties: tool.fields },
        }] : []
      }) : []
      let instructions = request.instructions ?? ''
      for (const brief of input.linkedBriefs ?? []) {
        if (!providedFiles.has(brief.file))
          instructions += linkedContext(brief.text)
        else if (
          brief.text.trim() &&
          !request.input.some(
            (item: any) =>
              item.role === 'user' &&
              Array.isArray(item.content) &&
              item.content.some(
                (part: any) =>
                  typeof part.text === 'string' &&
                  part.text.startsWith('# AGENTS.md instructions') &&
                  part.text.includes(brief.text.trim()),
              ),
          )
        )
          throw Error(
            'Codex loaded a different version of the linked repository instructions. Retry or link a separate Markdown brief in Edit Pack.',
          )
      }
      const upstream = await fetch(ollamaOrigin + '/v1/responses', {
        method: 'POST',
        redirect: 'error',
        signal: input.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: input.model,
          input: request.input,
          instructions: tools.length
            ? instructions +
              '\nAnswer conversational requests directly. Use a Pack tool only if its result is needed.'
            : instructions,
          stream: !tools.length,
          store: false,
          max_output_tokens: 1024,
          tools,
        }),
      })
      if (!upstream.ok) throw Error('Local model HTTP ' + upstream.status)
      const stream = tools.length
        ? admittedResponse(
            await upstream.json(),
            new Set(tools.map((t) => t.name)),
          )
        : textEvents(await upstream.text())
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(stream)
    } catch (e) {
      if (e instanceof z.ZodError) {
        const issue = e.issues[0]
        // Report the protocol field, never its value or an upstream error body.
        const fields = new Set([
          'usage',
          'input_tokens',
          'output_tokens',
          'total_tokens',
          'output',
          'role',
          'content',
          'text',
          'type',
          'arguments',
          'call_id',
          'name',
          'id',
          'status',
        ])
        const path = issue?.path
          .filter((p) => typeof p === 'number' || fields.has(String(p)))
          .join('.')
        failure =
          'Local Codex response did not match the supported protocol' +
          (path ? ' (' + path + ')' : '') +
          '.'
      } else
        failure = e instanceof Error ? e.message : 'Local Codex request failed.'
      res.writeHead(403).end('Native request declined')
    }
  })
  await new Promise<void>((ok, bad) =>
    server.once('error', bad).listen(0, '127.0.0.1', ok),
  )
  const url =
    'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/' + token
  const args = [
    ...workspaceFlags(input.cwd),
    '-c',
    'model_provider="wolfpack"',
    '-c',
    'model_providers.wolfpack.name="Wolfpack local"',
    '-c',
    'model_providers.wolfpack.base_url=' + JSON.stringify(url),
    '-c',
    'model_providers.wolfpack.wire_api="responses"',
    '-c',
    'model_providers.wolfpack.request_max_retries=0',
    '-c',
    'model_providers.wolfpack.stream_max_retries=0',
    '-c',
    'web_search="disabled"',
  ]
  for (const f of [
    'multi_agent',
    'multi_agent_v2',
    'unified_exec',
    'shell_tool',
    'plugins',
    'hooks',
    'code_mode',
    'code_mode_host',
    'skill_search',
    'shell_snapshot',
  ])
    args.push('--disable', f)
  let threadId = '',
    turnId = ''
  const replies = new Map<string, Promise<any>>()
  const tokenUsage = turnUsageTracker()
  const native = codexServer(
    input.executable,
    input.dir,
    input.cwd ?? input.dir,
    args,
    (method, p) => {
      if (method === 'turn/started' && p.threadId === threadId)
        turnId = p.turn.id
      if (method === 'thread/tokenUsage/updated' && p.threadId === threadId && p.turnId === turnId)
        tokenUsage.observe(p.tokenUsage)
      if (method === 'item/completed' && p.item.type === 'agentMessage')
        text = p.item.text
      if (method === 'turn/completed')
        p.turn.status === 'completed' && text
          ? done.resolve(text)
          : done.reject(Error(failure || 'Native turn failed'))
    },
    input.dir,
    input.toolkit
      ? async (call) => {
          input.signal.throwIfAborted()
          if (
            !turnId ||
            call.threadId !== threadId ||
            call.turnId !== turnId ||
            call.namespace ||
            typeof call.callId !== 'string'
          )
            throw Error('Mismatched native session')
          const prior = replies.get(call.callId)
          if (prior) return prior
          const promise = input
            .toolkit!.call(registered(call.tool), call.arguments, call.callId)
            .then(nativeToolReply)
          replies.set(call.callId, promise)
          return promise
        }
      : undefined,
  )
  const cancel = () => done.reject(Error('Native turn interrupted'))
  input.signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(cancel, 100000)
  try {
    await native.init()
    input.signal.throwIfAborted()
    const opts = {
      cwd: input.cwd ?? input.dir,
      model: input.model,
      modelProvider: 'wolfpack',
      approvalPolicy: 'never',
      sandbox: codexSandbox(input.cwd, input.toolkit),
      baseInstructions: input.system,
      // App-server persists this catalog at thread creation. Individual turns
      // still filter the model wire and reverse requests through their own grant.
      ...(!input.prior ? { dynamicTools:sessionDynamicTools(input.toolkit) } : {}),
    }
    const started = await native.rpc(
      input.prior ? 'thread/resume' : 'thread/start',
      input.prior ? { ...opts, threadId: input.prior } : opts,
    )
    if (input.prior && started.thread.id !== input.prior)
      throw Error('Native thread mismatch')
    providedFiles = new Set(
      input.linkedBriefs
        ?.filter((f) => includesInstruction(started.instructionSources, f.file))
        .map((f) => f.file),
    )
    threadId = started.thread.id
    input.opened(threadId)
    input.signal.throwIfAborted()
    await native.rpc('turn/start', {
      threadId: started.thread.id,
      input: [
        { type: 'text', text: input.prompt, text_elements: [] },
        ...(input.images ?? []).map(i => ({type:'image', url:'data:' + i.mimeType + ';base64,' + i.data})),
      ],
    })
    const answer = await done.promise
    return { text: answer, id: started.thread.id, usage: tokenUsage.usage(), context: tokenUsage.context() }
  } finally {
    clearTimeout(timer)
    input.signal.removeEventListener('abort', cancel)
    server.closeAllConnections()
    server.close()
    await native.close()
  }
}
