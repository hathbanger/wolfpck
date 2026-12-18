import { browserSession, passkeySignIn, registerPasskey } from '../ui/browser-session.ts'

const session = browserSession('wolfpackd.console.token')

export class AuthError extends Error {}

export function readToken() {
  const fromHash = new URLSearchParams(location.hash.slice(1)).get('token')
  if (fromHash) {
    session.adopt({ access: fromHash })
    history.replaceState(null, '', location.pathname)
  }
  return session.access
}

export const saveToken = (token: string) => session.adopt({ access: token.trim() })
export const forgetToken = () => session.forget()
export const signInWithPasskey = async () => session.adopt(await passkeySignIn('wolfpackd console'))
export const addPasskey = (name: string, role: string) => registerPasskey(session.access ?? '', name, role)

const headers = (json: boolean): HeadersInit => (json ? { 'content-type': 'application/json' } : {})

export async function api<T = any>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const res = await session.fetch(path, { method, headers: headers(body !== undefined), body: body === undefined ? undefined : JSON.stringify(body) })
  if (res.status === 401) throw new AuthError('This token is not paired with wolfpackd')
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Error(data.error ?? `HTTP ${res.status}`)
  return data
}

export async function* events(path: string, body?: unknown, signal?: AbortSignal): AsyncGenerator<Record<string, any>> {
  const res = await session.fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: headers(body !== undefined),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
  if (res.status === 401) throw new AuthError('This token is not paired with wolfpackd')
  if (!res.ok || !res.body) throw Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`)
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return
    buffer += value
    let cut
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, cut)
      buffer = buffer.slice(cut + 2)
      const data = frame
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .join('\n')
      if (data) yield JSON.parse(data)
    }
  }
}

export const fmt = {
  n: (v: number | null | undefined, digits = 0) =>
    v == null || !Number.isFinite(v) ? '–' : v.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits }),
  ms: (v: number | null | undefined) => (v == null ? '–' : v < 1 ? v.toFixed(2) + ' ms' : v < 100 ? v.toFixed(1) + ' ms' : v < 10_000 ? Math.round(v) + ' ms' : (v / 1000).toFixed(1) + ' s'),
  bytes: (v: number | null | undefined) => {
    if (v == null) return '–'
    const u = ['B', 'KB', 'MB', 'GB', 'TB']
    let i = 0
    while (v >= 1024 && i < u.length - 1) (v /= 1024), i++
    return (i ? v.toFixed(v < 10 ? 1 : 0) : v) + ' ' + u[i]
  },
  duration: (s: number) => {
    const d = Math.floor(s / 86400),
      h = Math.floor((s % 86400) / 3600),
      m = Math.floor((s % 3600) / 60)
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${Math.floor(s % 60)}s` : `${Math.floor(s)}s`
  },
  ago: (t: number | null | undefined) => {
    if (!t) return 'never'
    const s = (Date.now() - t) / 1000
    return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + 'm ago' : s < 86400 ? Math.floor(s / 3600) + 'h ago' : Math.floor(s / 86400) + 'd ago'
  },
  time: (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
}
