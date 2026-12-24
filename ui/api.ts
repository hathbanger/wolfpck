import { downloadPath, readDownload } from '../runtime/file-downloads.ts'
import type { ConnectionStatus } from './ServerConnection'
import type { PointSelection } from './QuickAgent'
import type { Row } from './cards'
import { browserSession, passkeySignIn, registerPasskey } from './browser-session'
import { externalEvidenceUrl } from '../runtime/toolkit/evidence-url.ts'
import { browserChiefHandoffDraft } from './chief-handoff-draft'
import { sharedReads, singleFlight } from './single-flight'

export type PackChange = { pack: string; rev: number } | { data: string } | { resync: true }
export type DesktopNavigation = { pack: string; thread: string; page: string; maintenance: boolean }
declare global {
  interface Window {
    // Present in the trusted Electron renderer and its native proof scripts.
    wolfpack: {
      macWindowControls?: boolean
      maintenanceStorage?: (action: string, args?: Row) => any
      connectionStatus?: (refreshRole?: boolean) => Promise<ConnectionStatus>
      pairServer?: (url: string, code: string) => Promise<void>
      passkeySignIn?: () => Promise<void>
      addPasskey?: (name: string) => Promise<void>
      useEmbedded?: () => Promise<void>
      relaunch?: () => Promise<void>
      openVault?: (scope: 'global' | 'pack', pack?: string) => Promise<void>
      onChanged?: (callback: (change: PackChange) => void) => () => void
      onPointSelection?: (callback: (selection: PointSelection) => void) => () => void
      onOpenConversation?: (callback: () => void) => () => void
      command: (action: string, args?: Row) => Promise<any>
      checkSavedKey: (pack: string, id: string) => Promise<string>
      verifyKey: (pack: string, id: string, value: string) => Promise<string>
      envKeys: (action: string, args: Row) => Promise<any>
      storeSecret: (pack: string, id: string, value: string) => Promise<any>
    }
  }
}

const bridge = window.wolfpack as Window['wolfpack'] | undefined
export const browser = !bridge
export const serverUnreachableMessage = 'The server did not respond. Check the connection before retrying the action.'
const session = browserSession('wolfpack.browser-device.v1', true)
if (!browser || !window.isSecureContext) session.forget()

async function request(path: `/v1/${string}`, body?: Row, signal?: AbortSignal) {
  if (!session.access && path !== '/v1/pair') throw Error('Pair this browser with wolfpackd first')
  const headers = new Headers()
  if (body) headers.set('Content-Type', 'application/json')
  let response: Response
  try {
    response = await session.fetch(path, {
      method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
      mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw Error(serverUnreachableMessage)
  }
  if (response.status === 503 && response.headers.has('x-wolfpack-restarting'))
    throw Error('Runtime restarted. Refresh the conversation.')
  return response
}

async function json(path: `/v1/${string}`, body: Row) {
  const response = await request(path, body)
  const payload = await response.json()
  if (!response.ok) throw Error(payload.error ?? 'Server request failed')
  return payload
}

async function connectionStatus(): Promise<ConnectionStatus> {
  const url = location.origin
  if (!session.access) return { state: 'pairing', url }
  try {
    const response = await request('/v1/session', undefined, AbortSignal.timeout(3_000))
    if (!session.access) return { state: 'pairing', url }
    if (!response.ok) return { state: 'offline', url }
    const role = (await response.json()).device?.role
    return { state: 'connected', url, role: ['admin','operator','member','viewer'].includes(role) ? role : undefined }
  } catch {
    return { state: 'offline', url }
  }
}

// Bearer auth requires fetch rather than EventSource. Never request desktop relay events.
function subscribe(callback: (change: PackChange) => void) {
  const lifetime = new AbortController()
  let retry: ReturnType<typeof setTimeout> | undefined
  async function listen() {
    const stream = new AbortController()
    let watchdog = setTimeout(() => stream.abort(), 8_000)
    try {
      const response = await request('/v1/events', undefined, AbortSignal.any([lifetime.signal, stream.signal]))
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) return
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let pending = ''
      while (!lifetime.signal.aborted) {
        const { value, done } = await reader.read()
        if (done) break
        clearTimeout(watchdog)
        watchdog = setTimeout(() => stream.abort(), 40_000)
        pending += decoder.decode(value, { stream: true })
        let end
        while ((end = pending.indexOf('\n\n')) >= 0) {
          const record = pending.slice(0, end)
          pending = pending.slice(end + 2)
          const data = record.split('\n').find(line => line.startsWith('data: '))
          if (!data) continue
          const event = JSON.parse(data.slice(6))
          if (event?.type === 'hello') callback({ resync: true })
          if (event?.type === 'changed' && typeof event.pack === 'string' && Number.isSafeInteger(event.rev)) {
            callback({ pack: event.pack, rev: event.rev })
          }
          if (event?.type === 'data' && typeof event.pack === 'string') callback({ data: event.pack })
        }
        if (pending.length > 262_144) break
      }
    } catch {
      // The connection gate and snapshot polling handle outages and revocation.
    } finally {
      clearTimeout(watchdog)
      stream.abort()
      if (session.access && !lifetime.signal.aborted) retry = setTimeout(listen, 1500)
    }
  }
  void listen()
  return () => { lifetime.abort(); clearTimeout(retry) }
}

const browserAppCommands = new Set(['appsList', 'appsCall', 'appsAction', 'appsClose'])

const browserApi: NonNullable<Window['wolfpack']> = {
  connectionStatus,
  onChanged: subscribe,
  async pairServer(url, code) {
    if (!window.isSecureContext || url !== location.origin) throw Error('Open this daemon directly over HTTPS or loopback to pair.')
    session.adopt(await json('/v1/pair', { code, name: 'Wolfpack browser' }))
  },
  async addPasskey(name) {
    if (!session.access) throw Error('Pair this browser with wolfpackd first')
    await registerPasskey(session.access, name)
  },
  async passkeySignIn() {
    if (!window.isSecureContext) throw Error('Open this daemon directly over HTTPS or localhost to sign in.')
    session.adopt(await passkeySignIn('Wolfpack browser'))
  },
  async command(action, args = {}) {
    if (action === 'chiefHandoffDraft') {
      const response = await request('/v1/session', undefined, AbortSignal.timeout(3_000))
      const device = response.ok ? (await response.json()).device : null
      if (device?.role !== 'admin' || typeof device.id !== 'string')
        throw Error('Chief handoff recovery requires the current admin connection.')
      return browserChiefHandoffDraft(device.id,args)
    }
    if (action === 'openEvidenceLink' && typeof args.url === 'string' && args.url.startsWith('https://') && !externalEvidenceUrl(args.url) &&
        (await json('/v1/command', { action: 'extensionLinkAllowed', args: { url: args.url } })).result === true) {
      window.open(args.url, '_blank', 'noopener,noreferrer')
      return true
    }
    if (isDownload(action)) return saveDownload(await readDownload(await request(downloadPath(action, args))))
    const pick = picks[action]
    if (pick) {
      const { choosePath } = await import('./PathPicker')
      const path = await choosePath(pick.title, pick.kind, (path, kind) => json('/v1/files', { path, kind }))
      if (!path || action !== 'toolkitPick') return path
      return (await json('/v1/command', { action: 'toolkitMount', args: { pack: args.pack, path } })).result
    }
    const path = action === 'appsOpen' || action === 'appsInstall' ? '/v1/apps/frame'
      : browserAppCommands.has(action) ? '/v1/apps/command' : '/v1/command'
    return (await json(path, { action, args })).result
  },
  async checkSavedKey(pack, id) { return (await json('/v1/secrets/check', { pack, id })).result },
  async verifyKey(pack, id, value) { return (await json('/v1/secrets/verify', { pack, id, value })).result },
  async storeSecret(pack, id, value) { return (await json('/v1/secrets', { pack, id, value })).result },
  async envKeys(action, args) {
    if (!['scan', 'import', 'check', 'save'].includes(action)) throw Error('Unavailable operation')
    return (await json('/v1/secrets/env', { ...args, action })).result
  },
}

const picks: Record<string, { title: string; kind: 'folder' | 'markdown' | 'any' }> = {
  pickHomebase: { title: 'Choose Pack homebase', kind: 'folder' },
  pickPackInstructions: { title: 'Link Pack instructions', kind: 'markdown' },
  toolkitPick: { title: 'Allow this Pack to index a source', kind: 'any' },
  pickExtension: { title: 'Choose an extension folder or .tgz', kind: 'any' },
}

const isDownload = (action: string) => action === 'saveAttachment' || action === 'exportMemory'

function saveDownload(file: Awaited<ReturnType<typeof readDownload>>) {
  const url = URL.createObjectURL(new Blob([file.bytes], { type: file.type }))
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  document.body.append(link)
  try { link.click() }
  finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return true
}

export const api: Window['wolfpack'] = bridge ? {
  ...bridge,
  command: singleFlight(async (action, args) => {
    const result = await bridge.command(action, args)
    return isDownload(action) && result?.bytes instanceof ArrayBuffer ? saveDownload(result) : result
  }, sharedReads),
} : { ...browserApi, command: singleFlight(browserApi.command, sharedReads) }
