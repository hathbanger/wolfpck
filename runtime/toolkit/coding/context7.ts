import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'
import { KitError, scrub, type Row } from '../contracts.ts'

export const endpoint = 'https://mcp.context7.com/mcp'
const library = z
  .string()
  .regex(/^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]{0,100}$/)
const libraryId = z.string().regex(/^\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/)
const safeText = (s: string) =>
  scrub(s).replace(/\bctx7sk-[\w-]+/gi, '[redacted]')
export const requestSchema = z.strictObject({
  library,
  question: z.string().trim().min(3).max(300),
  libraryId: libraryId.optional(),
  version: z
    .string()
    .regex(/^[0-9][0-9A-Za-z.+-]{0,45}$/)
    .nullable(),
})
export function validatePublic(input: unknown) {
  const q = requestSchema.parse(input)
  if (
    safeText(JSON.stringify(q)) !== JSON.stringify(q) ||
    !/^[\p{L}\p{N} .,'?()_+-]+$/u.test(q.question) ||
    /\b[\w-]+\.(?:com|local|internal|net|org)\b|[\w-]{40,}|\b(?:secret|password|credential|token)\s+[\w-]{12,}/i.test(
      q.question,
    )
  )
    throw new KitError(
      'denied',
      'Send only a short public API question. Remove URLs, code, credentials and private identifiers.',
    )
  return q
}
export function protocolFailure(e: unknown) {
  const code = Number((e as Row)?.code ?? (e as Row)?.status)
  if (code === 401 || code === 403)
    return new KitError(
      'setup_required',
      'Context7 authentication failed. Select an approved Context7 credential in Edit Pack.',
    )
  if (code === 429)
    return new KitError(
      'limited',
      'Context7 rate limit reached. Retry after the service cooldown or connect a Vault credential.',
    )
  if ((e as Row)?.name === 'TimeoutError')
    return new KitError(
      'failed',
      'Context7 timed out. Retry when the service responds.',
    )
  return new KitError(
    'failed',
    'Context7 is offline or unreachable. Check the network and test the connection in Edit Pack.',
  )
}
// Runs in the credential-owning desktop broker when a grant is selected.
export async function context7Remote(
  raw: unknown,
  key: string | undefined,
  signal: AbortSignal,
  health = false,
  request: typeof fetch = fetch,
) {
  const q = health ? null : validatePublic(raw)
  if (q && key && JSON.stringify(q).includes(key))
    throw new KitError(
      'denied',
      'Remove protected credential material from the public question.',
    )
  const client = new Client({ name: 'wolfpack-coding', version: '1' })
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: {
      redirect: 'error',
      headers: key ? { CONTEXT7_API_KEY: key } : {},
    },
    fetch: async (url, init) => {
      if (new URL(String(url)).origin !== new URL(endpoint).origin)
        throw new KitError('denied', 'Unexpected Context7 destination.')
      const response = await request(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.any([
          signal,
          ...(init?.signal ? [init.signal] : []),
        ]),
      })
      if (!response.ok && response.status !== 405 && response.status !== 404)
        throw protocolFailure({ code: response.status })
      if (!response.body || (init?.method ?? 'GET') !== 'POST') return response
      let size = 0
      const limited = response.body.pipeThrough(
        new TransformStream({
          transform(chunk, controller) {
            size += chunk.byteLength
            if (size > 1024 * 1024)
              throw new KitError(
                'limited',
                'The documentation response was too large. Narrow the API question.',
              )
            controller.enqueue(chunk)
          },
        }),
      )
      return new Response(limited, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    },
  })
  try {
    await client.connect(transport, { signal })
    const found = (await client.listTools(undefined, { signal })).tools
    const fields = (name: string) =>
      found.find((t) => t.name === name)?.inputSchema.properties ?? {}
    const resolution = fields('resolve-library-id'),
      docs = fields('query-docs')
    if (
      !resolution.query ||
      !resolution.libraryName ||
      !docs.libraryId ||
      !docs.query
    )
      throw new KitError(
        'setup_required',
        'Context7 changed its MCP schema. Update the Wolfpack adapter.',
      )
    const version = client.getServerVersion()?.version ?? 'unknown'
    if (!q) return { version }
    async function call(name: string, args: Row) {
      const r = await client.callTool({ name, arguments: args }, undefined, {
        signal,
      })
      const content = ((r.content ?? []) as Row[])
        .filter((v) => v.type === 'text')
        .map((v) => String(v.text))
        .join('\n')
      const text = safeText(
        key ? content.replaceAll(key, '[redacted]') : content,
      )
      if (
        r.isError ||
        /^Rate limit|^Unauthorized|Invalid API key|^Error:/i.test(text)
      ) {
        if (/rate.limit|quota|too many requests/i.test(text))
          throw protocolFailure({ code: 429 })
        if (/api.key|unauthori[sz]ed/i.test(text))
          throw protocolFailure({ code: 401 })
        throw new KitError(
          'failed',
          'Context7 could not complete this documentation request.',
        )
      }
      return { text, meta: r.structuredContent as Row | undefined }
    }
    const resolved = await call('resolve-library-id', {
      libraryName: q.library,
      query: q.question,
    })
    const ids = [
      ...new Set(
        [
          ...resolved.text.matchAll(
            /Context7-compatible library ID:\s*(\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)/gi,
          ),
        ].map((m) => m[1]),
      ),
    ]
    const id = q.libraryId ?? ids[0]
    if (!id || !ids.includes(id))
      throw new KitError(
        'failed',
        'No matching library was resolved. Check the public package name or select a returned library ID.',
      )
    const r = await call('query-docs', {
      libraryId: id,
      query: q.question,
      ...(q.version && docs.version ? { version: q.version } : {}),
    })
    const urls = [
      ...new Set(
        [...r.text.matchAll(/https?:\/\/[^\s<>)\]"`]+/g)]
          .map((m) => m[0])
          .filter((raw) => {
            try {
              const u = new URL(raw)
              return !u.username && !u.password && !u.search
            } catch {
              return false
            }
          }),
      ),
    ].slice(0, 12)
    // Only explicitly attributed source URLs are version evidence. Example links in
    // documentation bodies may refer to unrelated packages or branches.
    const attributed = [
      ...r.text.matchAll(/^Source: (https?:\/\/[^\s]+)$/gm),
    ].map((m) => m[1])
    const tags = attributed.map((raw) => {
      try {
        const u = new URL(raw)
        return u.hostname === 'github.com' &&
          u.pathname.startsWith(id + '/blob/')
          ? u.pathname
              .slice((id + '/blob/').length)
              .split('/')[0]
              .match(/^v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/)?.[1]
          : undefined
      } catch {
        return undefined
      }
    })
    const sourceVersion =
      tags.length && tags.every((tag) => tag && tag === tags[0])
        ? tags[0]
        : undefined
    const returned =
      typeof r.meta?.resolvedVersion === 'string' &&
      /^[0-9][0-9A-Za-z.+-]{0,45}$/.test(r.meta.resolvedVersion)
        ? r.meta.resolvedVersion
        : (sourceVersion ?? null)
    const unavailable =
      !r.text.trim() ||
      /^no (documentation|results)|could not find.*documentation/i.test(r.text)
    const fallback =
      r.meta?.fallback === true ||
      /fall(?:ing|s)? back to (?:the )?latest|version .+? not found.+?latest/is.test(
        r.text,
      )
    return {
      version,
      library: id,
      candidates: ids.slice(0, 5),
      requested: q.version,
      returned,
      versionState: unavailable
        ? 'unavailable'
        : fallback
          ? 'fallback'
          : returned && q.version
            ? returned === q.version
              ? 'verified'
              : 'fallback'
            : 'unknown',
      retrieved: Date.now(),
      sources: urls,
      excerpt: r.text.slice(0, 7200),
      truncated: r.text.length > 7200,
    }
  } catch (e) {
    if (e instanceof KitError) throw e
    if (signal.aborted) throw protocolFailure({ name: 'TimeoutError' })
    throw protocolFailure(e)
  } finally {
    await client.close().catch(() => {})
  }
}
