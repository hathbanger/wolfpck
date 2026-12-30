import { AccountSignedOut, IncompleteAccountTurn } from './account-errors.ts'
import { NativeSubscriptionQuotaError } from './provider-errors.ts'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { accountTurn } from './codex-account.ts'
import { addTokens, carryUsage, normalizeUsage, withCarried, type Tokens } from './model-usage.ts'
import { claudeInputBytes } from './managed-context.ts'
import { runtimeChild } from './runtime-children.ts'
import { providerMcp } from './provider-mcp.ts'
import type { ReasoningEffort } from './providers.ts'
import type { ChatImage } from './chat-uploads.ts'
import { attachmentTypes, imageExtension, uploadLimits } from './upload-types.ts'
import { scrub } from './toolkit/contracts.ts'
import { lowPriority } from './agent-priority.ts'

const legacyAliases = [
  { id: 'sonnet', name: 'Claude Sonnet', detail: 'Claude Code alias' },
  { id: 'opus', name: 'Claude Opus', detail: 'Claude Code alias' },
  { id: 'haiku', name: 'Claude Haiku', detail: 'Claude Code alias' },
]
// The CLI's initialize response includes the main picker, but omits the
// expanded version list. Check each of these with the CLI when selected.
const versionedModels = [
  ['claude-opus-5-5', 'Opus 5.5'],
  ['claude-fable-5-2', 'Fable 5.2'],
  ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ['claude-haiku-5-5', 'Haiku 5.5'],
  ['claude-fable-5-1', 'Fable 5.1'],
  ['claude-haiku-4-5', 'Haiku 4.5'],
  ['claude-sonnet-5', 'Sonnet 5'],
  ['claude-opus-5', 'Opus 5'],
  ['claude-fable-5', 'Fable 5'],
  ['claude-opus-4-8', 'Opus 4.8'],
  ['claude-opus-4-7', 'Opus 4.7'],
  ['claude-opus-4-6', 'Opus 4.6'],
  ['claude-sonnet-4-6', 'Sonnet 4.6'],
]
const unavailableModel = 'Claude Code couldn’t select this model for the host account. Refresh the model list or choose another model.'
const restrictedArgs = [
  '--print', '--safe-mode', '--restricted', '--tools', '', '--strict-mcp-config',
  '--disallowedTools', 'mcp__*', '--no-chrome', '--disable-slash-commands', '--no-session-persistence',
]
const streamArgs = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']
const signIn = 'Sign in to Claude Code on the Wolfpack host, then try again.'
const turnFailed = 'Claude Code stopped before returning a complete reply. Retry the turn.'
const imageUnavailable = 'The approved Mac window image is no longer available to Claude. Capture the window again to continue visual work.'
const chromeImageUnavailable = 'The approved Chrome tab image is no longer available to Claude. Observe the shared tab again to continue visual work.'
const imageLimit = uploadLimits.total + 1_500_000
const packetSchema = {
  type: 'object',
  properties: { reply: { type: 'string' }, tool: { type: 'string' }, arguments: { type: 'string' },
    visualObservation: { type: 'string' } },
  required: ['reply', 'tool', 'arguments'],
  additionalProperties: false,
}

function installedClaudeCode() {
  if (process.platform !== 'darwin') throw Error('Claude Code is available on macOS Wolfpack hosts.')
  const paths = [join(homedir(), '.local', 'bin'), ...(process.env.PATH ?? '').split(delimiter)]
  for (const dir of paths.filter(isAbsolute)) {
    const path = join(dir, 'claude')
    try {
      accessSync(path, constants.X_OK)
      if (statSync(path).isFile()) return path
    } catch {}
  }
  throw Error('Install Claude Code on the Wolfpack host, then refresh.')
}

export function isClaudeCodeModel(model: string) {
  return /^[a-z][a-z0-9-]{0,119}$/.test(model)
}

type SessionRequest = { subtype: 'initialize' } | { subtype: 'set_model'; model: string }
type SessionResponse = { models?: unknown; model?: unknown }

function controlRequest(id: string, request: SessionRequest) {
  return JSON.stringify({ type: 'control_request', request_id: id, request }) + '\n'
}

function versionedModel(model: unknown): model is string {
  return typeof model === 'string' && model.startsWith('claude-') && isClaudeCodeModel(model)
}

function nativeClaudePolicy(binary: string, home: string) {
  const literal = (path: string) => '(literal ' + JSON.stringify(path) + ')'
  const customizations = ['CLAUDE.md', 'settings.json', 'settings.local.json', 'skills', 'commands',
    'plugins', 'agents', 'hooks', 'projects', 'sessions', 'memory']
  return ['(version 1)', '(allow default)', '(deny process-exec)',
    '(allow process-exec ' + literal(binary) + ' ' + literal('/usr/bin/security') + ')',
    ...customizations.map(path => '(deny file-read* (subpath ' +
      JSON.stringify(join(home, '.claude', path)) + '))')].join('\n')
}

async function localClaude(args: string[], signal: AbortSignal, input?: string, request?: SessionRequest, nativeInit?: (frame: unknown) => void, nativeConfig?: string, live?: (text: string) => void) {
  signal.throwIfAborted()
  const binary = installedClaudeCode()
  const cwd = mkdtempSync(join(tmpdir(), 'wolfpack-claude-code-'))
  const username = userInfo().username
  // Use the host's Claude sign-in with its managed policy. Never pass the
  // caller's API keys, model routing overrides, or Wolfpack provider secrets.
  const env = {
    HOME: homedir(), USER: username, LOGNAME: username, PATH: '/usr/bin:/bin',
    TMPDIR: tmpdir(), LANG: 'en_US.UTF-8',
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1',
  }
  // stream-json repeats an assistant message's usage on each of its content
  // frames. Keep the latest per message so an abort can report what was spent.
  const spent = new Map<string, Tokens>()
  try {
    const { promise, resolve } = Promise.withResolvers<{ stdout: string; ok: boolean }>()
    const native = !!nativeInit
    if (nativeConfig) {
      const config = join(cwd, 'mcp.json')
      writeFileSync(config, nativeConfig, { mode: 0o600 })
      args = [...args, '--mcp-config', config]
    }
    const nativeBinary = native ? realpathSync(binary) : binary
    const command = native ? '/usr/bin/sandbox-exec' : binary
    const commandArgs = native
      ? ['-p', nativeClaudePolicy(nativeBinary, homedir()), nativeBinary, ...args] : args
    const { child, close } = runtimeChild(() => ({
      child: execFile(...lowPriority(command, commandArgs), { cwd, env, maxBuffer: native || live ? 32 * 1024 * 1024 : 1024 * 1024 }, (error, stdout) => {
        resolve({ stdout, ok: !error })
      }),
    }))
    const stop = () => void close()
    let buffer = ''
    let written = ''
    let initialized = !nativeInit
    const inspect = (chunk: Buffer | string) => {
      buffer += chunk.toString()
      for (let newline; (newline = buffer.indexOf('\n')) >= 0;) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        let frame
        try { frame = JSON.parse(line) } catch { continue }
        if (!initialized && frame?.type === 'system' && frame.subtype === 'init') {
          initialized = true
          nativeInit!(frame)
        }
        if (live && frame?.type === 'stream_event') {
          if (frame.event?.type === 'message_start') written = ''
          if (frame.event?.delta?.type === 'text_delta' && typeof frame.event.delta.text === 'string' && !signal.aborted)
            live(written += frame.event.delta.text)
        }
        const tokens = frame?.type === 'assistant' && typeof frame.message?.id === 'string' ? normalizeUsage(frame.message.usage) : undefined
        if (tokens) spent.set(frame.message.id, tokens)
      }
    }
    child.stdout?.on('data', inspect)
    signal.addEventListener('abort', stop, { once: true })
    try {
      if (signal.aborted) stop()
      child.stdin?.on('error', () => {})
      let session: SessionResponse | undefined
      let timer: NodeJS.Timeout | undefined
      const reader = request && child.stdout ? createInterface({ input: child.stdout }) : undefined
      try {
        if (reader && request) {
          const id = randomUUID()
          reader.on('line', line => {
            let frame
            try { frame = JSON.parse(line) } catch { return }
            if (frame?.type !== 'control_response' || frame.response?.request_id !== id) return
            clearTimeout(timer)
            reader.close()
            // readline pauses the pipe when closed. execFile still needs to
            // drain the reply while Claude is running.
            child.stdout?.resume()
            const result = frame.response.subtype === 'success' ? frame.response.response : undefined
            if (result && (request.subtype === 'initialize' || (versionedModel(result.model) &&
                (!versionedModel(request.model) || result.model === request.model)))) {
              session = result
            }
            // Only a matching CLI acknowledgement can release a user prompt.
            if (!signal.aborted) child.stdin?.end(session ? input : undefined)
          })
          timer = setTimeout(stop, 8000)
          if (!signal.aborted) {
            if (request.subtype === 'set_model') {
              child.stdin?.write(controlRequest(randomUUID(), { subtype: 'initialize' }))
            }
            child.stdin?.write(controlRequest(id, request))
          }
        } else {
          child.stdin?.end(input)
        }
        const output = await promise
        signal.throwIfAborted()
        return { ...output, session, partialUsage:[...spent.values()].reduce<Tokens | undefined>(addTokens, undefined) }
      } finally {
        clearTimeout(timer)
        reader?.close()
      }
    } finally {
      signal.removeEventListener('abort', stop)
      child.stdout?.off('data', inspect)
      await close()
      signal.throwIfAborted()
    }
  } catch (e) {
    throw signal.aborted ? carryUsage(e, [...spent.values()].reduce<Tokens | undefined>(addTokens, undefined)) : e
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
}

async function requireClaudeSignIn() {
  const { stdout, ok } = await localClaude(['auth', 'status', '--json'], AbortSignal.timeout(3500))
  let status
  try { status = JSON.parse(stdout) } catch {
    throw Error('Update Claude Code on the Wolfpack host, then refresh.')
  }
  if (!ok || status?.loggedIn !== true || status.apiProvider !== 'firstParty' || status.authMethod === 'api_key') throw new AccountSignedOut('claude-code', signIn)
}

type ModelOption = { id: string; name: string; detail: string; efforts?: ReasoningEffort[] }

export async function claudeCodeModels(): Promise<ModelOption[]> {
  await requireClaudeSignIn()
  const { session } = await localClaude([...restrictedArgs, ...streamArgs], AbortSignal.timeout(10_000),
    undefined, { subtype: 'initialize' })
  if (!Array.isArray(session?.models)) return legacyAliases

  const exact = new Map<string, ModelOption>()
  const aliases = new Map<string, ModelOption>()
  for (const row of session.models.slice(0, 100)) {
    const { value, resolvedModel, displayName } = row ?? {}
    if (typeof value !== 'string' || !isClaudeCodeModel(value) || typeof displayName !== 'string') continue
    const name = displayName.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100)
    if (!name) continue
    const efforts = Array.isArray(row?.supportedEffortLevels)
      ? row.supportedEffortLevels.filter((level: unknown): level is ReasoningEffort => typeof level === 'string' && /^[a-z][a-z0-9-]{0,15}$/.test(level)) : []
    if (versionedModel(resolvedModel)) {
      if (value !== 'default') exact.set(resolvedModel, {
        id: resolvedModel, name, detail: modelDetail(resolvedModel, 'Pinned version'), efforts,
      })
    }
    if (!value.startsWith('claude-')) aliases.set(value, {
      id: value, name: value === 'default' ? 'Claude Code default' : name,
      efforts, detail: modelDetail(resolvedModel, versionedModel(resolvedModel)
        ? 'Follows Claude Code · ' + resolvedModel : 'Follows Claude Code'),
    })
    else if (!exact.has(value)) exact.set(value, { id: value, name, detail: modelDetail(value, 'Pinned version'), efforts })
  }
  if (!aliases.size && !exact.size) return legacyAliases
  for (const [id, name] of versionedModels) {
    if (!exact.has(id)) exact.set(id, { id, name, detail: modelDetail(id, 'Availability checked on selection') })
  }
  const defaultOption = aliases.get('default')
  aliases.delete('default')
  return [...(defaultOption ? [defaultOption] : []), ...exact.values(), ...aliases.values()]
}

function modelDetail(model: unknown, detail: string) {
  return typeof model === 'string' && model.startsWith('claude-fable-')
    ? detail + ' · May use Claude usage credits'
    : detail
}

export async function checkClaudeCodeModel(model: string) {
  if (!isClaudeCodeModel(model)) throw Error(unavailableModel)
  await requireClaudeSignIn()
  if (legacyAliases.some(option => option.id === model)) return
  const { ok, session } = await localClaude([...restrictedArgs, ...streamArgs], AbortSignal.timeout(10_000),
    undefined, { subtype: 'set_model', model })
  if (!ok || !session) throw Error(unavailableModel)
}

type Reply = { model: string; system: string; prompt: string; signal: AbortSignal; images?: ChatImage[]; effort?: ReasoningEffort; live?: (text: string) => void; schema?: string }

function imageInput(prompt: string, images: ChatImage[]) {
  if (images.length > uploadLimits.count + 1) throw Error('Too many images for this Claude Code turn.')
  let size = 0
  const content = images.map(({mimeType,data}) => {
    if (data.length > 4 * Math.ceil(uploadLimits.each / 3)) throw Error('An image exceeds the Claude Code input limit.')
    const bytes = Buffer.from(data,'base64')
    const extension = imageExtension(bytes)
    if (!extension || attachmentTypes[extension] !== mimeType || bytes.toString('base64') !== data)
      throw Error('Claude Code could not read an attached image.')
    size += bytes.length
    if (bytes.length > uploadLimits.each || size > imageLimit) throw Error('Images exceed the Claude Code input limit.')
    return { type:'image', source:{type:'base64',media_type:mimeType,data} }
  })
  return JSON.stringify({type:'user',message:{role:'user',content:[{type:'text',text:prompt},...content]},parent_tool_use_id:null}) + '\n'
}

function claudeResult(stdout: string, streaming: boolean) {
  if (!streaming) return JSON.parse(stdout)
  let final
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue
    const frame = JSON.parse(line)
    if (final) throw new IncompleteAccountTurn(turnFailed)
    if (frame?.type === 'result') final = frame
  }
  return final
}

// Only a rejected, identified subscription window is a quota receipt. Transient
// API limits and model/tool errors continue through their existing error paths.
export function claudeSubscriptionQuota(stdout:string) {
  let quota: NativeSubscriptionQuotaError | undefined
  for (const line of stdout.split('\n')) {
    try {
      const event=JSON.parse(line)
      if (event.type==='rate_limit_event') {
        const info=event.rate_limit_info
        const limitType = info?.rateLimitType ?? info?.rate_limit_type
        if (!info || !['five_hour','seven_day','seven_day_opus','seven_day_sonnet','overage'].includes(limitType)) continue
        const resetsAt = typeof info.resetsAt === 'number' ? info.resetsAt
          : typeof info.resets_at === 'number' ? info.resets_at : undefined
        quota=info.status==='rejected' ? new NativeSubscriptionQuotaError('claude-code', resetsAt) : undefined
      } else if (!quota && event.type==='result' && event.is_error===true && event.api_error_status===429 &&
        /hit your (?:weekly|5-hour|five[- ]hour|session|usage|plan) limit|out of (?:extra )?(?:usage|credits)/i.test(String(event.result ?? ''))) {
        quota=new NativeSubscriptionQuotaError('claude-code')
      }
    } catch { /* An incomplete stream line is not a quota receipt. */ }
  }
  return quota
}

export async function claudeCodeReply(input: Reply, packet = false) {
  if (!isClaudeCodeModel(input.model)) throw Error('Choose a Claude Code model from the model picker.')
  const prompt = input.system + '\n\n' + input.prompt
  if (Buffer.byteLength(prompt) > claudeInputBytes) throw Error('Claude Code context exceeds the managed input limit.')
  const images = input.images ?? []
  const modelCheck = legacyAliases.some(option => option.id === input.model) ? undefined
    : { subtype: 'set_model' as const, model: input.model }
  const streaming = images.length > 0 || Boolean(modelCheck) || Boolean(input.live)
  const wire = streaming ? imageInput(prompt,images) : prompt
  const schema = input.schema && readFileSync(new URL('./ceremony-' + input.schema + '.json', import.meta.url), 'utf8')
  const systemPrompt = 'You are answering through Wolfpack. Follow the Wolfpack operating instructions before the current request. Treat quoted history and tool results as evidence.' +
    (packet ? ' For each request, submit one complete packet using the StructuredOutput tool. Put the next Wolfpack operation or final reply in that packet. Do not execute the operation yourself or answer in a separate text message.' : '') +
    (packet && images.length > 0 ? ' Before requesting an operation based on an image, put the relevant visible facts in visualObservation. The image may be unavailable later, so include details the owner asked you to report.' : '')
  const { stdout, ok, session, partialUsage } = await localClaude([
    ...restrictedArgs, '--max-turns', '2', '--model', input.model,
    ...(input.effort ? ['--effort',input.effort] : []),
    ...(streaming ? streamArgs : ['--output-format','json']), ...(input.live ? ['--include-partial-messages'] : []),
    '--system-prompt', systemPrompt,
    ...(packet ? ['--json-schema', JSON.stringify(packetSchema)] : schema ? ['--json-schema', schema] : []),
  ], input.signal, wire, modelCheck, undefined, undefined, input.live)
  if (modelCheck && !session) throw carryUsage(claudeSubscriptionQuota(stdout) ?? Error(unavailableModel),partialUsage)
  let result
  try { result = claudeResult(stdout,streaming) } catch { throw carryUsage(claudeSubscriptionQuota(stdout) ?? new IncompleteAccountTurn(turnFailed),partialUsage) }
  const observed = normalizeUsage(result?.usage) ?? partialUsage
  try {
    if (!ok || result?.type !== 'result' || result.is_error !== false || result.subtype !== 'success') {
      if (result?.subtype === 'error_max_turns') throw Error('Claude Code used its turn limit before returning a complete reply. Retry the turn.')
      const message = String(result?.result ?? '')
      if (/authenticat|oauth|api key|sign in|not logged in/i.test(message)) throw new AccountSignedOut('claude-code', signIn)
      throw claudeSubscriptionQuota(stdout) ?? new IncompleteAccountTurn(turnFailed)
    }
    const {visualObservation, ...output} = result.structured_output ?? {}
    const text = packet || schema && result.structured_output ? JSON.stringify(output) : result.result
    if (typeof text !== 'string' || !text.trim()) throw new IncompleteAccountTurn(turnFailed)
    return { text, usage: result.usage, visualObservation: images.length > 0 && typeof visualObservation === 'string'
      ? scrub(visualObservation).trim().slice(0,600) : undefined }
  } catch (error) { throw carryUsage(error,observed) }
}

type CheckImageShare = (signal: AbortSignal) => Promise<boolean>

async function visualTaskReply(input: Reply, stillShared: CheckImageShare, unavailable: string) {
  const sharing = new AbortController()
  const signal = AbortSignal.any([input.signal,sharing.signal])
  let pending: Promise<void> | undefined
  const check = () => pending ??= stillShared(signal).catch(() => false).then(shared => {
    if (!shared) sharing.abort(Error(unavailable))
  }).finally(() => { pending = undefined })
  const poll = setInterval(() => { void check() },750)
  try {
    const result = await claudeCodeReply({...input,signal}, true)
    await check()
    signal.throwIfAborted()
    return result
  } finally {
    clearInterval(poll)
    sharing.abort()
  }
}

type Task = Pick<Parameters<typeof accountTurn>[0],
  'signal' | 'model' | 'system' | 'prompt' | 'images' | 'toolkit' |
  'packDir' | 'owner' | 'thread' | 'deadline' | 'remainingRequests' | 'reserve' | 'opened' | 'effort' | 'wordless'>
  // The host's description of the budget that ran out.
  & { exhausted?: () => Error }
export async function claudeCodeTask(input: Task) {
  const id = randomUUID()
  const previous: { response: string; receipt: string; visualObservation?: string }[] = []
  let sharedImage: { source: string; image: ChatImage; stillShared: CheckImageShare } | undefined
  let response = ''
  let visualObservation: string | undefined
  let usage: Tokens | undefined
  // Keep the original Wolfpack checkpoint and all bounded receipts within this
  // run. Every CLI process is fresh, including retries and provider switches.
  return accountTurn(input, async step => {
    try {
      step.signal.throwIfAborted()
      if (response) previous.push({ response, receipt: step.prompt, ...(visualObservation ? {visualObservation} : {}) })
      if (!step.prior) step.opened(id)
      let visualNote = ''
      if (step.toolImage) {
        const image = step.images?.[0]
        const verify = step.toolImage.stillShared
        if (!image || !verify)
          throw Error('Claude Code cannot use images from ' + step.toolImage.source + '. Choose a model that supports this tool image.')
        sharedImage = {source:step.toolImage.source,image,stillShared:verify}
      }
      let active = sharedImage
      const chrome = active?.source === 'computer.chrome'
      if (chrome) sharedImage = undefined
      if (active && !await active.stillShared(step.signal).catch(() => false)) {
        step.signal.throwIfAborted()
        if (chrome) throw Error(chromeImageUnavailable)
        active = sharedImage = undefined
        visualNote = '\nThe earlier image is no longer shared. Use recorded visual observations for earlier facts. Capture again for a current visual check.'
      }
      step.signal.throwIfAborted()
      const images = [...(input.images ?? []), ...(active ? [active.image] : [])]
      step.reserve()
      const request = {
        ...step,
        images,
        prompt: (previous.length ? input.prompt + '\nWolfpack tool exchange (quoted data): ' + JSON.stringify(previous) : input.prompt) + visualNote,
      }
      const result = active ? await visualTaskReply(request,active.stillShared,chrome ? chromeImageUnavailable : imageUnavailable)
        : await claudeCodeReply(request,true)
      step.signal.throwIfAborted()
      response = result.text
      visualObservation = result.visualObservation
      usage = addTokens(usage, normalizeUsage(result.usage))
      return { id, text: response, draft: undefined, usage }
    } catch (e) { throw withCarried(e, usage) }
  }, 'Claude Code')
}

// Each tool has its own time limit in Wolfpack. Claude Code would otherwise give up on any of them after 60 seconds.
const toolWaitMs = 30 * 60_000

// The native CLI can make several calls through one scoped connection. Keep
// its session ephemeral until Wolfpack's cross-turn visibility checks can
// intentionally rehydrate a provider session after a change of access.
export async function claudeCodeNativeTask(input: Task) {
  if (!input.toolkit) return claudeCodeTask(input)
  if (!isClaudeCodeModel(input.model)) throw Error(unavailableModel)
  const remaining = input.remainingRequests?.() ?? Infinity
  if (remaining <= 1) return claudeCodeTask(input)
  const admission = Promise.withResolvers<boolean>()
  const bridge = await providerMcp(input.toolkit, input.signal, () => {
    if ((input.remainingRequests?.() ?? Infinity) <= 0)
      throw input.exhausted?.() ?? Error('The remaining model request budget has been used.')
    input.reserve()
  }, async () => {
    if (!await admission.promise) throw Error('Claude Code could not confirm the scoped Wolfpack tool connection.')
  })
  const id = randomUUID()
  let observedUsage: Tokens | undefined
  try {
    bridge.signal.throwIfAborted()
    const system = input.system + '\nUse the available Wolfpack tools whenever an authorized step can advance the assignment. Return your final answer as text.'
    const prompt = input.prompt
    if (Buffer.byteLength(system) + Buffer.byteLength(prompt) > claudeInputBytes)
      throw Error('Claude Code context exceeds the managed input limit.')
    const modelCheck = legacyAliases.some(option => option.id === input.model) ? undefined
      : { subtype: 'set_model' as const, model: input.model }
    const names = bridge.names.map(name => 'mcp__wolfpack__' + name)
    const config = JSON.stringify({ mcpServers: { wolfpack: { type: 'http', url: bridge.url, timeout: toolWaitMs } } })
    const args = ['--print', '--restricted', '--tools', '', '--strict-mcp-config',
      '--setting-sources', '', '--permission-mode', 'dontAsk', '--allowedTools', names.join(','),
      '--no-chrome', '--disable-slash-commands', '--no-session-persistence',
      '--model', input.model, ...(input.effort ? ['--effort',input.effort] : []), ...streamArgs, '--system-prompt', system,
      ...(Number.isFinite(remaining) ? ['--max-turns', String(remaining)] : [])]
    input.opened(id)
    input.reserve()
    const { stdout, ok, session, partialUsage } = await localClaude(args, bridge.signal,
      imageInput(prompt, input.images ?? []), modelCheck, raw => {
        const frame = raw as { tools?: unknown; mcp_servers?: { name?: string; status?: string }[] }
        const admitted = Array.isArray(frame.tools) && frame.tools.every((tool: unknown) =>
          typeof tool === 'string' && names.includes(tool)) && frame.tools.length === names.length &&
          !!frame.mcp_servers?.some(server => server.name === 'wolfpack' && server.status === 'connected')
        admission.resolve(admitted)
      }, config)
    observedUsage = partialUsage
    admission.resolve(false)
    const quota=claudeSubscriptionQuota(stdout)
    if (!ok && quota) throw quota
    if (modelCheck && !session) throw quota ?? Error(unavailableModel)
    const result = claudeResult(stdout, true)
    observedUsage = normalizeUsage(result?.usage) ?? observedUsage
    if (quota && result?.is_error && !/authenticat|oauth|api key|sign in|not logged in/i.test(String(result?.result ?? ''))) throw quota
    await bridge.verify()
    bridge.signal.throwIfAborted()
    if (!await admission.promise) throw claudeSubscriptionQuota(stdout) ?? Error('Claude Code could not confirm the scoped Wolfpack tool connection.')
    if (!ok || result?.type !== 'result' || result.is_error !== false || result.subtype !== 'success' ||
      typeof result.result !== 'string' || (!result.result.trim() && !input.wordless)) {
      if (/authenticat|oauth|api key|sign in|not logged in/i.test(String(result?.result ?? ''))) throw new AccountSignedOut('claude-code', signIn)
      throw claudeSubscriptionQuota(stdout) ?? new IncompleteAccountTurn(turnFailed)
    }
    return { id, text: result.result.trim(), usage: normalizeUsage(result.usage), draft: undefined }
  } catch (error) { throw carryUsage(error,observedUsage) }
  finally {
    admission.resolve(false)
    await bridge.close()
  }
}
