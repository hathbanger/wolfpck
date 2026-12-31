import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  auth,
  extractWWWAuthenticateParams,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { publicBrand } from '../runtime/public-brand.ts'
import type { Req, Res, Route } from './http.ts'
import { BlockedAddress, publicFetch, publicTarget } from './public-fetch.ts'

type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>
type Connection = {
  pack: string
  id: string
  url: string
  redirect: string
  link?: { secret: string; created: number }
  flow?: { state: string; browser: string }
  verifier?: string
  challenge?: { metadata?: string; scope?: string }
  client?: OAuthClientInformationMixed
  tokens?: OAuthTokens
  expires?: number
  discovery?: OAuthDiscoveryState
}
type Failure = { failure: 'failed' | 'sign_in' | 'unknown'; message: string }

export const linkHours = 48
const toolLimit = 200
const uuid = z.uuid()
const target = { pack: uuid, id: uuid }
const connectInput = z.strictObject({ ...target, url: z.string().max(500) })
const targetInput = z.strictObject(target)
const callInput = z.strictObject({ ...target, tool: z.string().max(200), arguments: z.record(z.string(), z.unknown()) })

const digest = (value: string) => createHash('sha256').update(value).digest('base64url')
const token = () => randomBytes(32).toString('base64url')
const same = (value: string, hash?: string) => !!hash && timingSafeEqual(Buffer.from(digest(value)), Buffer.from(hash))

class SignInNeeded extends Error {}

/** A message with an ID expects an answer. Notices, such as a cancellation, have none. */
function asksSomething(body: unknown) {
  try {
    return [JSON.parse(String(body))].flat().some((message) => message.id !== undefined && !!message.method)
  } catch {
    return false
  }
}
class Refused extends Error {}

function connectionFiles(dir: string, masterKey: () => Buffer) {
  const file = (id: string) => join(dir, uuid.parse(id) + '.sealed')
  const aad = (id: string) => Buffer.from('wolfpack.mcp-connection.' + id)
  return {
    read(id: string): Connection | undefined {
      if (!existsSync(file(id))) return
      const sealed = readFileSync(file(id))
      const decipher = createDecipheriv('aes-256-gcm', masterKey(), sealed.subarray(0, 12))
      decipher.setAAD(aad(id))
      decipher.setAuthTag(sealed.subarray(12, 28))
      return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8'))
    },
    write(row: Connection) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', masterKey(), nonce)
      cipher.setAAD(aad(row.id))
      const body = Buffer.concat([cipher.update(JSON.stringify(row), 'utf8'), cipher.final()])
      const tmp = file(row.id) + '.' + randomUUID()
      writeFileSync(tmp, Buffer.concat([nonce, cipher.getAuthTag(), body]), { mode: 0o600, flag: 'wx' })
      renameSync(tmp, file(row.id))
    },
    remove: (id: string) => rmSync(file(id), { force: true }),
  }
}

export function mcpConnections(o: {
  dir: string
  masterKey: () => Buffer
  publicUrl: () => string | undefined
  command: (action: string, args: Record<string, unknown>) => Promise<unknown>
  fetch?: Fetch
  target?: (value: string | URL) => URL
}) {
  const files = connectionFiles(o.dir, o.masterKey)
  const reach = o.fetch ?? publicFetch
  const checked = o.target ?? publicTarget
  const refreshing = new Map<string, Promise<unknown>>()

  const owned = (args: { pack: string; id: string }) => {
    const row = files.read(args.id)
    if (row?.pack !== args.pack) throw new SignInNeeded()
    return row
  }

  function provider(row: Connection, authorize?: { state: string; go: (url: URL) => void }): OAuthClientProvider {
    const save = () => files.write(row)
    return {
      redirectUrl: row.redirect,
      clientMetadata: {
        client_name: 'Wolfpack',
        redirect_uris: [row.redirect],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      state: () => authorize?.state ?? '',
      clientInformation: () => row.client,
      saveClientInformation(client) {
        row.client = client
        save()
      },
      tokens: () => (authorize ? undefined : row.tokens),
      saveTokens(tokens) {
        row.tokens = { ...tokens, refresh_token: tokens.refresh_token ?? row.tokens?.refresh_token }
        row.expires = tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : undefined
        save()
      },
      redirectToAuthorization(url) {
        if (!authorize) throw new SignInNeeded()
        authorize.go(url)
      },
      saveCodeVerifier(verifier) {
        row.verifier = verifier
        save()
      },
      codeVerifier: () => row.verifier ?? '',
      saveDiscoveryState(state) {
        row.discovery = state
        save()
      },
      discoveryState: () => row.discovery,
    }
  }

  const options = (row: Connection) => ({
    serverUrl: row.url,
    fetchFn: reach,
    scope: row.challenge?.scope,
    resourceMetadataUrl: row.challenge?.metadata ? new URL(row.challenge.metadata) : undefined,
  })

  async function refresh(row: Connection) {
    const running = refreshing.get(row.id)
    if (running) await running.catch(() => {})
    const latest = owned(row)
    if (latest.tokens?.access_token !== row.tokens?.access_token) return latest
    if (!latest.tokens?.refresh_token) throw new SignInNeeded()
    let unavailable = false
    const watched: Fetch = async (url, init) => {
      const response = await reach(url, init).catch((error) => {
        unavailable = true
        throw error
      })
      unavailable = response.status >= 500 || response.status === 429
      return response
    }
    const work = auth(provider(latest), { ...options(latest), fetchFn: watched })
    refreshing.set(row.id, work)
    try {
      await work
      return latest
    } catch (error) {
      if (unavailable) throw new Refused('The sign-in service did not answer. Try again shortly.')
      throw new SignInNeeded(String(error))
    } finally {
      refreshing.delete(row.id)
    }
  }

  async function session<T>(given: Connection, signal: AbortSignal, run: (client: Client) => Promise<T>): Promise<T> {
    let row = given
    if (row.expires && row.expires < Date.now() + 30_000 && row.tokens?.refresh_token) row = await refresh(row)
    for (let attempt = 0; ; attempt++) {
      let refused = false
      let running = false
      const origin = new URL(row.url).origin
      const fetchFn: Fetch = async (url, init) => {
        const headers = new Headers(init?.headers)
        if (row.tokens && new URL(url).origin === origin)
          headers.set('authorization', 'Bearer ' + row.tokens.access_token)
        const response = await reach(url, { ...init, headers })
        if (response.status === 401) {
          refused ||= init?.method === 'POST' && (!running || asksSomething(init.body))
          const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response)
          given.challenge = { metadata: resourceMetadataUrl?.href, scope }
        }
        return response
      }
      const client = new Client({ name: 'Wolfpack', version: '1.0.0' })
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(row.url), { fetch: fetchFn }), { signal })
        running = true
        return await run(client)
      } catch (error) {
        // A 401 to the request itself means the server did not act on it, so one retry with a fresh token is safe.
        // One to the event stream or to a notice says nothing about the request.
        if (!refused) throw error
        if (attempt || !row.tokens) throw new SignInNeeded()
        row = await refresh(row)
      } finally {
        await client.close().catch(() => {})
      }
    }
  }

  const listTools = (row: Connection, signal: AbortSignal) =>
    session(row, signal, async (client) => {
      const tools: unknown[] = []
      let cursor: string | undefined
      for (let page = 0; page < 20 && tools.length < toolLimit; page++) {
        const found = await client.listTools({ cursor }, { signal })
        tools.push(...found.tools)
        cursor = found.nextCursor
        if (!cursor) break
      }
      return tools.slice(0, toolLimit)
    })

  async function authorizeUrl(row: Connection, state: string) {
    let found: URL | undefined
    await auth(provider(row, { state, go: (url) => (found = url) }), options(row))
    if (!found) throw new Refused('This server did not offer a sign-in page.')
    checked(found)
    return found.href
  }

  function explain(error: unknown): Failure {
    if (error instanceof SignInNeeded) return { failure: 'sign_in', message: 'This connection needs a new sign-in.' }
    if (error instanceof Refused) return { failure: 'failed', message: error.message }
    if (error instanceof BlockedAddress || (error instanceof Error && error.cause instanceof BlockedAddress))
      return { failure: 'failed', message: error.message + '.' }
    if (error instanceof StreamableHTTPError && error.code)
      return {
        failure: 'failed',
        message: `The server answered with HTTP ${error.code}. Check that this is the MCP server’s own address.`,
      }
    if (error instanceof McpError) return { failure: 'failed', message: error.message.slice(0, 500) }
    return { failure: 'failed', message: 'No MCP server answered at this address.' }
  }

  const base = () => {
    const url = o.publicUrl()
    if (!url) throw new Refused('Wolfpack is still starting. Try again in a moment.')
    return url.replace(/\/+$/, '')
  }

  const ops = {
    async mcpConnect(args: unknown, signal: AbortSignal) {
      const { pack, id, url } = connectInput.parse(args)
      try {
        const known = files.read(id)
        if (known && known.pack !== pack) throw new SignInNeeded()
        const row: Connection = known?.url === url ? known : { pack, id, url: checked(url).href, redirect: '' }
        try {
          const tools = await listTools(row, signal)
          files.write(files.read(id) ?? row)
          return { state: 'ready' as const, tools, signedIn: !!row.tokens }
        } catch (error) {
          if (!(error instanceof SignInNeeded)) throw error
        }
        const secret = token()
        const fresh: Connection = {
          pack,
          id,
          url: row.url,
          redirect: base() + '/connect/callback',
          challenge: row.challenge,
          link: { secret: digest(secret), created: Date.now() },
        }
        try {
          await authorizeUrl(fresh, token())
        } catch (error) {
          files.remove(id)
          if (error instanceof Refused || error instanceof BlockedAddress) throw error
          throw new Refused('This server needs a sign-in, but it does not let a new app register itself for one.')
        }
        files.write(fresh)
        return { state: 'sign_in' as const, link: `${base()}/connect/${id}.${secret}` }
      } catch (error) {
        return explain(error)
      }
    },
    async mcpTools(args: unknown, signal: AbortSignal) {
      try {
        return { tools: await listTools(owned(targetInput.parse(args)), signal) }
      } catch (error) {
        return explain(error)
      }
    },
    async mcpCall(args: unknown, signal: AbortSignal) {
      const { tool, arguments: input, ...where } = callInput.parse(args)
      let sent = false
      try {
        return {
          result: await session(owned(where), signal, (client) => {
            sent = true
            return client.callTool({ name: tool, arguments: input }, undefined, { signal, timeout: 80_000 })
          }),
        }
      } catch (error) {
        const answered =
          error instanceof SignInNeeded ||
          error instanceof Refused ||
          error instanceof BlockedAddress ||
          // A proxy also answers 408 when the service behind it was slow, so that one settles nothing.
          (error instanceof StreamableHTTPError &&
            !!error.code &&
            error.code >= 400 &&
            error.code < 500 &&
            error.code !== 408) ||
          (error instanceof McpError &&
            error.code !== ErrorCode.RequestTimeout &&
            error.code !== ErrorCode.ConnectionClosed)
        if (sent && !answered) return { failure: 'unknown' as const, message: 'The server did not confirm this call.' }
        return explain(error)
      }
    },
    async mcpForget(args: unknown) {
      const { pack, id } = targetInput.parse(args)
      const row = files.read(id)
      if (row?.pack !== pack) return true
      files.remove(id)
      const metadata = row.discovery?.authorizationServerMetadata
      const revoke = metadata && 'revocation_endpoint' in metadata ? metadata.revocation_endpoint : undefined
      const held = row.tokens?.refresh_token ?? row.tokens?.access_token
      if (typeof revoke === 'string' && held && row.client)
        await reach(revoke, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: held, client_id: row.client.client_id }).toString(),
          signal: AbortSignal.timeout(5000),
        })
          .then((response) => response.body?.cancel())
          .catch(() => {})
      return true
    },
  }

  const cookie = (id: string) => 'wolfpack_connect_' + id.slice(0, 8)
  const page = (res: Res, status: number, title: string, text: string) => {
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    })
    res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100svh;display:grid;place-content:center;padding:24px;text-align:center;font:16px/1.5 system-ui,sans-serif;background:light-dark(${publicBrand.canvas},#141f30);color:light-dark(${publicBrand.ink},#eef3ff)}h1{margin:0 0 8px;font-size:24px}p{margin:0;max-width:44ch}</style>
<h1>${title}</h1><p>${text}</p></html>`)
  }
  const expired = (res: Res) =>
    page(res, 410, 'This sign-in link has ended', 'Go back to Wolfpack and ask the agent to connect again.')

  async function open(_req: Req, res: Res, [id, secret]: string[]) {
    const row = files.read(id)
    if (!row?.link || !same(secret, row.link.secret) || Date.now() - row.link.created > linkHours * 3_600_000)
      return expired(res)
    const state = token(),
      browser = token()
    try {
      const next = await authorizeUrl(row, id + '.' + state)
      row.flow = { state: digest(state), browser: digest(browser) }
      files.write(row)
      res.writeHead(302, {
        location: next,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'set-cookie': `${cookie(id)}=${browser}; Path=/connect; HttpOnly; SameSite=Lax; Max-Age=900${row.redirect.startsWith('https:') ? '; Secure' : ''}`,
      })
      res.end()
    } catch {
      page(res, 502, 'The sign-in page didn’t open', 'The service did not answer. Open the link in Wolfpack again.')
    }
  }

  async function callback(req: Req, res: Res, _params: string[], url: URL) {
    const [id = '', state = ''] = (url.searchParams.get('state') ?? '').split('.')
    const row = uuid.safeParse(id).success ? files.read(id) : undefined
    const browser = (req.headers.cookie ?? '')
      .split(/;\s*/)
      .find((pair) => pair.startsWith(cookie(id) + '='))
      ?.split('=')[1]
    if (!row?.flow || !same(state, row.flow.state) || !browser || !same(browser, row.flow.browser))
      return page(
        res,
        400,
        'This sign-in doesn’t match',
        'Nothing was connected. Open the link in Wolfpack again, in this browser.',
      )
    row.flow = undefined
    files.write(row)
    const code = url.searchParams.get('code')
    if (!code)
      return page(res, 400, 'Not connected', 'The sign-in was not approved. You can open the link in Wolfpack again.')
    const metadata = row.discovery?.authorizationServerMetadata as
      { issuer?: string; authorization_response_iss_parameter_supported?: boolean } | undefined
    const issuer = url.searchParams.get('iss')
    if (issuer ? issuer !== metadata?.issuer : metadata?.authorization_response_iss_parameter_supported)
      return page(res, 400, 'This sign-in doesn’t match', 'It came from a different service, so nothing was connected.')
    try {
      await auth(provider(row), { ...options(row), authorizationCode: code })
      row.link = undefined
      row.verifier = undefined
      files.write(row)
      const tools = await listTools(row, AbortSignal.timeout(60_000))
      await o.command('mcpSignedIn', { pack: row.pack, id: row.id, tools })
    } catch {
      if (!row.link) await ops.mcpForget({ pack: row.pack, id: row.id })
      return page(
        res,
        502,
        'Not connected',
        'The sign-in did not finish. Go back to Wolfpack and ask the agent to connect again.',
      )
    }
    page(res, 200, 'Connected', 'You can close this tab. Your agent is carrying on in Wolfpack.')
  }

  const routes: Route[] = [
    ['GET', /^\/connect\/callback$/, callback],
    ['GET', /^\/connect\/([a-f0-9-]{36})\.([\w-]{43})$/, open],
  ]
  return { ops, routes }
}
