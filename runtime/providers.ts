import { isTokenPassModel } from './token-pass.ts'
import { providerError } from './provider-errors.ts'
import { lostConnection, rejectedReply } from './provider-retry.ts'
import type { IncomingMessage } from 'node:http'
import { uploadLimits } from './upload-types.ts'
import { ollamaOrigin } from './ollama-url.ts'

// Apply the existing text budget separately from bounded inline image bytes.
export async function readModelRequest(req: IncomingMessage, textLimit: number) {
  const wireLimit = textLimit + Math.ceil(uploadLimits.total / 3) * 4 + uploadLimits.count * 4
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > wireLimit) throw Error('Image context is too large. Send fewer or smaller images in a new task.')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (bytes > textLimit) {
    const request = JSON.parse(raw)
    let imageBytes = 0
    for (const message of request.messages ?? request.input ?? []) {
      const content = message.role==='user' ? message.content : message.type==='function_call_output' ? message.output : undefined
      if (!Array.isArray(content)) continue
      for (const part of content) {
        const url = part.type === 'input_image' ? part.image_url : part.type === 'image_url' ? part.image_url?.url : null
        if (typeof url === 'string' && /^data:image\/(?:png|jpeg|gif|webp);base64,/.test(url))
          imageBytes += url.length - url.indexOf(',') - 1
        else if (part.type === 'image' && part.source?.type === 'base64' && typeof part.source.data === 'string')
          imageBytes += part.source.data.length
      }
    }
    if (bytes - imageBytes > textLimit) throw Error('Context exceeds the broker limit')
  }
  return raw
}
// Only these fixed provider operations are reachable from managed execution.
// Native assistants never receive broker credentials.
export const endpoints = {
  openai: 'https://api.openai.com/v1/responses',
  anthropic: 'https://api.anthropic.com/v1/messages',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  'vercel-token-pass': 'https://ai-gateway.vercel.sh/v1/chat/completions',
  ollama: ollamaOrigin + '/v1/chat/completions',
} as const
export type Provider = keyof typeof endpoints
export const piReasoningEfforts = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ReasoningEffort = string
export type Binding = { provider: Provider; model: string; effort?: ReasoningEffort }

export function supportedEfforts(model: {reasoning: boolean; thinkingLevelMap?: Partial<Record<ReasoningEffort, unknown>>}) {
  if (!model.reasoning) return []
  return piReasoningEfforts.filter(level => model.thinkingLevelMap?.[level] !== null &&
    (['low', 'medium', 'high'].includes(level) || model.thinkingLevelMap?.[level] !== undefined))
}
export const managedOutputLimit = 32_768
export const lightOutputLimit = 4_096

export function providerRequestTimeout(provider: Provider) {
  // Local inference can queue several authorized tasks behind the same GPU.
  // Keep the job's abort signal in force while allowing time for that queue.
  return provider === 'ollama' ? 300_000 : 90_000
}

// Ollama can compile tool schemas into a decoding grammar. Long repetition
// bounds and regular expressions can make that grammar reject the entire turn.
// The original Pi tool definitions and host dispatcher still validate arguments.
function ollamaToolSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(schema)) {
    if (['pattern', 'minLength', 'maxLength', 'not'].includes(key) || key === 'format' && value === 'uuid') continue
    // Relaxing branches of an exclusive union could make it reject valid
    // arguments if two branches now match. Host validation retains exclusivity.
    if (key === 'oneOf' && Array.isArray(value)) {
      if (!Object.hasOwn(schema, 'anyOf')) result.anyOf = value.map(ollamaToolSchema)
      continue
    }
    if (['properties', '$defs', 'definitions', 'patternProperties'].includes(key) && value && typeof value === 'object') {
      result[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, ollamaToolSchema(child)]))
    } else if (['anyOf', 'allOf', 'prefixItems'].includes(key) && Array.isArray(value)) {
      result[key] = value.map(ollamaToolSchema)
    } else if (['items', 'additionalProperties', 'contains'].includes(key)) {
      result[key] = ollamaToolSchema(value)
    } else {
      result[key] = value
    }
  }
  return result
}

export async function providerRequest(
  binding: Binding,
  body: string,
  key: string,
  signal?: AbortSignal,
) {
  if (!Object.hasOwn(endpoints, binding.provider))
    throw Error('Unsupported destination')
  const data = JSON.parse(body)
  if (
    data.model !== binding.model ||
    data.background ||
    data.tools?.some(
      (t: any) => t.type && t.type !== 'function' && t.type !== 'custom',
    )
  )
    throw Error('Unsupported provider operation')
  // The host sets persistence and output limits. Only client-executed tools are admitted.
  if (binding.provider === 'openai') {
    data.store = false
    data.max_output_tokens = Math.min(data.max_output_tokens ?? 2048, managedOutputLimit)
  }
  if (binding.provider === 'anthropic')
    data.max_tokens = Math.min(data.max_tokens ?? 2048, managedOutputLimit)
  if (binding.provider === 'openrouter') data.usage = { include: true }
  if (binding.provider === 'vercel-token-pass') {
    if (!isTokenPassModel(binding.model)) throw Error('This model is outside the Token Pass catalog.')
    // Enforce the subscription route even if a general Gateway credential is accidentally saved.
    // Each alternate model is a separate Wolfpack decision, never an upstream silent fallback.
    delete data.models
    delete data.provider
    delete data.provider_options
    delete data.service_tier
    data.providerOptions = { gateway: { only: ['token-pass'], order: ['token-pass'] } }
    if (data.max_completion_tokens !== undefined) {
      data.max_completion_tokens = Math.min(data.max_completion_tokens, managedOutputLimit)
      delete data.max_tokens
    } else data.max_tokens = Math.min(data.max_tokens ?? managedOutputLimit, managedOutputLimit)
  }
  if (binding.provider === 'ollama' && Array.isArray(data.tools)) {
    for (const tool of data.tools) {
      if (tool.type === 'function' && tool.function?.parameters)
        tool.function.parameters = ollamaToolSchema(tool.function.parameters)
    }
  }
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (binding.provider === 'anthropic') {
    headers['x-api-key'] = key
    headers['anthropic-version'] = '2023-06-01'
  }
  if (binding.provider === 'openai' || binding.provider === 'openrouter' || binding.provider === 'vercel-token-pass')
    headers.authorization = 'Bearer ' + key
  if (binding.provider !== 'ollama' && !key)
    throw Error('Save a provider credential and authorize model requests first')
  const response = await fetch(endpoints[binding.provider], {
    method: 'POST',
    redirect: 'error',
    headers,
    body: JSON.stringify(data),
    signal: signal ?? AbortSignal.timeout(providerRequestTimeout(binding.provider)),
  }).catch(error => { throw lostConnection(error) })
  const content = await response.text().catch(error => { throw lostConnection(error) })
  if (!response.ok) throw rejectedReply(content, response.status, response.headers, binding.provider)
  if (
    key &&
    [key, Buffer.from(key).toString('base64')].some((value) =>
      content.includes(value),
    )
  )
    throw Error('Provider output withheld')
  return {
    content,
    type: response.headers.get('content-type') ?? 'text/event-stream',
  }
}

export async function ollamaCatalogRequest(path: string, model?: string, signal?: AbortSignal) {
  const res = await fetch(ollamaOrigin + '/api/' + path, {
    method: model ? 'POST' : 'GET',
    ...(model
      ? {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model }),
        }
      : {}),
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(3500)]) : AbortSignal.timeout(3500),
  })
  if (!res.ok) throw Error('Ollama model information unavailable')
  return res.json()
}
// Ollama's model metadata reports its supported maximum. A loaded model or
// explicit Modelfile setting can have a smaller effective context.
export async function localModelCapabilities(model: string) {
  const [info, running] = await Promise.all([
    ollamaCatalogRequest('show', model),
    ollamaCatalogRequest('ps').catch(() => undefined),
  ])
  const positive = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value : undefined
  const maximum = Object.entries(info.model_info ?? {}).find(([key]) => key.endsWith('.context_length'))?.[1]
  const configured = typeof info.parameters === 'string'
    ? /^num_ctx\s+(\d+)\s*$/m.exec(info.parameters)?.[1] : undefined
  const active = running?.models?.find((entry: { name?: string; model?: string }) =>
    entry.name === model || entry.model === model)?.context_length
  const contextWindow = positive(active) ?? positive(Number(configured)) ?? Math.min(8192, positive(maximum) ?? 8192)
  const capabilities: unknown[] = Array.isArray(info.capabilities) ? info.capabilities : []
  return { contextWindow: Math.min(contextWindow, positive(maximum) ?? contextWindow),
    reasoning: capabilities.includes('thinking'), vision: capabilities.includes('vision') }
}

export async function localChatModels() {
  const { models } = await ollamaCatalogRequest('tags')
  if (!Array.isArray(models)) throw Error('Ollama model list unavailable')
  const results = await Promise.all(
    models.map(async ({ name }: { name: string }) => {
      if (typeof name !== 'string' || !/^[\w.:/-]{1,120}$/.test(name))
        return null
      const info = await ollamaCatalogRequest('show', name)
      if (!info.capabilities?.includes('completion')) return null
      return { id: name, name, detail: info.details?.parameter_size ?? '' }
    }),
  )
  return results.filter((m) => m !== null)
}

export async function requireLocalVision(model: string) {
  const info = await ollamaCatalogRequest('show', model)
  if (!info.capabilities?.includes('vision'))
    throw Error('This local model does not accept images. Choose an image-capable model in this chat and retry the message.')
}

export async function checkBinding(
  binding: { provider: string; model: string },
  key: string,
) {
  const model = encodeURIComponent(binding.model),
    provider = binding.provider
  const headers: Record<string, string> = {}
  let url: string
  if (provider === 'ollama' || provider === 'codex-local') {
    const models = await localChatModels()
    if (!models.some((m) => m.id === binding.model))
      throw Error('Model unavailable in local Ollama')
    return true
  }
  if (provider === 'openrouter') {
    url = 'https://openrouter.ai/api/v1/key'
    headers.authorization = 'Bearer ' + key
  } else if (provider === 'vercel-token-pass') {
    if (!isTokenPassModel(binding.model)) throw Error('This model is outside the Token Pass catalog.')
    url = 'https://ai-gateway.vercel.sh/v1/credits'
    headers.authorization = 'Bearer ' + key
  } else if (provider === 'openai') {
    url = 'https://api.openai.com/v1/models/' + model
    headers.authorization = 'Bearer ' + key
  } else if (provider === 'anthropic') {
    url = 'https://api.anthropic.com/v1/models/' + model
    headers['x-api-key'] = key
    headers['anthropic-version'] = '2023-06-01'
  } else throw Error('Unsupported provider')
  const res = await fetch(url, {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) {
    throw Error(providerError(await res.text(), res.status))
  }
  await res.body?.cancel()
  return true
}
