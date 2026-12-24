import { addTokens, carryUsage, normalizeUsage, streamedCost, type Tokens } from './model-usage.ts'
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import {
  InMemoryCredentialStore,
  InMemoryModelsStore,
} from '@earendil-works/pi-ai'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { providerError } from './provider-errors.ts'
import type { Binding } from './providers.ts'
import { catalogModel, catalogProvider, isTokenPassModel } from './token-pass.ts'
import { lightOutputLimit, localModelCapabilities, managedOutputLimit, piReasoningEfforts, providerRequestTimeout, readModelRequest, requireLocalVision } from './providers.ts'
import type { ChatImage } from './chat-uploads.ts'
import { isZaiCodingPlanModel, matchesZaiEnrollment, type ZaiCredentialVersion, type ZaiEnrollmentEvidence, zaiCodingPlanProvider, zaiPiProvider } from './zai-coding-plan.ts'
type InternalPiInput = {
  dir: string
  cwd?: string
  file?: string
  // Z.ai is internal-only until credential enrollment and ingress are gated.
  binding: Binding | (Omit<Binding, 'provider'> & { provider: typeof zaiCodingPlanProvider })
  // Host-provided metadata only. Never accept this callback from a client.
  // The eventual broker must also enforce the version at credential use.
  zaiEnrollment?: () => { actual: ZaiCredentialVersion; verified?: ZaiEnrollmentEvidence } | undefined
  instructions: string
  prompt: string
  images?: ChatImage[]
  tools?: ToolDefinition[]
  light?: boolean
  request: (body: string) => Promise<{ content: string; type: string }>
  signal?: AbortSignal
  opened?: (file: string, id: string) => void
}
export type PiInput = Omit<InternalPiInput, 'binding' | 'zaiEnrollment'> & { binding: Binding }

export function runPi(input: PiInput) {
  return runManagedPi(input)
}

// Deliberately separate from Engine.runModel and the public binding schema.
export function runZaiCodingPlanPi(input: InternalPiInput & {
  binding: Omit<Binding, 'provider'> & { provider: typeof zaiCodingPlanProvider }
}) {
  return runManagedPi(input)
}

async function runManagedPi(input: InternalPiInput) {
  const { dir, cwd = dir, binding } = input
  if (binding.provider === zaiCodingPlanProvider && !isZaiCodingPlanModel(binding.model))
    throw Error('Model is not supported on the Z.ai Personal Coding Plan route')
  function requireEnrollment() {
    if (binding.provider !== zaiCodingPlanProvider) return
    const enrollment = input.zaiEnrollment?.()
    if (!enrollment || !matchesZaiEnrollment(enrollment.actual, enrollment.verified))
      throw Error('Verified Personal Coding Plan enrollment required')
  }
  requireEnrollment()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const token = randomUUID()
  const suffix = {
    openai: '/responses',
    anthropic: '/v1/messages',
    openrouter: '/chat/completions',
    'vercel-token-pass': '/chat/completions',
    [zaiCodingPlanProvider]: '/chat/completions',
    ollama: '/chat/completions',
  }[binding.provider]
  let failure = ''
  let reported: number | undefined
  const server = createServer(async (req, res) => {
    if (
      req.method !== 'POST' ||
      req.url?.split('?')[0] !== '/' + token + suffix
    ) {
      res.writeHead(403).end()
      return
    }
    try {
      const body = await readModelRequest(req, 2097152)
      input.signal?.throwIfAborted()
      requireEnrollment()
      const reply = await input.request(body)
      const cost = binding.provider === 'openrouter' ? streamedCost(reply.content) : undefined
      if (cost !== undefined) reported = (reported ?? 0) + cost
      res.writeHead(200, { 'content-type': reply.type }).end(reply.content)
    } catch (e) {
      failure = e instanceof Error ? e.message : 'Provider unavailable'
      res.writeHead(400).end('Provider request declined')
    }
  })
  await new Promise<void>((ok, bad) =>
    server.once('error', bad).listen(0, '127.0.0.1', ok),
  )
  let session:
    Awaited<ReturnType<typeof createAgentSession>>['session'] | undefined
  const abort = () => {
    void session?.abort()
  }
  try {
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsStore: new InMemoryModelsStore(),
      modelsPath: null,
      allowModelNetwork: false,
    })
    const baseUrl =
      'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/' + token
    if (binding.provider === 'vercel-token-pass' && !isTokenPassModel(binding.model)) throw Error('This model is outside the Token Pass catalog.')
    const existing = binding.provider === zaiCodingPlanProvider
      ? runtime.getModel(zaiPiProvider, binding.model)
      : runtime.getModel(catalogProvider(binding.provider), catalogModel(binding.provider, binding.model))
    const local = binding.provider === 'ollama'
      ? await localModelCapabilities(binding.model).catch(() => undefined) : undefined
    if (!existing && binding.provider !== 'ollama')
      throw Error('Unknown model in the pinned Pi catalog')
    if (input.images?.length) {
      if (binding.provider === 'ollama') {
        if (!local?.vision) await requireLocalVision(binding.model)
      } else if (!existing?.input.includes('image'))
        throw Error('This model does not accept images. Choose an image-capable model in this chat and retry the message.')
    }
    const route = 'wolfpack-' + binding.provider
    const contextWindow = local?.contextWindow ?? existing?.contextWindow ?? 8192
    const reasoning = local?.reasoning ?? existing?.reasoning ?? false
    const maxTokens = Math.min(input.light ? lightOutputLimit : managedOutputLimit,
      existing?.maxTokens ?? Math.max(2048, Math.floor(contextWindow / 2)))
    const preferred = piReasoningEfforts.find(level => level === binding.effort) ?? (input.light ? 'low' : 'medium')
    const levels = [preferred, 'low', 'medium', 'high', 'xhigh', 'max', 'minimal'] as const
    const thinkingLevel = reasoning
      ? levels.find(level => existing?.thinkingLevelMap?.[level] !== null)
      : undefined
    runtime.registerProvider(route, {
      baseUrl,
      apiKey: 'wolfpack-broker',
      api:
        (binding.provider === 'openrouter' || binding.provider === 'vercel-token-pass')
          ? 'openai-completions'
          : (existing?.api ?? 'openai-completions'),
      models: [
        {
          id: binding.model,
          name: binding.model,
          baseUrl,
          input: binding.provider === 'ollama' ? ['text', 'image'] : existing!.input,
          reasoning,
          contextWindow,
          maxTokens,
          ...(existing?.thinkingLevelMap && { thinkingLevelMap: existing.thinkingLevelMap }),
          ...(existing?.promptCache && { promptCache: existing.promptCache }),
          ...(existing?.compat && { compat: existing.compat }),
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        },
      ],
    })
    const model = runtime.getModel(route, binding.model)!
    if (model.baseUrl !== baseUrl) throw Error('Unbrokered model endpoint')
    const settings = SettingsManager.inMemory({
      retry: { enabled: false, provider: { maxRetries: 0, timeoutMs: (binding.provider === zaiCodingPlanProvider ? 90_000 : providerRequestTimeout(binding.provider)) + 10_000 } },
      compaction: { enabled: !!(existing || local), reserveTokens: Math.min(maxTokens, Math.floor(contextWindow / 4)),
        keepRecentTokens: Math.min(12_000, Math.floor(contextWindow / 2)) },
      cacheWarming: 'off',
    } as any)
    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: dir,
      settingsManager: settings,
      noExtensions: true,
      disabledBuiltinExtensions: ['mcp', 'codemode'],
      noSkills: true,
      noContextFiles: true,
      noPromptTemplates: true,
      noThemes: true,
      systemPromptOverride: () => input.instructions,
      appendSystemPromptOverride: () => [],
    })
    await loader.reload()
    if (input.file && !existsSync(input.file))
      throw Error('Native checkpoint unavailable')
    const manager = input.file
      ? SessionManager.open(input.file)
      : SessionManager.create(cwd, join(dir, 'sessions'))
    const names = (input.tools ?? []).map((tool) => tool.name)
    ;({ session } = await createAgentSession({
      cwd,
      agentDir: dir,
      modelRuntime: runtime,
      model,
      resourceLoader: loader,
      settingsManager: settings,
      sessionManager: manager,
      thinkingLevel: thinkingLevel ?? 'off',
      tools: names,
      customTools: input.tools ?? [],
    }))
    if (session.getActiveToolNames().some((name) => !names.includes(name)))
      throw Error('Unsafe active tool set')
    await session.setModel(model, { persist: false })
    session.setThinkingLevel(thinkingLevel ?? 'off', { persist: false })
    input.opened?.(manager.getSessionFile()!, manager.getSessionId())
    input.signal?.addEventListener('abort', abort, { once: true })
    input.signal?.throwIfAborted()
    const active = session
    async function answer(prompt: string) {
      await active.prompt(prompt, { expandPromptTemplates: false, images: input.images })
      input.signal?.throwIfAborted()
      const message = active.messages
        .filter((m) => m.role === 'assistant')
        .at(-1)
      if (
        !message ||
        message.stopReason === 'error' ||
        message.stopReason === 'aborted'
      )
        throw Error(failure || providerError(message?.errorMessage))
      return message.content
        .filter((x) => x.type === 'text')
        .map((x) => x.text)
        .join('\n')
    }
    let usage: Tokens | undefined
    // Compaction can replace earlier messages during this call. Count emitted
    // model results and summary requests instead of slicing the final context.
    const unsubscribe = active.subscribe(event => {
      if (event.type === 'message_end' && event.message.role === 'assistant')
        usage = addTokens(usage, normalizeUsage(event.message.usage))
      if (event.type === 'compaction_end' && event.result?.usage)
        usage = addTokens(usage, normalizeUsage(event.result.usage))
    })
    try {
      const text = await answer(input.prompt)
      return {
        text,
        usage: usage && reported !== undefined ? { ...usage, cost: reported } : usage,
        file: manager.getSessionFile()!,
        id: manager.getSessionId(),
        leaf: manager.getLeafId(),
      }
    } catch (error) {
      throw carryUsage(error, usage && reported !== undefined ? { ...usage, cost: reported } : usage)
    } finally { unsubscribe() }
  } finally {
    input.signal?.removeEventListener('abort', abort)
    session?.dispose()
    server.closeAllConnections()
    server.close()
  }
}
