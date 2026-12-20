import { createHash, createPublicKey, verify } from 'node:crypto'

type JsonWebKey = Record<string, unknown> & { kid?: string; kty?: string }
import type { Viewer } from '../../runtime/page-access.ts'
import type { Provider } from './store.ts'

export type Endpoints = {
  google: { authorize: string; token: string; jwks: string; issuers: string[] }
  github: { authorize: string; token: string; api: string }
}

export const defaultEndpoints: Endpoints = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    jwks: 'https://www.googleapis.com/oauth2/v3/certs',
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
  },
  github: {
    authorize: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    api: 'https://api.github.com',
  },
}

type Fetch = typeof fetch
export type Client = { clientId: string; clientSecret: string; redirectUri: string }
export type AuthorizeOptions = { state: string; nonce: string; verifier: string; hint?: { domain?: string }; orgs: boolean }

export const challenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

export class SignInError extends Error {}

export function authorizeUrl(provider: Provider, endpoints: Endpoints, client: Omit<Client, 'clientSecret'>, o: AuthorizeOptions) {
  const base = provider === 'google' ? endpoints.google.authorize : endpoints.github.authorize
  const url = new URL(base)
  const params: Record<string, string> = {
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    state: o.state,
    code_challenge: challenge(o.verifier),
    code_challenge_method: 'S256',
  }
  if (provider === 'google') {
    Object.assign(params, { response_type: 'code', scope: 'openid email profile', nonce: o.nonce, prompt: 'select_account' })
    if (o.hint?.domain) params.hd = o.hint.domain
  } else {
    Object.assign(params, { scope: o.orgs ? 'read:user user:email read:org' : 'read:user user:email', allow_signup: 'false' })
  }
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  return url.toString()
}

async function exchange(fetcher: Fetch, url: string, body: Record<string, string>) {
  const res = await fetcher(url, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'Wolfpack' },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(10_000),
  })
  const data = await res.json().catch(() => ({})) as Record<string, unknown>
  if (!res.ok || data.error) throw new SignInError('The provider declined the sign-in. Try again.')
  return data
}

function decodePart(part: string) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>
}

export function jwksCache(fetcher: Fetch, url: string, now = () => Date.now()) {
  let keys: JsonWebKey[] = []
  let fresh = 0
  async function load(force = false) {
    if (!force && now() < fresh) return keys
    const res = await fetcher(url, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new SignInError('Google sign-in is unavailable right now. Try again shortly.')
    const data = await res.json() as { keys: JsonWebKey[] }
    const age = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1] ?? 3600)
    keys = data.keys
    fresh = now() + Math.min(Math.max(age, 60), 86_400) * 1000
    return keys
  }
  return async (kid: string) => (await load()).find((k) => k.kid === kid) ?? (await load(true)).find((k) => k.kid === kid)
}

export async function verifyIdToken(idToken: string, o: { key: (kid: string) => Promise<JsonWebKey | undefined>; clientId: string; nonce: string; issuers: string[]; now?: number }) {
  const parts = idToken.split('.')
  if (parts.length !== 3) throw new SignInError('Google returned an unreadable identity.')
  const header = decodePart(parts[0])
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new SignInError('Google returned an unsupported identity.')
  const jwk = await o.key(header.kid)
  if (!jwk) throw new SignInError('Google returned an identity signed by an unknown key.')
  const ok = verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), createPublicKey({ key: jwk as never, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))
  if (!ok) throw new SignInError('Google returned an identity with an invalid signature.')
  const claims = decodePart(parts[1])
  const t = Math.floor((o.now ?? Date.now()) / 1000)
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (!o.issuers.includes(String(claims.iss))) throw new SignInError('Google returned an identity from an unexpected issuer.')
  if (!aud.includes(o.clientId) || (aud.length > 1 && claims.azp !== o.clientId)) throw new SignInError('Google returned an identity for another app.')
  if (typeof claims.exp !== 'number' || claims.exp < t - 60) throw new SignInError('Google returned an expired identity. Try again.')
  if (typeof claims.iat === 'number' && claims.iat > t + 300) throw new SignInError('Google returned an identity from the future. Check this computer’s clock.')
  if (claims.nonce !== o.nonce) throw new SignInError('This sign-in link was already used or replayed. Start again.')
  if (typeof claims.sub !== 'string' || !claims.sub) throw new SignInError('Google returned an identity without an account.')
  return claims
}

export async function completeSignIn(provider: Provider, o: {
  fetch: Fetch; endpoints: Endpoints; client: Client; code: string; verifier: string; nonce: string; orgs: boolean
  jwks: (kid: string) => Promise<JsonWebKey | undefined>
}): Promise<Viewer> {
  if (provider === 'google') {
    const data = await exchange(o.fetch, o.endpoints.google.token, {
      grant_type: 'authorization_code', code: o.code, redirect_uri: o.client.redirectUri,
      client_id: o.client.clientId, client_secret: o.client.clientSecret, code_verifier: o.verifier,
    })
    if (typeof data.id_token !== 'string') throw new SignInError('Google did not return an identity.')
    const claims = await verifyIdToken(data.id_token, { key: o.jwks, clientId: o.client.clientId, nonce: o.nonce, issuers: o.endpoints.google.issuers })
    const verified = claims.email_verified === true || claims.email_verified === 'true'
    return {
      provider, subject: String(claims.sub),
      email: verified && typeof claims.email === 'string' ? claims.email.toLowerCase() : undefined,
      hostedDomain: typeof claims.hd === 'string' ? claims.hd.toLowerCase() : undefined,
      name: typeof claims.name === 'string' ? claims.name.slice(0, 120) : undefined,
      picture: typeof claims.picture === 'string' && /^https:\/\//.test(claims.picture) ? claims.picture : undefined,
    }
  }
  const data = await exchange(o.fetch, o.endpoints.github.token, {
    code: o.code, redirect_uri: o.client.redirectUri, client_id: o.client.clientId, client_secret: o.client.clientSecret, code_verifier: o.verifier,
  })
  if (typeof data.access_token !== 'string') throw new SignInError('GitHub did not return access.')
  const api = async <T>(path: string) => {
    const res = await o.fetch(o.endpoints.github.api + path, {
      headers: { accept: 'application/vnd.github+json', authorization: 'Bearer ' + data.access_token, 'user-agent': 'Wolfpack', 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new SignInError('GitHub did not share your profile. Try again.')
    return res.json() as Promise<T>
  }
  const user = await api<{ id: number; login: string; name?: string | null; avatar_url?: string }>('/user')
  const emails = await api<{ email: string; verified: boolean; primary: boolean }[]>('/user/emails')
  const orgs = o.orgs ? await api<{ login: string }[]>('/user/orgs?per_page=100') : []
  const verified = emails.filter((e) => e.verified).sort((a, b) => Number(b.primary) - Number(a.primary)).map((e) => e.email.toLowerCase())
  await o.fetch(o.endpoints.github.api + `/applications/${encodeURIComponent(o.client.clientId)}/token`, {
    method: 'DELETE',
    headers: { accept: 'application/vnd.github+json', authorization: 'Basic ' + Buffer.from(o.client.clientId + ':' + o.client.clientSecret).toString('base64'),
      'content-type': 'application/json', 'user-agent': 'Wolfpack' },
    body: JSON.stringify({ access_token: data.access_token }),
    signal: AbortSignal.timeout(5_000),
  }).catch(() => {})
  return {
    provider, subject: String(user.id), login: user.login.toLowerCase(), email: verified[0], emails: verified.slice(0, 10),
    orgs: orgs.map((org) => org.login.toLowerCase()).slice(0, 100),
    name: user.name?.slice(0, 120) ?? undefined,
    picture: user.avatar_url && /^https:\/\//.test(user.avatar_url) ? user.avatar_url : undefined,
  }
}
