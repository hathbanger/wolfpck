export type Connection = { url: string; access: string; refresh: string; role: string }
const slot = 'connection'
const loopback = /^(localhost|127\.0\.0\.1|\[::1\])$/

export class SignedOut extends Error {}
export class Unreachable extends Error {}

const messages: Record<string, string> = {
  remote_disabled: 'Remote access is off on this server. Turn it on from the Mac that runs Wolfpack.',
  lockdown: 'The server is locked down.',
  rate_limited: 'Too many tries. Wait a minute and try again.',
}

/** Accepts what people type, but only plain HTTP to this computer or HTTPS elsewhere. */
export function serverAddress(input: string) {
  const text = input.trim()
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(text)
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : (local ? 'http://' : 'https://') + text)
  } catch {
    throw Error('Enter the address of your Wolfpack server.')
  }
  if (url.username || url.password) throw Error('Leave sign-in details out of the address.')
  if (url.protocol === 'http:' && !loopback.test(url.hostname))
    throw Error('Use an https address for a server on another computer.')
  return url.origin
}

/** Splits what the desktop app copies, such as `https://api.example.com/#ABCD-EFGH`. */
export function readConnection(input: string) {
  const [, link, code] = /^(https?:\/\/[^#\s]+)#([\w-]+)$/i.exec(input.trim()) ?? []
  if (!link || !code) throw Error('Paste the whole connection. It starts with your server’s address.')
  return { url: serverAddress(link), code }
}

export async function connection(): Promise<Connection | null> {
  return (await chrome.storage.local.get(slot))[slot] ?? null
}
export const disconnect = () => chrome.storage.local.remove(slot)

async function post(url: string, path: string, body: unknown, access?: string) {
  let response: Response
  try {
    response = await fetch(url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(access && { authorization: 'Bearer ' + access }) },
      body: JSON.stringify(body),
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
    })
  } catch {
    throw new Unreachable('Wolfpack did not answer. Check that it is running, then try again.')
  }
  const payload = await response.json().catch(() => ({}))
  return { status: response.status, ok: response.ok, payload }
}

export async function pair(url: string, code: string) {
  const { ok, payload } = await post(url, '/v1/pair', { code: code.trim(), name: 'Wolfpack for Chrome' })
  if (!ok)
    throw Error(messages[payload.error] ?? payload.error ?? 'That code did not work. Get a new one and try again.')
  if (typeof payload.access !== 'string' || typeof payload.refresh !== 'string')
    throw Error('Update your Wolfpack server, then pair again.')
  await chrome.storage.local.set({
    [slot]: { url, access: payload.access, refresh: payload.refresh, role: payload.role },
  })
}

// The server revokes a device that presents a spent refresh token, so only one window may refresh at a time.
function renew(spent: string) {
  return navigator.locks.request('wolfpack-refresh', async () => {
    const saved = await connection()
    if (!saved || saved.access !== spent) return saved
    const { status, ok, payload } = await post(saved.url, '/v1/devices/refresh', { refresh: saved.refresh })
    if (status === 401) {
      await disconnect()
      return null
    }
    if (!ok) throw new Unreachable(messages[payload.error] ?? 'Wolfpack could not renew this connection. Try again.')
    const next = { ...saved, access: payload.access, refresh: payload.refresh }
    await chrome.storage.local.set({ [slot]: next })
    return next
  })
}

export async function command<T = any>(action: string, args: Record<string, unknown> = {}): Promise<T> {
  let current = await connection()
  for (let renewed = false; current; renewed = true) {
    const { status, ok, payload } = await post(current.url, '/v1/command', { action, args }, current.access)
    if (ok) return payload.result
    if (status === 503) throw new Unreachable('Wolfpack is restarting. Try again in a moment.')
    if (status !== 401) throw Error(messages[payload.error] ?? payload.error ?? 'Wolfpack could not do that.')
    if (payload.error !== 'token_expired' || renewed) {
      if ((await connection())?.access === current.access) await disconnect()
      break
    }
    current = await renew(current.access)
  }
  throw new SignedOut('Connect to Wolfpack again.')
}
