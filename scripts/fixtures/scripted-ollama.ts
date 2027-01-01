// A loopback stand-in for Ollama with fixed replies, so desktop proofs exercise
// Wolfpack instead of waiting on a local model. Point wolfpackd at it with
// WOLFPACK_OLLAMA_URL. It serves the model catalog and streamed chat completions.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type ScriptedRequest = { model: string; text: string; tools: string[] }
type ScriptedReply = (request: ScriptedRequest, json: boolean) => string | undefined | Promise<string | undefined>

const models = ['fixture', 'llama3.2:3b']
const plain = (text: string) =>
  /headline|title|word/i.test(text) ? 'Open House After Hours' : 'Done. The studio open house is planned for Friday evening.'

function lastUserText(messages: any[] = []) {
  const user = messages.findLast((m) => m.role === 'user')
  if (!user) return ''
  if (typeof user.content === 'string') return user.content
  return (user.content ?? []).map((part: any) => part.text ?? '').join('\n')
}

const read = async (req: IncomingMessage) => {
  let body = ''
  for await (const chunk of req) body += chunk
  return body ? JSON.parse(body) : {}
}
const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function chat(res: ServerResponse, request: any, log: ScriptedRequest[], reply?: ScriptedReply) {
  const text = lastUserText(request.messages)
  const tools = (request.tools ?? []).map((tool: any) => String(tool.function?.name ?? ''))
  log.push({ model: request.model, text, tools })
  // Fast conversation asks for a JSON object; answer it as a direct reply.
  const structured = request.response_format?.type === 'json_object'
  const content = await reply?.({ model: request.model, text, tools }, structured) ??
    (structured ? JSON.stringify({ action: 'reply', text: plain(text) }) : plain(text))
  const message = { role: 'assistant', content }
  if (request.stream === false)
    return json(res, 200, { id: 'scripted', object: 'chat.completion', created: 1, model: request.model,
      choices: [{ index: 0, message, finish_reason: 'stop' }] })
  const chunk = (delta: object, finish: string | null) => 'data: ' + JSON.stringify({ id: 'scripted', object: 'chat.completion.chunk',
    created: 1, model: request.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + '\n\n'
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(chunk(message, null) + chunk({}, 'stop') + 'data: [DONE]\n\n')
}

export async function scriptedOllama(reply?: ScriptedReply) {
  const requests: ScriptedRequest[] = []
  const server = createServer(async (req, res) => {
    try {
      const body = req.method === 'POST' ? await read(req) : {}
      if (req.method === 'GET' && req.url === '/api/tags') return json(res, 200, { models: models.map((name) => ({ name })) })
      if (req.method === 'POST' && req.url === '/api/show')
        return models.includes(body.model) ? json(res, 200, { capabilities: ['completion', 'tools'], details: { parameter_size: '1B' } })
          : json(res, 404, { error: 'model not found' })
      if (req.method === 'POST' && req.url === '/v1/chat/completions') return await chat(res, body, requests, reply)
      json(res, 404, { error: 'not scripted' })
    } catch (e) {
      json(res, 500, { error: e instanceof Error ? e.message : String(e) })
    }
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  return {
    url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    requests,
    close: () => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()) }),
  }
}
