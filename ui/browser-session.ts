export type SessionTokens = { access: string; refresh?: string }
type Paired = { access?: string; refresh?: string; token?: string }

const credentialPattern = /^[\w-]{43}$/

type JsonCredentials = {
  parseCreationOptionsFromJSON(options: unknown): PublicKeyCredentialCreationOptions
  parseRequestOptionsFromJSON(options: unknown): PublicKeyCredentialRequestOptions
}
const webAuthn = () => {
  const api = globalThis.PublicKeyCredential as unknown as Partial<JsonCredentials> | undefined
  if (!api?.parseCreationOptionsFromJSON || !api.parseRequestOptionsFromJSON || !navigator.credentials)
    throw Error('This browser cannot use passkeys. Use a current Chrome, Safari or Firefox.')
  return api as JsonCredentials
}
const asJson = (credential: Credential | null) => {
  if (!credential) throw Error('No passkey was chosen.')
  return (credential as PublicKeyCredential).toJSON()
}

export function passkeysAvailable() {
  return typeof PublicKeyCredential !== 'undefined' && window.isSecureContext && location.hostname !== '127.0.0.1' && location.hostname !== '[::1]'
}

// Passkeys are bound to a hostname, and wolfpackd accepts localhost but not a loopback IP address.
export function passkeyAddress() {
  return location.hostname === '127.0.0.1' || location.hostname === '[::1]'
    ? location.href.replace(location.hostname, 'localhost')
    : null
}

async function post(path: string, body: unknown, headers: HeadersInit = {}) {
  const response = await fetch(path, {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers },
    mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(passkeyErrors[payload.error] ?? payload.error ?? `Request failed (${response.status})`)
  return payload
}

const passkeyErrors: Record<string, string> = {
  origin_not_allowed: 'Passkeys work at http://localhost or an HTTPS address the server allows.',
  flow_expired: 'That passkey prompt expired. Try again.',
  passkey_unknown: 'This passkey is not registered with this server.',
  passkey_rejected: 'The passkey was not accepted.',
  passkey_cloned: 'This passkey looked copied, so the server revoked it.',
  remote_disabled: 'Remote access is off on this server.',
  lockdown: 'The server is locked down.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
}

export async function passkeySignIn(name: string): Promise<SessionTokens & { role: string }> {
  const { flow, options } = await post('/v1/passkeys/login/options', {})
  const credential = await navigator.credentials.get({ publicKey: webAuthn().parseRequestOptionsFromJSON(options) })
  const signed = await post('/v1/passkeys/login/verify', { flow, response: asJson(credential), name })
  return { access: signed.access, refresh: signed.refresh, role: signed.role }
}

export async function registerPasskey(authorization: string, name: string, role?: string) {
  const headers = { authorization: 'Bearer ' + authorization }
  const { flow, options } = await post('/v1/passkeys/register/options', { name, role }, headers)
  const credential = await navigator.credentials.create({ publicKey: webAuthn().parseCreationOptionsFromJSON(options) })
  return post('/v1/passkeys/register/verify', { flow, response: asJson(credential) }, headers)
}

// One tab's device session. With `keep`, the browser's tabs and its Home Screen app share it and it survives iOS closing them.
// Access tokens expire after minutes. The refresh token rotates on every use, and the server revokes a device
// that sends a spent one, so requests in a tab share one refresh and tabs take turns through a lock.
export function browserSession(key: string, keep = false) {
  const stores = keep ? (['localStorage', 'sessionStorage'] as const) : (['sessionStorage'] as const)
  const read = (): SessionTokens | null => {
    for (const store of stores)
      try {
        const raw = globalThis[store].getItem(key)
        if (!raw) continue
        if (!raw.startsWith('{')) return credentialPattern.test(raw) ? { access: raw } : null
        const parsed = JSON.parse(raw)
        return typeof parsed.access === 'string' ? parsed : null
      } catch {}
    return null
  }
  let tokens = read()
  let refreshing: Promise<boolean> | null = null
  const save = (next: SessionTokens | null) => {
    tokens = next
    let saved = false
    for (const store of stores)
      try {
        if (!next || saved) globalThis[store].removeItem(key)
        else {
          globalThis[store].setItem(key, JSON.stringify(next))
          saved = true
        }
      } catch {}
  }
  // Another tab may have renewed the session since this one read it.
  const adoptNewer = (spent: string) => {
    const latest = read()
    if (!latest || latest.access === spent) return false
    tokens = latest
    return true
  }
  const takeTurn = <T,>(run: () => Promise<T>): Promise<T> =>
    typeof navigator !== 'undefined' && navigator.locks
      ? (navigator.locks.request(key + '.refresh', run) as Promise<T>)
      : run()
  const refresh = (spent: string) => {
    if (tokens && tokens.access !== spent) return Promise.resolve(true)
    refreshing ??= takeTurn(async () => {
      if (adoptNewer(spent)) return true
      const token = tokens?.refresh
      if (!token) return false
      const response = await fetch('/v1/devices/refresh', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refresh: token }),
        mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
      })
      if (response.status === 401) { if (tokens?.refresh === token) save(null); return false }
      if (!response.ok) return false
      const next = await response.json()
      if (typeof next.access !== 'string' || typeof next.refresh !== 'string') return false
      save({ access: next.access, refresh: next.refresh })
      return true
    }).catch(() => false).finally(() => { refreshing = null })
    return refreshing
  }
  return {
    get access() { return tokens?.access ?? null },
    adopt(paired: Paired) {
      const access = paired.access ?? paired.token
      if (typeof access !== 'string' || !credentialPattern.test(access)) throw Error('Invalid device credential')
      save({ access, ...(typeof paired.refresh === 'string' ? { refresh: paired.refresh } : {}) })
    },
    forget() { save(null) },
    async fetch(input: string, init: RequestInit = {}): Promise<Response> {
      for (let retried = false; ; retried = true) {
        const access = tokens?.access
        const headers = new Headers(init.headers)
        if (access) headers.set('Authorization', 'Bearer ' + access)
        const response = await fetch(input, { ...init, headers })
        if (response.status !== 401 || !access) return response
        const error = (await response.clone().json().catch(() => ({}))).error
        if (!retried && error === 'token_expired' && await refresh(access)) continue
        if (!retried && error !== 'token_expired' && adoptNewer(access)) continue
        if (tokens?.access === access) save(null)
        return response
      }
    },
  }
}
