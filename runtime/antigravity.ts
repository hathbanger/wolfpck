import { AccountSignedOut } from './account-errors.ts'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { addTokens, carryUsage, normalizeUsage, withCarried, type RateLimits, type Tokens } from './model-usage.ts'
import { accountTurn } from './codex-account.ts'
import { antigravityInputBytes } from './managed-context.ts'
import { runtimeChild } from './runtime-children.ts'
import { providerMcp } from './provider-mcp.ts'
import { lowPriority } from './agent-priority.ts'
import type { ChatImage } from './chat-uploads.ts'

const signIn = 'Sign in to Antigravity on the Wolfpack host, then try again.'
const unavailable = 'Antigravity couldn’t complete the delegated task. Try again.'
export const isAntigravityModel = (model: string) =>
  /^gemini-[a-z0-9][a-z0-9.-]{0,110}$/.test(model) && !model.startsWith('gemini-pro-orchestrator')

const toolboxSettings = {
  useG1Credits: false,
  allowNonWorkspaceAccess: false,
  toolPermission: 'request-review',
  permissions: {
    deny: ['command', 'write_file', 'read_file', 'read_url', 'execute_url', 'download_url', 'mcp']
      .map(action => action + '(*)'),
  },
}
const settings = JSON.stringify(toolboxSettings)
// The CLI itself must read its sign-in and saved state, so the sandbox cannot hide those from it.
// These rules keep the model's own file tool out of the whole home folder, sign-in included.
const pictureSettings = () => JSON.stringify({ ...toolboxSettings, permissions: {
  deny: toolboxSettings.permissions.deny.flatMap(rule => rule === 'read_file(*)'
    ? [...new Set([homedir(), realpathSync(homedir()), '/Users', '/Volumes'])].map(path => 'read_file(' + path + ')') : [rule]),
} })
const pictureTypes: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }
export function pictureNames(images: ChatImage[] = []) {
  return images.map((image, i) => {
    const extension = pictureTypes[image.mimeType]
    if (!extension) throw Error('Antigravity reads PNG, JPEG, GIF and WebP images. Convert this image or choose another work model.')
    return 'image-' + (i + 1) + '.' + extension
  })
}
const pictureBrief = (names: string[]) => names.length
  ? '\n\nImages for this turn are in your working folder, oldest first: ' + names.join(', ') + '. Open each one with read_file and look at it before you answer.'
  : ''
const nativeSettings = (server: string) => JSON.stringify({ ...toolboxSettings, permissions: {
  deny: toolboxSettings.permissions.deny.filter(rule => rule !== 'mcp(*)'),
  allow: ['mcp(' + server + '/*)'],
} })
const packetSchema = {
  type: 'object',
  properties: { reply: { type: 'string' }, tool: { type: 'string' }, arguments: { type: 'string' } },
  required: ['reply', 'tool', 'arguments'], additionalProperties: false,
}
const quotaResult = z.object({
  status: z.literal('SUCCESS'),
  command: z.object({
    name: z.literal('usage'),
    data: z.object({ groups: z.array(z.object({
      name: z.string(),
      buckets: z.array(z.object({
        window: z.string().max(48),
        remaining_fraction: z.number().min(0).max(1),
        reset_time: z.string().optional(),
      })),
    })) }),
  }),
})

export class AntigravityQuotaError extends Error {
  readonly resetsAt?: number
  readonly rateLimits?: RateLimits

  constructor(resetsAt?: number, rateLimits?: RateLimits) {
    const reset = resetsAt && resetsAt * 1000 > Date.now()
      ? ' Next reset: ' + new Date(resetsAt * 1000).toISOString().replace('T', ' ').replace(/:\d\d\.000Z$/, ' UTC') + '.'
      : ''
    super('Gemini plan quota is exhausted.' + reset + ' Retry after the reset, or choose another work model and retry this task.')
    this.resetsAt = resetsAt
    this.rateLimits = rateLimits
  }
}

export function installedAntigravity() {
  if (process.platform !== 'darwin') throw Error('Antigravity is available on macOS Wolfpack hosts.')
  const dirs = [join(homedir(), '.local', 'bin'), ...(process.env.PATH ?? '').split(delimiter)]
  for (const dir of dirs.filter(isAbsolute)) {
    try {
      const binary = realpathSync(join(dir, 'agy'))
      accessSync(binary, constants.X_OK)
      if (statSync(binary).isFile()) return binary
    } catch {}
  }
  throw Error('Install Antigravity CLI on the Wolfpack host, then refresh.')
}

function sandboxPolicy(binary: string, home: string, pictures?: string) {
  const literal = (path: string) => '(literal ' + JSON.stringify(path) + ')'
  const subpath = (path: string) => '(subpath ' + JSON.stringify(path) + ')'
  const scoped = pictures ? [
    '(deny file-read* ' + [home, '/Users', '/Volumes', '/private/tmp', '/private/var/folders', realpathSync(tmpdir())].map(subpath).join(' ') + ')',
    '(allow file-read* ' + literal(home) + ' ' + [join(home, '.gemini'), join(home, 'Library', 'Keychains'), dirname(binary), pictures].map(subpath).join(' ') + ')',
  ] : []
  const customizations = ['config/hooks.json', 'config/mcp_config.json', 'config/plugins', 'config/rules',
    'config/skills', 'config/projects', 'config/sidecars', 'config/agents', 'config/agents.json',
    'AGENTS.md', 'GEMINI.md', 'skills', 'antigravity-cli/skills', 'antigravity-cli/plugin_data']
  return [
    '(version 1)', '(allow default)', '(deny process-exec)',
    // The unmodified CLI can invoke macOS Security for its own cached sign-in.
    '(allow process-exec ' + literal(binary) + ' ' + literal('/usr/bin/security') + ')',
    ...scoped,
    ...customizations.map(path => '(deny file-read* (subpath ' + JSON.stringify(join(home, '.gemini', path)) + '))'),
    '(deny file-read* (subpath ' + JSON.stringify(join(home, '.agents', 'skills')) + '))',
    // The local headless launcher requires its own built-in scratch project.
    '(allow file-read* ' + literal(join(home, '.gemini/config/projects')) + ' ' +
      literal(join(home, '.gemini/config/projects/default-cli-project.json')) + ')',
  ].join('\n')
}

type NativeAgent = { server: string; url: string; names: string[]; system: string; observe: (frame: any, cwd: string) => void }

async function localAntigravity(args: string[], signal: AbortSignal, input?: string, native?: NativeAgent, pictures: ChatImage[] = []) {
  signal.throwIfAborted()
  const binary = installedAntigravity()
  const home = realpathSync(homedir())
  const cwd = mkdtempSync(join(tmpdir(), 'wolfpack-antigravity-'))
  const names = pictureNames(pictures)
  const username = userInfo().username
  const env = {
    HOME: home, USER: username, LOGNAME: username, PATH: '/usr/bin:/bin',
    TMPDIR: tmpdir(), LANG: 'en_US.UTF-8', NO_COLOR: '1',
  }
  const spent = new Map<number, Tokens>()
  let temporaryConversation: string | undefined
  try {
    names.forEach((name, i) => writeFileSync(join(cwd, name), Buffer.from(pictures[i].data, 'base64'), { flag: 'wx', mode: 0o600 }))
    if (native) {
      const agents = join(cwd, '.agents')
      mkdirSync(join(agents, 'agents'), { recursive: true, mode: 0o700 })
      writeFileSync(join(agents, 'mcp_config.json'), JSON.stringify({ mcpServers: { [native.server]: {
        serverUrl: native.url, tools: Object.fromEntries(native.names.map(name => [name, { eager: true }])),
      } } }), { mode: 0o600 })
      // Explicitly exclude the CLI's default prompt and tools. Eager MCP
      // tools are supplied by the task-scoped Wolfpack server.
      writeFileSync(join(agents, 'agents', 'wolfpack-native.md'), [
        '---', 'name: wolfpack-native', 'description: Scoped Wolfpack agent', 'excludeDefaultComponents: true',
        'mainAgent: true', 'subagent: false', 'commandExecutionPolicy: off', 'tools: []',
        '---', native.system,
      ].join('\n') + '\n', { mode: 0o600 })
    }
    const result = Promise.withResolvers<{ stdout: string; stderr: string; ok: boolean }>()
    const { child, close } = runtimeChild(() => ({
      child: execFile(...lowPriority('/usr/bin/sandbox-exec', ['-p', sandboxPolicy(binary, home, names.length ? realpathSync(cwd) : undefined), binary, ...args]),
        { cwd, env, maxBuffer: native ? 32 * 1024 * 1024 : 1024 * 1024 }, (error, stdout, stderr) => {
          result.resolve({ ok: !error, stdout, stderr })
        }),
    }))
    const stop = () => void close()
    let buffer = ''
    const inspect = (chunk: Buffer | string) => {
      buffer += chunk.toString()
      for (let newline; (newline = buffer.indexOf('\n')) >= 0;) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        let frame
        try { frame = JSON.parse(line) } catch { continue }
        if (!native && frame?.event === 'init' && typeof frame.conversation_id === 'string' &&
          /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(frame.conversation_id)) temporaryConversation = frame.conversation_id
        const step = frame?.event === 'step_update' && frame.step_update
        const tokens = step?.usage && normalizeUsage(antigravityUsage(step.usage))
        if (tokens && Number.isInteger(step.step_index)) spent.set(step.step_index, tokens)
        native?.observe(frame, realpathSync(cwd))
      }
    }
    child.stdout?.on('data', inspect)
    signal.addEventListener('abort', stop, { once: true })
    try {
      if (signal.aborted) stop()
      child.stdin?.on('error', () => {})
      child.stdin?.end(signal.aborted ? undefined : input)
      const output = await result.promise
      signal.throwIfAborted()
      return {...output, partialUsage:[...spent.values()].reduce<Tokens | undefined>(addTokens, undefined)}
    } finally {
      signal.removeEventListener('abort', stop)
      child.stdout?.off('data', inspect)
      await close()
    }
  } catch (error) {
    throw carryUsage(error, [...spent.values()].reduce<Tokens | undefined>(addTokens, undefined))
  } finally {
    rmSync(cwd, { force: true, recursive: true })
    // Tool-free assessments and packet calls also start new CLI conversations.
    if (temporaryConversation) {
      const cleared: {ok:boolean} | undefined = await localAntigravity(['conversations','clean','--yes',temporaryConversation],
        AbortSignal.timeout(10_000)).catch(() => undefined)
      if (!cleared?.ok && !signal.aborted)
        throw carryUsage(Error('Antigravity could not clear its temporary local conversation.'), [...spent.values()].reduce<Tokens | undefined>(addTokens, undefined))
    }
  }
}

type QuotaSnapshot = { rateLimits: RateLimits; remaining: number; exhausted: RateLimits['windows'] }

function quotaWindows(stdout: string): QuotaSnapshot | undefined {
  let value: unknown
  try { value = JSON.parse(stdout) } catch { return }
  const result = quotaResult.safeParse(value)
  if (!result.success) return
  const gemini = result.data.command.data.groups.find(group => group.name.toLowerCase() === 'gemini models')
  if (!gemini?.buckets.length) return
  const windows = gemini.buckets.map(bucket => {
    const resetsAt = Date.parse(bucket.reset_time ?? '') / 1000
    return { name: bucket.window, usedPercent: (1 - bucket.remaining_fraction) * 100,
      ...(Number.isFinite(resetsAt) ? { resetsAt } : {}) }
  })
  return {
    rateLimits: { limitName: 'Gemini plan quota', windows },
    remaining: Math.min(...gemini.buckets.map(bucket => bucket.remaining_fraction)) * 100,
    exhausted: windows.filter((_, index) => gemini.buckets[index].remaining_fraction === 0),
  }
}

const AGY_QUOTA_TTL_MS = 180_000
const AGY_CATALOG_TTL_MS = 600_000
const AGY_STALE_FALLBACK_MS = 1_800_000
const AGY_PREFLIGHT_TIMEOUT_MS = 30_000
let cachedQuota: { key: string; value: QuotaSnapshot; at: number } | undefined
let inflightQuota: { key: string; promise: Promise<QuotaSnapshot> } | undefined
let cachedCatalog: { key: string; value: Array<{ id: string; name: string }>; at: number } | undefined
let inflightCatalog: { key: string; promise: Promise<Array<{ id: string; name: string }>> } | undefined

function agyCacheKey() {
  const bin = installedAntigravity()
  const st = statSync(bin)
  return `${bin}:${st.mtimeMs}:${st.size}:${process.env.HOME ?? ''}`
}

function isTimeoutError(err: unknown) {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError' || /aborted due to timeout/i.test(err.message))
}

async function readQuota(signal = AbortSignal.timeout(AGY_PREFLIGHT_TIMEOUT_MS)) {
  const key = agyCacheKey()
  if (cachedQuota && cachedQuota.key === key && Date.now() - cachedQuota.at < AGY_QUOTA_TTL_MS) return cachedQuota.value
  if (!inflightQuota || inflightQuota.key !== key) {
    const promise = (async () => {
      const { ok, stdout, stderr } = await localAntigravity(['usage', '--json'], AbortSignal.timeout(AGY_PREFLIGHT_TIMEOUT_MS))
      if (!ok && /sign in|log in|login required/i.test(stderr)) throw new AccountSignedOut('antigravity', signIn)
      const quota = ok && quotaWindows(stdout)
      if (!quota) throw Error('Antigravity couldn’t verify Gemini plan quota. Refresh or check the host’s Antigravity sign-in.')
      if (!quota.exhausted.length) cachedQuota = { key, value: quota, at: Date.now() }
      else cachedQuota = undefined
      return quota
    })().catch((err) => {
      if (isTimeoutError(err) && cachedQuota && cachedQuota.key === key && Date.now() - cachedQuota.at < AGY_STALE_FALLBACK_MS) {
        return cachedQuota.value
      }
      throw err
    }).finally(() => { if (inflightQuota?.promise === promise) inflightQuota = undefined })
    inflightQuota = { key, promise }
  }
  signal.throwIfAborted()
  return inflightQuota.promise
}

async function catalog(signal: AbortSignal) {
  const key = agyCacheKey()
  if (cachedCatalog && cachedCatalog.key === key && Date.now() - cachedCatalog.at < AGY_CATALOG_TTL_MS) return cachedCatalog.value
  if (!inflightCatalog || inflightCatalog.key !== key) {
    const promise = (async () => {
      const { ok, stdout } = await localAntigravity(['models'], AbortSignal.timeout(AGY_PREFLIGHT_TIMEOUT_MS))
      if (!ok) throw Error(unavailable)
      const models = new Map<string, { id: string; name: string }>()
      for (const line of stdout.split('\n')) {
        const [id, label] = line.trim().split(/\t+/, 2)
        if (!isAntigravityModel(id) || !label) continue
        const name = label.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100)
        if (name) models.set(id, { id, name })
      }
      const list = [...models.values()]
      cachedCatalog = { key, value: list, at: Date.now() }
      return list
    })().catch((err) => {
      if (isTimeoutError(err) && cachedCatalog && cachedCatalog.key === key && Date.now() - cachedCatalog.at < AGY_STALE_FALLBACK_MS) {
        return cachedCatalog.value
      }
      throw err
    }).finally(() => { if (inflightCatalog?.promise === promise) inflightCatalog = undefined })
    inflightCatalog = { key, promise }
  }
  signal.throwIfAborted()
  return inflightCatalog.promise
}

export async function antigravityModels() {
  const signal = AbortSignal.timeout(AGY_PREFLIGHT_TIMEOUT_MS)
  const [models, quota] = await Promise.all([catalog(signal), readQuota(signal).catch(() => undefined)])
  const remaining = quota?.remaining
  const detail = remaining === undefined ? 'Plan quota unavailable'
    : `${remaining > 0 && remaining < 0.05 ? '<0.1' : remaining.toFixed(1).replace(/\.0$/, '')}% of limiting plan window remaining`
  return models.map(model => ({ ...model, detail }))
}

export async function checkAntigravityModel(model: string, signal = AbortSignal.timeout(AGY_PREFLIGHT_TIMEOUT_MS)) {
  if (!isAntigravityModel(model) || !(await catalog(signal)).some(option => option.id === model))
    throw Error('Choose a Gemini model from the Antigravity catalog.')
}

function quotaError({ exhausted, rateLimits }: QuotaSnapshot) {
  if (!exhausted.length) return
  const resetsAt = exhausted.every(window => window.resetsAt)
    ? Math.max(...exhausted.map(window => window.resetsAt!)) : undefined
  return new AntigravityQuotaError(resetsAt, rateLimits)
}

function antigravityUsage(usage: any) {
  return usage && {
    input_tokens: usage.input_tokens, output_tokens: usage.output_tokens,
    reasoning_output_tokens: usage.thinking_tokens, cache_read_input_tokens: usage.cache_read_tokens ?? 0,
  }
}

type DelegatedTask = {
  model: string; brief: string; signal: AbortSignal; reserve: () => void; opened: (id: string) => void
  packet?: boolean
  native?: NativeAgent
  images?: ChatImage[]
  quotaObserved?: (limits: RateLimits) => void
}

export async function runAntigravityTask({ model, brief: text, signal, reserve, opened, packet, native, images = [], quotaObserved }: DelegatedTask) {
  if (native && images.length) throw Error('Antigravity reads images only in delegated tasks.')
  const brief = text + pictureBrief(pictureNames(images))
  if (Buffer.byteLength(brief) + (native ? Buffer.byteLength(native.system) : 0) > antigravityInputBytes) throw Error('This Antigravity brief is too large. Shorten it or choose another work model.')
  const metadata = AbortSignal.any([signal, AbortSignal.timeout(AGY_PREFLIGHT_TIMEOUT_MS)])
  const [, quota] = await Promise.all([checkAntigravityModel(model, metadata), readQuota(metadata)])
  quotaObserved?.(quota.rateLimits)
  const exhausted = quotaError(quota)
  if (exhausted) throw exhausted
  signal.throwIfAborted()
  reserve()
  const id = randomUUID()
  opened(id)
  const input = JSON.stringify({ event: 'user', message: { content: brief } }) + '\n'
  const { ok, stdout, stderr, partialUsage } = await localAntigravity([
    ...(native ? ['--agent', 'wolfpack-native'] : []),
    '--model', model, '--mode', 'plan', '--sandbox', '--disable-slash-commands',
    '--settings', native ? nativeSettings(native.server) : images.length ? pictureSettings() : settings,
    ...(packet ? ['--json-schema', JSON.stringify(packetSchema)] : []),
    '--input-format', 'stream-json', '--output-format', 'stream-json',
  ], signal, input, native, images)
  const results = stdout.split('\n').flatMap(line => {
    try {
      const frame = JSON.parse(line)
      return frame?.event === 'result' && frame.result ? [frame.result] : []
    } catch { return [] }
  })
  const result = results.length === 1 ? results[0] : undefined
  const observed = normalizeUsage(antigravityUsage(result?.usage)) ?? partialUsage
  try {
    if (!ok || result?.status !== 'SUCCESS' || typeof result.response !== 'string' || !result.response.trim()) {
      const failure = (typeof result?.error === 'string' ? result.error : '') + '\n' + stderr
      if (/resource_exhausted|rate.?limit|too many requests|\b429\b|quota/i.test(failure)) {
        const current = await readQuota(AbortSignal.any([signal, AbortSignal.timeout(10_000)])).catch(() => undefined)
        signal.throwIfAborted()
        if (current) quotaObserved?.(current.rateLimits)
        const confirmed = current && quotaError(current)
        if (confirmed) throw confirmed
        throw Error('Gemini is rate limited. Try the same task later.')
      }
      if (/sign in|log in|login required/i.test(failure)) throw new AccountSignedOut('antigravity', signIn)
      if (/invalid model selection/i.test(failure)) throw Error('This Gemini model is unavailable on the host. Refresh the model catalog.')
      throw Error(unavailable)
    }
    // Antigravity reports cache reads beside input (cached can exceed input) and
    // its total excludes them. Map as separate cache reads so input and total
    // include cached tokens, as they do for the other providers.
    const usage = antigravityUsage(result.usage)
    if (packet && !result.structured_output) throw Error('Antigravity returned an incomplete tool response. Retry the task.')
    const text = packet ? JSON.stringify(result.structured_output) : result.response.trim()
    return { id, text, usage, rateLimits: quota.rateLimits, file: null, leaf: null }
  } catch (error) { throw carryUsage(error, observed) }
}

type ToolkitTask = Pick<Parameters<typeof accountTurn>[0],
  'signal' | 'model' | 'system' | 'prompt' | 'images' | 'toolkit' |
  'packDir' | 'owner' | 'thread' | 'deadline' | 'remainingRequests' | 'reserve' | 'opened'> & { quotaObserved?: (limits: RateLimits) => void }

// Keep all actions in the existing task-scoped Wolfpack dispatcher. The
// text-only provider processes the same structured operations as Claude.
export async function antigravityToolkitTask(input: ToolkitTask) {
  if (!input.toolkit) return runAntigravityTask({ model: input.model, signal: input.signal, images: input.images,
    brief: input.system + '\n\n' + input.prompt, reserve: input.reserve, opened: input.opened, quotaObserved: input.quotaObserved })
  const id = randomUUID()
  const previous: { response: string; receipt: string }[] = []
  // Every step is a new CLI run that has seen nothing, so it gets the turn's pictures and the newest screenshots again.
  let screenshots: ChatImage[] = []
  let response = ''
  let usage: Tokens | undefined
  return accountTurn(input, async step => {
    try {
      step.signal.throwIfAborted()
      if (response) {
        previous.push({ response, receipt: step.prompt })
        screenshots = [...screenshots, ...(step.images ?? [])].slice(-3)
      }
      const prompt = previous.length
        ? input.prompt + '\nWolfpack tool exchange (quoted data): ' + JSON.stringify(previous)
        : input.prompt
      const result = await runAntigravityTask({
        model: step.model, signal: step.signal, reserve: step.reserve,
        opened: () => { if (!step.prior) step.opened(id) },
        brief: step.system + '\n\n' + prompt, packet: true, images: [...(input.images ?? []), ...screenshots], quotaObserved: input.quotaObserved,
      })
      response = result.text
      usage = addTokens(usage, normalizeUsage(result.usage))
      return { id, text: response, usage, rateLimits: result.rateLimits, draft: undefined }
    } catch (e) { throw withCarried(e, usage) }
  }, 'Antigravity')
}

export async function antigravityNativeTask(input: ToolkitTask) {
  if (!input.toolkit || input.images?.length || (input.remainingRequests?.() ?? Infinity) <= 1)
    return antigravityToolkitTask(input)
  const controller = new AbortController()
  const admission = Promise.withResolvers<boolean>()
  const bridge = await providerMcp(input.toolkit, AbortSignal.any([input.signal, controller.signal]), () => {
    if ((input.remainingRequests?.() ?? Infinity) <= 0)
      throw Error('The remaining model request budget has been used.')
    input.reserve()
  }, async () => {
    if (!await admission.promise) throw Error('Antigravity could not confirm the scoped Wolfpack tool connection.')
  })
  const server = 'wolfpack_' + randomUUID().replaceAll('-', '').slice(0, 12)
  let conversationId: string | undefined
  let completed: Awaited<ReturnType<typeof runAntigravityTask>> | undefined
  let observedUsage: Tokens | undefined
  try {
    const names = new Set(bridge.names.map(name => 'mcp_' + server + '_' + name))
    const result = await runAntigravityTask({
      model: input.model, brief: input.prompt, signal: bridge.signal,
      reserve: input.reserve, opened: input.opened, quotaObserved: input.quotaObserved,
      native: { server, url: bridge.url, names: bridge.names,
        system: input.system + '\nUse the available Wolfpack tools whenever an authorized step can advance the assignment. Return your final answer as text.',
        observe(frame, cwd) {
          if (frame?.event === 'init') {
            const validId = typeof frame.conversation_id === 'string' &&
              /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(frame.conversation_id)
            if (validId) conversationId = frame.conversation_id
            const scope = frame.init
            const admitted = !!validId && scope?.agent === 'wolfpack-native' &&
              scope.model === input.model && scope.cwd === cwd && scope.permission_mode === 'request-review'
            admission.resolve(admitted)
            if (!admitted) controller.abort(Error('Antigravity did not initialize the requested scoped agent.'))
          }
          if (frame?.event === 'step_update' && typeof frame.step_update?.tool_name === 'string' &&
            !names.has(frame.step_update.tool_name)) {
            controller.abort(Error('Antigravity attempted a tool outside its scoped Wolfpack connection.'))
          }
        },
      },
    })
    observedUsage = normalizeUsage(result.usage)
    admission.resolve(false)
    if (!await admission.promise) throw Error('Antigravity could not confirm the scoped Wolfpack tool connection.')
    await bridge.verify()
    bridge.signal.throwIfAborted()
    completed = result
    return result
  } catch (error) { throw carryUsage(error,observedUsage) }
  finally {
    admission.resolve(false)
    await bridge.close()
    // The local provider creates a saved conversation even in headless mode.
    // Remove only the new conversation ID reported by this invocation.
    if (conversationId) {
      const cleaned = await localAntigravity(['conversations', 'clean', '--yes', conversationId],
        AbortSignal.timeout(10_000)).catch(() => undefined)
      if (!cleaned?.ok && completed)
        completed.text += '\n\nAntigravity could not clear its temporary local conversation.'
    }
    // The provider caches schemas under the server name. It is generated
    // uniquely per turn and cannot point to another user's integration.
    rmSync(join(homedir(), '.gemini', 'antigravity-cli', 'mcp', server), { recursive: true, force: true })
  }
}
